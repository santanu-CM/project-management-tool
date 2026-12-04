package config

import (
	"fmt"
	"os"
	"strconv"
	"time"
)

// Values shipped in .env.example, docker-compose.yml and the API's code
// default. They are public, so a ticket signed with one can be forged by
// anyone; they are accepted only outside production.
var placeholderJWTSecrets = map[string]bool{
	"replace-me-before-running-api": true,
	"dev-only-change-me":            true,
}

const minProductionJWTSecretLength = 32

type Config struct {
	RedisURL           string
	StreamKey          string
	GroupName          string
	ConsumerName       string
	JWTSecret          string
	NeverBroadcastFile string
	MetricsAddr        string
	// DatabaseURL is a read-only connection used to check project membership.
	DatabaseURL string
	// MembershipTTL is how long the allowed-user set of a project is cached.
	MembershipTTL time.Duration
}

func Load() (Config, error) {
	cfg := Config{
		RedisURL:     env("REDIS_URL", "redis://localhost:6380"),
		StreamKey:    env("EVENT_STREAM", "pm.events"),
		GroupName:    env("REALTIME_GROUP", "realtime-service"),
		ConsumerName: env("REALTIME_CONSUMER", "realtime-1"),
		// No code default: the secret must match the API's JWT_SECRET, so a
		// silent fallback either breaks every ticket or accepts forged ones.
		JWTSecret:          os.Getenv("JWT_SECRET"),
		NeverBroadcastFile: env("NEVER_BROADCAST_FILE", "never-broadcast.json"),
		MetricsAddr:        ":" + env("REALTIME_METRICS_PORT", "8083"),
	}
	if err := validateJWTSecret(cfg.JWTSecret, env("APP_ENV", "development")); err != nil {
		return Config{}, err
	}
	cfg.DatabaseURL = os.Getenv("DATABASE_URL")
	if cfg.DatabaseURL == "" {
		return Config{}, fmt.Errorf("DATABASE_URL is required (project membership checks)")
	}
	ttl, err := time.ParseDuration(env("REALTIME_MEMBERSHIP_TTL", "30s"))
	if err != nil || ttl < time.Second || ttl > 5*time.Minute {
		return Config{}, fmt.Errorf("REALTIME_MEMBERSHIP_TTL must be a duration between 1s and 5m")
	}
	cfg.MembershipTTL = ttl
	if _, err := strconv.Atoi(env("REALTIME_METRICS_PORT", "8083")); err != nil {
		return Config{}, fmt.Errorf("REALTIME_METRICS_PORT: %w", err)
	}
	return cfg, nil
}

func validateJWTSecret(secret, appEnv string) error {
	if secret == "" {
		return fmt.Errorf("JWT_SECRET is required (must match the API's JWT_SECRET)")
	}
	if appEnv != "production" {
		return nil
	}
	if placeholderJWTSecrets[secret] {
		return fmt.Errorf("JWT_SECRET is a placeholder value; set a real secret in production")
	}
	if len(secret) < minProductionJWTSecretLength {
		return fmt.Errorf("JWT_SECRET must be at least %d characters in production", minProductionJWTSecretLength)
	}
	return nil
}

func env(key, fallback string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return fallback
}
