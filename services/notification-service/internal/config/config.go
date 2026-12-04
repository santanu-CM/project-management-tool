package config

import (
	"fmt"
	"os"
	"strconv"
)

type Config struct {
	RedisURL       string
	StreamKey      string
	GroupName      string
	ConsumerName   string
	SMTPHost       string
	SMTPPort       string
	SMTPFrom       string
	SMTPUsername   string
	SMTPPassword   string
	// SMTPTLS is "none" (local Mailpit), "starttls" (587) or "implicit" (465).
	SMTPTLS        string
	AppPublicURL   string
	MetricsAddr    string
	SMTPDailyLimit int64
	// SMTPDailyAuthReserve: account emails allowed above SMTPDailyLimit per day.
	SMTPDailyAuthReserve int64
}

func Load() (Config, error) {
	limit, err := strconv.ParseInt(env("SMTP_DAILY_LIMIT", "1800"), 10, 64)
	if err != nil || limit < 1 {
		return Config{}, fmt.Errorf("SMTP_DAILY_LIMIT must be a positive integer")
	}
	reserve, err := strconv.ParseInt(env("SMTP_DAILY_AUTH_RESERVE", "150"), 10, 64)
	if err != nil || reserve < 0 {
		return Config{}, fmt.Errorf("SMTP_DAILY_AUTH_RESERVE must be zero or a positive integer")
	}
	cfg := Config{
		SMTPDailyAuthReserve: reserve,
		RedisURL:       env("REDIS_URL", "redis://localhost:6380"),
		StreamKey:      env("EVENT_STREAM", "pm.events"),
		GroupName:      env("NOTIFICATION_GROUP", "notification-service"),
		ConsumerName:   env("NOTIFICATION_CONSUMER", "notifier-1"),
		SMTPHost:       env("SMTP_HOST", "localhost"),
		SMTPPort:       env("SMTP_PORT", "1025"),
		SMTPFrom:       env("SMTP_FROM", "noreply@localhost"),
		SMTPUsername:   os.Getenv("SMTP_USERNAME"),
		SMTPPassword:   os.Getenv("SMTP_PASSWORD"),
		SMTPTLS:        env("SMTP_TLS", "none"),
		AppPublicURL:   env("APP_PUBLIC_URL", "http://localhost:5173"),
		MetricsAddr:    ":" + env("NOTIFICATION_METRICS_PORT", "8081"),
		SMTPDailyLimit: limit,
	}
	if _, err := strconv.Atoi(cfg.SMTPPort); err != nil {
		return Config{}, fmt.Errorf("SMTP_PORT: %w", err)
	}
	switch cfg.SMTPTLS {
	case "none", "starttls", "implicit":
	default:
		return Config{}, fmt.Errorf("SMTP_TLS must be none, starttls or implicit")
	}
	if cfg.SMTPUsername != "" && cfg.SMTPTLS == "none" {
		return Config{}, fmt.Errorf("SMTP_USERNAME is set but SMTP_TLS is none: credentials are never sent without TLS")
	}
	if cfg.SMTPUsername != "" && cfg.SMTPPassword == "" {
		return Config{}, fmt.Errorf("SMTP_PASSWORD is required when SMTP_USERNAME is set")
	}
	return cfg, nil
}

func env(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}
