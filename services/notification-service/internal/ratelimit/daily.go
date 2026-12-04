package ratelimit

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strconv"
	"sync"
	"time"

	"github.com/redis/go-redis/v9"
)

// ErrDailyLimitReached is returned when today's outbound send count is at or above the soft limit.
var ErrDailyLimitReached = errors.New("smtp_daily_limit_reached")

const (
	sentKeyPrefix   = "pm.notification.smtp.sent:"
	warnedKeyPrefix = "pm.notification.smtp.warned:"
	keyTTL          = 48 * time.Hour
)

// DailyLimiter tracks SMTP sends per UTC calendar day.
type DailyLimiter interface {
	SentToday(ctx context.Context) (int64, error)
	RecordSent(ctx context.Context) (int64, error)
	Limit() int64
	WarnAt() int64
	// WarnIfNeeded logs at most one WARN per UTC day when count >= WarnAt.
	WarnIfNeeded(ctx context.Context, count int64)
}

type RedisDaily struct {
	Redis *redis.Client
	limit int64
	warn  int64
	Now   func() time.Time
}

func NewRedisDaily(rdb *redis.Client, limit int64) *RedisDaily {
	if limit < 1 {
		limit = 1800
	}
	return &RedisDaily{
		Redis: rdb,
		limit: limit,
		warn:  limit * 80 / 100,
	}
}

func (d *RedisDaily) Limit() int64  { return d.limit }
func (d *RedisDaily) WarnAt() int64 { return d.warn }

func (d *RedisDaily) now() time.Time {
	if d.Now != nil {
		return d.Now().UTC()
	}
	return time.Now().UTC()
}

func (d *RedisDaily) dateKey() string {
	return d.now().Format("2006-01-02")
}

func (d *RedisDaily) SentToday(ctx context.Context) (int64, error) {
	val, err := d.Redis.Get(ctx, sentKeyPrefix+d.dateKey()).Result()
	if err == redis.Nil {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	n, err := strconv.ParseInt(val, 10, 64)
	if err != nil {
		return 0, fmt.Errorf("parse sent count: %w", err)
	}
	return n, nil
}

func (d *RedisDaily) RecordSent(ctx context.Context) (int64, error) {
	key := sentKeyPrefix + d.dateKey()
	n, err := d.Redis.Incr(ctx, key).Result()
	if err != nil {
		return 0, err
	}
	if n == 1 {
		_ = d.Redis.Expire(ctx, key, keyTTL).Err()
	}
	return n, nil
}

func (d *RedisDaily) WarnIfNeeded(ctx context.Context, count int64) {
	if count < d.warn {
		return
	}
	warnKey := warnedKeyPrefix + d.dateKey()
	ok, err := d.Redis.SetNX(ctx, warnKey, "1", keyTTL).Result()
	if err != nil || !ok {
		return
	}
	slog.Warn("smtp_daily_limit_approaching",
		"count", count,
		"warnAt", d.warn,
		"limit", d.limit,
		"date", d.dateKey(),
	)
}

// MemoryDaily is an in-process limiter for unit tests.
type MemoryDaily struct {
	mu      sync.Mutex
	count   int64
	warned  bool
	limit   int64
	warn    int64
	date    string
	Now     func() time.Time
	WarnLog func(count, warnAt, limit int64, date string)
}

func NewMemoryDaily(limit int64) *MemoryDaily {
	if limit < 1 {
		limit = 1800
	}
	return &MemoryDaily{limit: limit, warn: limit * 80 / 100}
}

func (m *MemoryDaily) Limit() int64  { return m.limit }
func (m *MemoryDaily) WarnAt() int64 { return m.warn }

func (m *MemoryDaily) now() time.Time {
	if m.Now != nil {
		return m.Now().UTC()
	}
	return time.Now().UTC()
}

func (m *MemoryDaily) rollover() {
	day := m.now().Format("2006-01-02")
	if m.date != day {
		m.date = day
		m.count = 0
		m.warned = false
	}
}

func (m *MemoryDaily) SentToday(_ context.Context) (int64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.rollover()
	return m.count, nil
}

func (m *MemoryDaily) RecordSent(_ context.Context) (int64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.rollover()
	m.count++
	return m.count, nil
}

func (m *MemoryDaily) WarnIfNeeded(_ context.Context, count int64) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.rollover()
	if count < m.warn || m.warned {
		return
	}
	m.warned = true
	if m.WarnLog != nil {
		m.WarnLog(count, m.warn, m.limit, m.date)
	} else {
		slog.Warn("smtp_daily_limit_approaching",
			"count", count,
			"warnAt", m.warn,
			"limit", m.limit,
			"date", m.date,
		)
	}
}

// Seed sets the in-memory count (tests only).
func (m *MemoryDaily) Seed(count int64) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.rollover()
	m.count = count
}
