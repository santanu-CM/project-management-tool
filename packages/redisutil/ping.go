package redisutil

import (
	"context"
	"log/slog"
	"time"

	"github.com/redis/go-redis/v9"
)

const (
	maxAttempts = 8
	initialDelay = 200 * time.Millisecond
	maxDelay     = 2 * time.Second
)

func Ping(ctx context.Context, rdb *redis.Client) error {
	return pingWithRetry(ctx, func(ctx context.Context) error {
		return rdb.Ping(ctx).Err()
	})
}

func pingWithRetry(ctx context.Context, ping func(context.Context) error) error {
	delay := initialDelay
	var last error
	for attempt := 1; attempt <= maxAttempts; attempt++ {
		last = ping(ctx)
		if last == nil {
			if attempt > 1 {
				slog.Info("redis_ready", "attempt", attempt)
			}
			return nil
		}
		slog.Info("redis_ping_retry", "attempt", attempt, "err", last.Error())
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(delay):
		}
		if delay < maxDelay {
			delay *= 2
		}
	}
	return last
}
