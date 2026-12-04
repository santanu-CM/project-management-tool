package ratelimit

import (
	"context"
	"testing"
	"time"
)

func TestMemoryDailyHardStopThreshold(t *testing.T) {
	lim := NewMemoryDaily(10)
	lim.Now = func() time.Time { return time.Date(2026, 9, 23, 12, 0, 0, 0, time.UTC) }
	lim.Seed(10)
	n, err := lim.SentToday(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if n != 10 {
		t.Fatalf("count=%d", n)
	}
	if n < lim.Limit() {
		t.Fatal("expected at limit")
	}
}

func TestMemoryDailyWarnOnce(t *testing.T) {
	lim := NewMemoryDaily(10) // warnAt = 8
	lim.Now = func() time.Time { return time.Date(2026, 9, 23, 12, 0, 0, 0, time.UTC) }
	var warns int
	lim.WarnLog = func(count, warnAt, limit int64, date string) {
		warns++
		if count < warnAt || warnAt != 8 || limit != 10 || date != "2026-09-23" {
			t.Fatalf("unexpected warn args count=%d warnAt=%d limit=%d date=%s", count, warnAt, limit, date)
		}
	}
	lim.WarnIfNeeded(context.Background(), 7)
	if warns != 0 {
		t.Fatalf("warns=%d before threshold", warns)
	}
	lim.WarnIfNeeded(context.Background(), 8)
	lim.WarnIfNeeded(context.Background(), 9)
	if warns != 1 {
		t.Fatalf("warns=%d want 1", warns)
	}
}

func TestMemoryDailyRecordSent(t *testing.T) {
	lim := NewMemoryDaily(100)
	lim.Now = func() time.Time { return time.Date(2026, 9, 23, 12, 0, 0, 0, time.UTC) }
	n, err := lim.RecordSent(context.Background())
	if err != nil || n != 1 {
		t.Fatalf("n=%d err=%v", n, err)
	}
	n, err = lim.RecordSent(context.Background())
	if err != nil || n != 2 {
		t.Fatalf("n=%d err=%v", n, err)
	}
}
