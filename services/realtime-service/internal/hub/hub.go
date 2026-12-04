package hub

import (
	"context"
	"encoding/json"
	"log/slog"
	"sync"
	"sync/atomic"
	"time"
)

// accessLookupTimeout bounds one project-membership lookup per broadcast.
const accessLookupTimeout = 2 * time.Second

// ProjectAccess answers who may see a project's events. It must apply the same
// rule as the API: active org admins and managers see every project in their
// org; members and clients only projects they have a membership row for.
type ProjectAccess interface {
	// AllowedUsers returns the ids of users who may receive events for
	// projectID within orgID. An unknown or deleted project returns an empty set.
	AllowedUsers(ctx context.Context, orgID, projectID string) (map[string]struct{}, error)
}

type client struct {
	orgID  string
	userID string
	ch     chan []byte
}

type Hub struct {
	mu      sync.Mutex
	clients map[chan []byte]*client
	access  ProjectAccess
	// scopeDropped counts project events not delivered to anyone because
	// access could not be established (no projectId, no checker, lookup error).
	scopeDropped atomic.Int64
}

type Option func(*Hub)

// WithProjectAccess sets the membership checker used for project-scoped
// events. Without it those events are dropped (fail closed); only personal
// events are delivered.
func WithProjectAccess(access ProjectAccess) Option {
	return func(h *Hub) { h.access = access }
}

func New(opts ...Option) *Hub {
	h := &Hub{clients: map[chan []byte]*client{}}
	for _, opt := range opts {
		opt(h)
	}
	return h
}

func (h *Hub) Subscribe(orgID, userID string) (<-chan []byte, func()) {
	ch := make(chan []byte, 16)
	h.mu.Lock()
	h.clients[ch] = &client{orgID: orgID, userID: userID, ch: ch}
	h.mu.Unlock()
	return ch, func() {
		h.mu.Lock()
		delete(h.clients, ch)
		h.mu.Unlock()
		close(ch)
	}
}

func (h *Hub) ConnectionCount() int {
	h.mu.Lock()
	defer h.mu.Unlock()
	return len(h.clients)
}

// ScopeDropped is the number of project events dropped because access could
// not be established.
func (h *Hub) ScopeDropped() int64 {
	return h.scopeDropped.Load()
}

type envelopeMeta struct {
	Name    string `json:"name"`
	Payload struct {
		ProjectID       string `json:"projectId"`
		AssigneeUserID  string `json:"assigneeUserId"`
		RecipientUserID string `json:"recipientUserId"`
	} `json:"payload"`
}

// personalTarget reports whether this event is delivered to one user.
// discussion_message_added is personal only when recipientUserId is set
// (private page sync). Public discussion_message_added is project-scoped.
func personalTarget(meta envelopeMeta) (string, bool) {
	switch meta.Name {
	case "task_assigned", "due_date_reminder":
		return meta.Payload.AssigneeUserID, true
	case "discussion_notify":
		return meta.Payload.RecipientUserID, true
	case "discussion_message_added":
		if meta.Payload.RecipientUserID != "" {
			return meta.Payload.RecipientUserID, true
		}
		return "", false
	case "discussion_proof_annotation_changed", "discussion_proof_file_uploaded":
		if meta.Payload.RecipientUserID != "" {
			return meta.Payload.RecipientUserID, true
		}
		return "", false
	default:
		return "", false
	}
}

// Broadcast delivers payload to connections of orgID that may see it.
//
//   - Personal events go only to the matching user (assigneeUserId for task
//     events; recipientUserId for discussion_notify and private discussion
//     events). The API chose that recipient, so no project lookup is needed.
//   - Every other event is project-scoped: it reaches only users ProjectAccess
//     allows for payload.projectId. If the event has no projectId, no checker
//     is configured, or the lookup fails, nobody receives it (fail closed) -
//     a missed live update is recoverable by refetching, a leak is not.
func (h *Hub) Broadcast(orgID string, payload []byte) int {
	var meta envelopeMeta
	_ = json.Unmarshal(payload, &meta)

	target, personal := personalTarget(meta)
	var allowed map[string]struct{}
	if !personal {
		projectID := meta.Payload.ProjectID
		if projectID == "" || h.access == nil {
			h.scopeDropped.Add(1)
			slog.Error("event_dropped", "reason", "project_scope_unavailable", "name", meta.Name, "hasProjectId", projectID != "")
			return 0
		}
		ctx, cancel := context.WithTimeout(context.Background(), accessLookupTimeout)
		users, err := h.access.AllowedUsers(ctx, orgID, projectID)
		cancel()
		if err != nil {
			h.scopeDropped.Add(1)
			slog.Error("event_dropped", "reason", "project_access_lookup_failed", "name", meta.Name, "err", err.Error())
			return 0
		}
		allowed = users
	}

	h.mu.Lock()
	defer h.mu.Unlock()
	sent := 0
	for _, c := range h.clients {
		if c.orgID != orgID {
			continue
		}
		if personal {
			if target == "" || c.userID != target {
				continue
			}
		} else if _, ok := allowed[c.userID]; !ok {
			continue
		}
		select {
		case c.ch <- payload:
			sent++
		default:
		}
	}
	return sent
}
