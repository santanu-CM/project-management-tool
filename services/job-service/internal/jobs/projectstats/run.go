package projectstats

import (
	"context"
	"fmt"
	"time"
)

type Store interface {
	UpsertAllProjectDailyStats(ctx context.Context, statDate time.Time) (int64, error)
}

func Run(ctx context.Context, nowUTC time.Time, store Store) (int64, error) {
	day := time.Date(nowUTC.UTC().Year(), nowUTC.UTC().Month(), nowUTC.UTC().Day(), 0, 0, 0, 0, time.UTC)
	n, err := store.UpsertAllProjectDailyStats(ctx, day)
	if err != nil {
		return 0, fmt.Errorf("upsert project daily stats: %w", err)
	}
	return n, nil
}
