package fanout

import (
	"context"
	"encoding/json"
	"log/slog"

	"github.com/codersmind/realtime-service/internal/filter"
	"github.com/codersmind/realtime-service/internal/hub"
	"github.com/codersmind/realtime-service/internal/metrics"
	"github.com/codersmind/realtime-service/internal/policy"
	"github.com/redis/go-redis/v9"
)

const ChannelPrefix = "pm.realtime.org."

type Envelope struct {
	Name    string          `json:"name"`
	Payload json.RawMessage `json:"payload"`
}

type payloadOrg struct {
	OrgID string `json:"orgId"`
}

type Processor struct {
	Redis  *redis.Client
	Hub    *hub.Hub
	Never  []string
	Allow  []string
	Metrics *metrics.Counters
}

func Classify(raw []byte, never, allow []string) (filter.Decision, string, string) {
	var env Envelope
	if err := json.Unmarshal(raw, &env); err != nil || env.Name == "" {
		return filter.Malformed, "", ""
	}
	var org payloadOrg
	if len(env.Payload) > 0 {
		_ = json.Unmarshal(env.Payload, &org)
	}
	return filter.Decide(env.Name, org.OrgID, never, allow), env.Name, org.OrgID
}

func (p Processor) HandleStreamPayload(ctx context.Context, raw []byte) {
	decision, name, orgID := Classify(raw, p.Never, p.Allow)
	switch decision {
	case filter.Malformed:
		slog.Info("event_skipped", "reason", "malformed")
		return
	case filter.NeverBroadcast:
		p.Metrics.DroppedNever.Add(1)
		slog.Info("event_skipped", "reason", "never_broadcast", "name", name)
		return
	case filter.NotAllowlisted:
		p.Metrics.DroppedAllow.Add(1)
		slog.Info("event_skipped", "reason", "not_allowlisted", "name", name)
		return
	case filter.MissingOrg:
		p.Metrics.DroppedOrg.Add(1)
		slog.Info("event_skipped", "reason", "missing_org", "name", name)
		return
	case filter.Broadcast:
		if err := p.Redis.Publish(ctx, ChannelPrefix+orgID, raw).Err(); err != nil {
			slog.Error("realtime_publish_failed", "err", err.Error())
		}
		return
	}
}

func (p Processor) ListenPubSub(ctx context.Context) error {
	sub := p.Redis.PSubscribe(ctx, ChannelPrefix+"*")
	defer func() { _ = sub.Close() }()
	ch := sub.Channel()
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case msg, ok := <-ch:
			if !ok {
				return nil
			}
			orgID := msg.Channel[len(ChannelPrefix):]
			sent := p.Hub.Broadcast(orgID, []byte(msg.Payload))
			p.Metrics.Broadcast.Add(int64(sent))
		}
	}
}

func Channel(orgID string) string {
	return ChannelPrefix + orgID
}

func DefaultAllow() []string {
	return append([]string{}, policy.AllowList...)
}
