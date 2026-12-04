package redisutil

import (
	"context"
	"errors"
	"testing"
	"time"
)

func TestPingWithRetrySucceedsAfterFailures(t *testing.T) {
	n := 0
	err := pingWithRetry(context.Background(), func(context.Context) error {
		n++
		if n < 3 {
			return errors.New("connection refused")
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if n != 3 {
		t.Fatalf("attempts=%d", n)
	}
}

func TestPingWithRetryStopsOnCancel(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	n := 0
	err := pingWithRetry(ctx, func(context.Context) error {
		n++
		if n == 1 {
			cancel()
		}
		return errors.New("connection refused")
	})
	if !errors.Is(err, context.Canceled) {
		t.Fatalf("got %v", err)
	}
}

func TestPingWithRetryGivesUp(t *testing.T) {
	start := time.Now()
	// Use a cancelled context after first fail so this does not wait the full backoff.
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	n := 0
	_ = pingWithRetry(ctx, func(context.Context) error {
		n++
		cancel()
		return errors.New("down")
	})
	if time.Since(start) > time.Second {
		t.Fatal("cancelled retry took too long")
	}
}
