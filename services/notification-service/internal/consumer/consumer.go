package consumer

import (
	"context"
	"errors"
	"log/slog"
	"strings"
	"time"

	"github.com/codersmind/notification-service/internal/handler"
	"github.com/redis/go-redis/v9"
)

const (
	// DefaultMaxAttempts is how many times one event is handled before it is
	// moved to the dead-letter stream.
	DefaultMaxAttempts = 5
	// doneKeyTTL covers the window in which Redis could redeliver an event
	// whose email was sent but whose XACK did not land.
	doneKeyTTL = 7 * 24 * time.Hour
	// dlqMaxLen keeps the dead-letter stream bounded.
	dlqMaxLen = 10000
)

type Consumer struct {
	Redis   *redis.Client
	Stream  string
	Group   string
	Name    string
	Handler handler.Handler
	// MaxAttempts is the delivery cap per event; zero means DefaultMaxAttempts.
	MaxAttempts int

	attempts *attemptTracker
}

func (c *Consumer) EnsureGroup(ctx context.Context) error {
	err := c.Redis.XGroupCreateMkStream(ctx, c.Stream, c.Group, "$").Err()
	if err != nil && !strings.Contains(err.Error(), "BUSYGROUP") {
		return err
	}
	return nil
}

// DLQStream is where events land after exhausting MaxAttempts.
func (c *Consumer) DLQStream() string {
	return c.Stream + ".dlq"
}

func (c *Consumer) doneKey(id string) string {
	return "pm.notification.done:" + c.Group + ":" + id
}

func (c *Consumer) Run(ctx context.Context) error {
	if err := c.EnsureGroup(ctx); err != nil {
		return err
	}
	max := c.MaxAttempts
	if max < 1 {
		max = DefaultMaxAttempts
	}
	c.attempts = newAttemptTracker(max)
	slog.Info("consumer_started", "stream", c.Stream, "group", c.Group, "consumer", c.Name, "maxAttempts", max)

	for {
		if err := ctx.Err(); err != nil {
			return err
		}
		if err := c.read(ctx, "0", 0); err != nil && !errors.Is(err, context.Canceled) {
			slog.Error("consumer_pending_read_failed", "err", err.Error())
		}
		if err := c.read(ctx, ">", 5*time.Second); err != nil && !errors.Is(err, context.Canceled) {
			slog.Error("consumer_read_failed", "err", err.Error())
			time.Sleep(time.Second)
		}
	}
}

func (c *Consumer) read(ctx context.Context, id string, block time.Duration) error {
	args := &redis.XReadGroupArgs{
		Group:    c.Group,
		Consumer: c.Name,
		Streams:  []string{c.Stream, id},
		Count:    10,
		Block:    block,
	}
	streams, err := c.Redis.XReadGroup(ctx, args).Result()
	if err == redis.Nil {
		return nil
	}
	if err != nil {
		return err
	}
	for _, stream := range streams {
		for _, msg := range stream.Messages {
			c.handleMessage(ctx, msg)
		}
	}
	return nil
}

func (c *Consumer) ack(ctx context.Context, id string) {
	if err := c.Redis.XAck(ctx, c.Stream, c.Group, id).Err(); err != nil {
		slog.Error("event_ack_failed", "id", id, "err", err.Error())
		return
	}
	c.attempts.forget(id)
}

func (c *Consumer) handleMessage(ctx context.Context, msg redis.XMessage) {
	raw, _ := msg.Values["data"].(string)
	if raw == "" {
		slog.Error("event_missing_data", "id", msg.ID)
		c.ack(ctx, msg.ID)
		return
	}

	// Already handled (email sent) on an earlier delivery whose XACK was lost:
	// acknowledge without sending a second email.
	if done, err := c.Redis.Exists(ctx, c.doneKey(msg.ID)).Result(); err == nil && done > 0 {
		slog.Info("event_already_handled", "id", msg.ID)
		c.ack(ctx, msg.ID)
		return
	}

	if err := c.Handler.Handle([]byte(raw)); err != nil {
		attempt, giveUp := c.attempts.fail(msg.ID)
		if !giveUp {
			// Left un-ACKed: the pending read at the top of Run retries it.
			slog.Error("event_handle_failed", "id", msg.ID, "attempt", attempt, "err", err.Error())
			return
		}
		c.deadLetter(ctx, msg.ID, raw, attempt, err)
		return
	}

	if err := c.Redis.Set(ctx, c.doneKey(msg.ID), "1", doneKeyTTL).Err(); err != nil {
		slog.Error("event_done_marker_failed", "id", msg.ID, "err", err.Error())
	}
	c.ack(ctx, msg.ID)
}

// deadLetter parks an event that keeps failing so it stops blocking the
// pending list, and stays inspectable/replayable instead of being lost.
func (c *Consumer) deadLetter(ctx context.Context, id, raw string, attempts int, cause error) {
	err := c.Redis.XAdd(ctx, &redis.XAddArgs{
		Stream: c.DLQStream(),
		MaxLen: dlqMaxLen,
		Approx: true,
		Values: map[string]any{
			"data":       raw,
			"originalId": id,
			"attempts":   attempts,
			"error":      cause.Error(),
			"failedAt":   time.Now().UTC().Format(time.RFC3339),
		},
	}).Err()
	if err != nil {
		// Keep it pending rather than lose it; it is retried on the next pass.
		slog.Error("event_dead_letter_failed", "id", id, "err", err.Error())
		return
	}
	slog.Error("event_dead_lettered", "id", id, "attempts", attempts, "dlq", c.DLQStream(), "err", cause.Error())
	c.ack(ctx, id)
}
