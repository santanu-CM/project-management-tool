package handler

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/url"
	"strings"
	"text/template"
	"time"

	"github.com/codersmind/notification-service/internal/metrics"
	"github.com/codersmind/notification-service/internal/ratelimit"
	"github.com/codersmind/notification-service/internal/templates"
)

type Sender interface {
	Send(to, subject, body string) error
}

type Envelope struct {
	Name       string          `json:"name"`
	Version    int             `json:"version"`
	OccurredAt string          `json:"occurredAt"`
	Payload    json.RawMessage `json:"payload"`
}

type passwordResetPayload struct {
	UserID     string `json:"userId"`
	Email      string `json:"email"`
	ResetToken string `json:"resetToken"`
	ExpiresAt  string `json:"expiresAt"`
}

type inviteCreatedPayload struct {
	InviteID        string `json:"inviteId"`
	OrgID           string `json:"orgId"`
	OrgName         string `json:"orgName"`
	Email           string `json:"email"`
	InviteeName     string `json:"inviteeName"`
	Role            string `json:"role"`
	InviteToken     string `json:"inviteToken"`
	ExpiresAt       string `json:"expiresAt"`
	InvitedByUserID string `json:"invitedByUserId"`
}

type taskAssignedPayload struct {
	OrgID            string  `json:"orgId"`
	ProjectID        string  `json:"projectId"`
	ProjectName      string  `json:"projectName"`
	TaskID           string  `json:"taskId"`
	Title            string  `json:"title"`
	AssigneeUserID   string  `json:"assigneeUserId"`
	Email            string  `json:"email"`
	AssignedByUserID string  `json:"assignedByUserId"`
	DueDate          *string `json:"dueDate"`
}

type dueDateReminderPayload struct {
	TaskID         string `json:"taskId"`
	OrgID          string `json:"orgId"`
	ProjectID      string `json:"projectId"`
	Title          string `json:"title"`
	ProjectName    string `json:"projectName"`
	AssigneeUserID string `json:"assigneeUserId"`
	Email          string `json:"email"`
	DueDate        string `json:"dueDate"`
	Kind           string `json:"kind"`
	Timezone       string `json:"timezone"`
}

type discussionNotifyPayload struct {
	OrgID            string `json:"orgId"`
	ProjectID        string `json:"projectId"`
	ProjectName      string `json:"projectName"`
	DiscussionID     string `json:"discussionId"`
	DiscussionTitle  string `json:"discussionTitle"`
	MessageID        string `json:"messageId"`
	AuthorUserID     string `json:"authorUserId"`
	AuthorName       string `json:"authorName"`
	RecipientUserID  string `json:"recipientUserId"`
	Email            string `json:"email"`
	Reason           string `json:"reason"`
}

type Handler struct {
	Mailer       Sender
	Templates    *template.Template
	AppPublicURL string
	Metrics      *metrics.Counters
	Limiter      ratelimit.DailyLimiter
	// AuthReserve is how many account emails (password reset, invite) may
	// still be sent after the daily soft limit is reached.
	AuthReserve int64
	Now          func() time.Time
	Sleep        func(time.Duration)
}

func (h Handler) Handle(raw []byte) error {
	var env Envelope
	if err := json.Unmarshal(raw, &env); err != nil {
		// Permanent: poison JSON will never become valid. Return nil so the consumer ACKs.
		h.Metrics.Failed.Add(1)
		slog.Error("event_dropped", "reason", "malformed_json", "err", err.Error())
		return nil
	}
	h.Metrics.Processed.Add(1)

	switch env.Name {
	case "password_reset_requested":
		return h.handlePasswordReset(env.Payload)
	case "invite_created":
		return h.handleInviteCreated(env.Payload)
	case "task_assigned":
		return h.handleTaskAssigned(env.Payload)
	case "due_date_reminder":
		return h.handleDueDateReminder(env.Payload)
	case "discussion_notify":
		return h.handleDiscussionNotify(env.Payload)
	default:
		h.Metrics.Skipped.Add(1)
		slog.Info("event_skipped", "name", env.Name)
		return nil
	}
}

func (h Handler) handlePasswordReset(raw json.RawMessage) error {
	var payload passwordResetPayload
	if err := json.Unmarshal(raw, &payload); err != nil {
		h.Metrics.Failed.Add(1)
		slog.Error("event_dropped", "name", "password_reset_requested", "reason", "malformed_payload", "err", err.Error())
		return nil
	}
	if strings.TrimSpace(payload.Email) == "" {
		h.Metrics.Failed.Add(1)
		slog.Error("event_dropped", "name", "password_reset_requested", "reason", "missing_email", "userId", payload.UserID)
		return nil
	}
	rendered, err := templates.RenderPasswordReset(h.Templates, templates.PasswordResetData{
		ResetURL:  h.link("/reset-password", payload.ResetToken),
		ExpiresAt: payload.ExpiresAt,
	})
	if err != nil {
		return err
	}
	if err := h.sendGuarded(payload.Email, rendered, true); err != nil {
		if errors.Is(err, ratelimit.ErrDailyLimitReached) {
			return nil
		}
		h.Metrics.Failed.Add(1)
		slog.Error("password_reset_email_failed", "userId", payload.UserID, "occurredAt", h.now().UTC().Format(time.RFC3339))
		return err
	}
	h.Metrics.Sent.Add(1)
	slog.Info("password_reset_email_sent", "userId", payload.UserID, "occurredAt", h.now().UTC().Format(time.RFC3339))
	return nil
}

func (h Handler) handleInviteCreated(raw json.RawMessage) error {
	var payload inviteCreatedPayload
	if err := json.Unmarshal(raw, &payload); err != nil {
		h.Metrics.Failed.Add(1)
		slog.Error("event_dropped", "name", "invite_created", "reason", "malformed_payload", "err", err.Error())
		return nil
	}
	if strings.TrimSpace(payload.Email) == "" {
		h.Metrics.Failed.Add(1)
		slog.Error("event_dropped", "name", "invite_created", "reason", "missing_email", "inviteId", payload.InviteID, "orgId", payload.OrgID)
		return nil
	}
	rendered, err := templates.RenderInviteCreated(h.Templates, templates.InviteCreatedData{
		OrgName:   payload.OrgName,
		Role:      payload.Role,
		InviteURL: h.link("/invite/accept", payload.InviteToken),
		ExpiresAt: payload.ExpiresAt,
	})
	if err != nil {
		return err
	}
	if err := h.sendGuarded(payload.Email, rendered, true); err != nil {
		if errors.Is(err, ratelimit.ErrDailyLimitReached) {
			return nil
		}
		h.Metrics.Failed.Add(1)
		slog.Error("invite_email_failed", "inviteId", payload.InviteID, "orgId", payload.OrgID, "occurredAt", h.now().UTC().Format(time.RFC3339))
		return err
	}
	h.Metrics.Sent.Add(1)
	slog.Info("invite_email_sent", "inviteId", payload.InviteID, "orgId", payload.OrgID, "occurredAt", h.now().UTC().Format(time.RFC3339))
	return nil
}

func (h Handler) handleTaskAssigned(raw json.RawMessage) error {
	var payload taskAssignedPayload
	if err := json.Unmarshal(raw, &payload); err != nil {
		h.Metrics.Failed.Add(1)
		slog.Error("event_dropped", "name", "task_assigned", "reason", "malformed_payload", "err", err.Error())
		return nil
	}
	if strings.TrimSpace(payload.Email) == "" {
		h.Metrics.Failed.Add(1)
		slog.Error("event_dropped", "name", "task_assigned", "reason", "missing_email", "taskId", payload.TaskID, "assigneeUserId", payload.AssigneeUserID)
		return nil
	}
	rendered, err := templates.RenderTaskAssigned(h.Templates, templates.TaskAssignedData{
		Title:       payload.Title,
		ProjectName: payload.ProjectName,
		TaskURL:     h.taskURL(payload.ProjectID, payload.TaskID),
	})
	if err != nil {
		return err
	}
	if err := h.sendGuarded(payload.Email, rendered, false); err != nil {
		if errors.Is(err, ratelimit.ErrDailyLimitReached) {
			return nil
		}
		h.Metrics.Failed.Add(1)
		slog.Error("task_assigned_email_failed", "taskId", payload.TaskID, "assigneeUserId", payload.AssigneeUserID, "occurredAt", h.now().UTC().Format(time.RFC3339))
		return err
	}
	h.Metrics.Sent.Add(1)
	slog.Info("task_assigned_email_sent", "taskId", payload.TaskID, "assigneeUserId", payload.AssigneeUserID, "occurredAt", h.now().UTC().Format(time.RFC3339))
	return nil
}

func (h Handler) handleDueDateReminder(raw json.RawMessage) error {
	var payload dueDateReminderPayload
	if err := json.Unmarshal(raw, &payload); err != nil {
		h.Metrics.Failed.Add(1)
		slog.Error("event_dropped", "name", "due_date_reminder", "reason", "malformed_payload", "err", err.Error())
		return nil
	}
	if strings.TrimSpace(payload.Email) == "" {
		h.Metrics.Failed.Add(1)
		slog.Error("event_dropped", "name", "due_date_reminder", "reason", "missing_email", "taskId", payload.TaskID, "assigneeUserId", payload.AssigneeUserID)
		return nil
	}
	subject, body := dueDateCopy(payload.Kind, payload.Title, payload.ProjectName)
	rendered, err := templates.RenderDueDateReminder(h.Templates, templates.DueDateReminderData{
		SubjectLine: subject,
		BodyLine:    body,
		DueDate:     payload.DueDate,
		TaskURL:     h.taskURL(payload.ProjectID, payload.TaskID),
	})
	if err != nil {
		return err
	}
	if err := h.sendGuarded(payload.Email, rendered, false); err != nil {
		if errors.Is(err, ratelimit.ErrDailyLimitReached) {
			return nil
		}
		h.Metrics.Failed.Add(1)
		slog.Error("due_date_reminder_email_failed", "taskId", payload.TaskID, "assigneeUserId", payload.AssigneeUserID, "kind", payload.Kind, "occurredAt", h.now().UTC().Format(time.RFC3339))
		return err
	}
	h.Metrics.Sent.Add(1)
	slog.Info("due_date_reminder_email_sent", "taskId", payload.TaskID, "assigneeUserId", payload.AssigneeUserID, "kind", payload.Kind, "occurredAt", h.now().UTC().Format(time.RFC3339))
	return nil
}

func (h Handler) handleDiscussionNotify(raw json.RawMessage) error {
	var payload discussionNotifyPayload
	if err := json.Unmarshal(raw, &payload); err != nil {
		h.Metrics.Failed.Add(1)
		slog.Error("event_dropped", "name", "discussion_notify", "reason", "malformed_payload", "err", err.Error())
		return nil
	}
	if strings.TrimSpace(payload.Email) == "" {
		h.Metrics.Failed.Add(1)
		slog.Error("event_dropped", "name", "discussion_notify", "reason", "missing_email", "messageId", payload.MessageID, "recipientUserId", payload.RecipientUserID)
		return nil
	}
	rendered, err := templates.RenderDiscussionNotify(h.Templates, templates.DiscussionNotifyData{
		AuthorName:      payload.AuthorName,
		DiscussionTitle: payload.DiscussionTitle,
		ProjectName:     payload.ProjectName,
		DiscussionURL:   h.discussionURL(payload.ProjectID, payload.DiscussionID),
		Reason:          payload.Reason,
	})
	if err != nil {
		return err
	}
	if err := h.sendGuarded(payload.Email, rendered, false); err != nil {
		if errors.Is(err, ratelimit.ErrDailyLimitReached) {
			return nil
		}
		h.Metrics.Failed.Add(1)
		slog.Error("discussion_notify_email_failed", "messageId", payload.MessageID, "recipientUserId", payload.RecipientUserID, "reason", payload.Reason, "occurredAt", h.now().UTC().Format(time.RFC3339))
		return err
	}
	h.Metrics.Sent.Add(1)
	slog.Info("discussion_notify_email_sent", "messageId", payload.MessageID, "recipientUserId", payload.RecipientUserID, "reason", payload.Reason, "occurredAt", h.now().UTC().Format(time.RFC3339))
	return nil
}

func dueDateCopy(kind, title, projectName string) (subject, body string) {
	switch kind {
	case "due_tomorrow":
		return "Task due tomorrow: " + title, `"` + title + `" in ` + projectName + ` is due tomorrow.`
	case "overdue":
		return "Overdue task: " + title, `"` + title + `" in ` + projectName + ` is overdue.`
	default:
		return "Task due today: " + title, `"` + title + `" in ` + projectName + ` is due today.`
	}
}

// sendGuarded enforces the UTC daily SMTP soft limit, then retries SMTP.
//
// critical marks account emails (password reset, invite): the user cannot get
// in without them and there is no in-app copy, so they are still sent after
// the soft limit, up to Limit()+AuthReserve. The soft limit leaves headroom
// under the provider's real cap for exactly this. Everything else has an
// in-app notification and is dropped at the soft limit as before.
func (h Handler) sendGuarded(to string, rendered templates.Rendered, critical bool) error {
	ctx := context.Background()
	if h.Limiter != nil {
		count, err := h.Limiter.SentToday(ctx)
		if err != nil {
			slog.Error("smtp_daily_count_failed", "err", err.Error())
			// Fail open on Redis read errors so auth emails are not blocked by a cache blip.
		} else if critical && count >= h.Limiter.Limit() && count < h.Limiter.Limit()+h.AuthReserve {
			h.Metrics.LimitBypassed.Add(1)
			slog.Warn("smtp_daily_limit_bypassed_for_account_email",
				"count", count,
				"limit", h.Limiter.Limit(),
				"ceiling", h.Limiter.Limit()+h.AuthReserve,
				"date", h.now().UTC().Format("2006-01-02"),
			)
		} else if count >= h.Limiter.Limit() {
			h.Metrics.Deferred.Add(1)
			slog.Error("smtp_daily_limit_reached",
				"count", count,
				"limit", h.Limiter.Limit(),
				"date", h.now().UTC().Format("2006-01-02"),
			)
			return ratelimit.ErrDailyLimitReached
		} else {
			h.Limiter.WarnIfNeeded(ctx, count)
		}
	}

	if err := h.sendWithRetry(to, rendered); err != nil {
		return err
	}

	if h.Limiter != nil {
		if _, err := h.Limiter.RecordSent(ctx); err != nil {
			slog.Error("smtp_daily_record_failed", "err", err.Error())
		}
	}
	return nil
}

func (h Handler) sendWithRetry(to string, rendered templates.Rendered) error {
	sleep := h.Sleep
	if sleep == nil {
		sleep = time.Sleep
	}
	var err error
	for attempt := 1; attempt <= 3; attempt++ {
		err = h.Mailer.Send(to, rendered.Subject, rendered.Body)
		if err == nil {
			return nil
		}
		if attempt < 3 {
			sleep(time.Duration(200*(1<<uint(attempt-1))) * time.Millisecond)
		}
	}
	return err
}

func (h Handler) link(path, token string) string {
	base := strings.TrimRight(h.AppPublicURL, "/")
	return base + path + "?token=" + url.QueryEscape(token)
}

func (h Handler) taskURL(projectID, taskID string) string {
	base := strings.TrimRight(h.AppPublicURL, "/")
	return base + "/projects/" + projectID + "/board?task=" + url.QueryEscape(taskID)
}

func (h Handler) discussionURL(projectID, discussionID string) string {
	base := strings.TrimRight(h.AppPublicURL, "/")
	return base + "/projects/" + projectID + "/discussion/" + url.PathEscape(discussionID)
}

func (h Handler) now() time.Time {
	if h.Now != nil {
		return h.Now()
	}
	return time.Now().UTC()
}
