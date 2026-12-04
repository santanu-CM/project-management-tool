package publisher

import (
	"context"
	"encoding/json"
	"time"

	"github.com/codersmind/job-service/internal/jobs/duedate"
	"github.com/redis/go-redis/v9"
)

type RedisPublisher struct {
	Redis  *redis.Client
	Stream string
}

type envelope struct {
	Name       string         `json:"name"`
	Version    int            `json:"version"`
	OccurredAt string         `json:"occurredAt"`
	Payload    map[string]any `json:"payload"`
}

func (p RedisPublisher) Publish(ctx context.Context, ev duedate.Event) error {
	body, err := json.Marshal(envelope{
		Name:       "due_date_reminder",
		Version:    1,
		OccurredAt: ev.OccurredAt.UTC().Format(time.RFC3339),
		Payload: map[string]any{
			"taskId":         ev.TaskID,
			"orgId":          ev.OrgID,
			"projectId":      ev.ProjectID,
			"title":          ev.Title,
			"projectName":    ev.ProjectName,
			"assigneeUserId": ev.AssigneeUserID,
			"email":          ev.Email,
			"dueDate":        ev.DueDate,
			"kind":           string(ev.Kind),
			"timezone":       ev.Timezone,
		},
	})
	if err != nil {
		return err
	}
	return p.Redis.XAdd(ctx, &redis.XAddArgs{
		Stream: p.Stream,
		Values: map[string]any{"data": string(body)},
	}).Err()
}
