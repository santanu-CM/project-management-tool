package config

import (
	"fmt"
	"os"
	"strconv"
	"time"
)

type Config struct {
	RedisURL     string
	StreamKey    string
	DatabaseURL  string
	MetricsAddr  string
	CronSpec     string
	StaleRunAfter time.Duration
	RunOnStart   bool
}

func Load() (Config, error) {
	stale := env("JOB_STALE_RUN_AFTER", "10m")
	staleDur, err := time.ParseDuration(stale)
	if err != nil {
		return Config{}, fmt.Errorf("JOB_STALE_RUN_AFTER: %w", err)
	}
	cfg := Config{
		RedisURL:      env("REDIS_URL", "redis://localhost:6380"),
		StreamKey:     env("EVENT_STREAM", "pm.events"),
		DatabaseURL:   os.Getenv("DATABASE_URL"),
		MetricsAddr:   ":" + env("JOB_METRICS_PORT", "8082"),
		CronSpec:      env("JOB_CRON_SPEC", "*/15 * * * *"),
		StaleRunAfter: staleDur,
		RunOnStart:    env("JOB_RUN_ON_START", "true") != "false",
	}
	if cfg.DatabaseURL == "" {
		return Config{}, fmt.Errorf("DATABASE_URL is required")
	}
	if _, err := strconv.Atoi(env("JOB_METRICS_PORT", "8082")); err != nil {
		return Config{}, fmt.Errorf("JOB_METRICS_PORT: %w", err)
	}
	return cfg, nil
}

func env(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}
