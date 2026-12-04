package config

import (
	"strings"
	"testing"
)

func TestValidateJWTSecret(t *testing.T) {
	long := strings.Repeat("k", 48)
	cases := []struct {
		name    string
		secret  string
		appEnv  string
		wantErr bool
	}{
		{"empty is rejected in development", "", "development", true},
		{"empty is rejected in production", "", "production", true},
		{"compose placeholder allowed in development", "replace-me-before-running-api", "development", false},
		{"compose placeholder rejected in production", "replace-me-before-running-api", "production", true},
		{"api placeholder rejected in production", "dev-only-change-me", "production", true},
		{"short secret rejected in production", "short-secret", "production", true},
		{"long secret accepted in production", long, "production", false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			err := validateJWTSecret(tc.secret, tc.appEnv)
			if (err != nil) != tc.wantErr {
				t.Fatalf("validateJWTSecret(%q, %q) error = %v, wantErr %v", tc.secret, tc.appEnv, err, tc.wantErr)
			}
		})
	}
}

func TestLoadRequiresDatabaseURLAndValidTTL(t *testing.T) {
	t.Setenv("JWT_SECRET", "replace-me-before-running-api")
	t.Setenv("APP_ENV", "")
	t.Setenv("DATABASE_URL", "")
	t.Setenv("REALTIME_MEMBERSHIP_TTL", "")
	if _, err := Load(); err == nil {
		t.Fatal("Load() should fail without DATABASE_URL")
	}
	t.Setenv("DATABASE_URL", "postgres://u:p@localhost:5433/db")
	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load(): %v", err)
	}
	if cfg.MembershipTTL.Seconds() != 30 {
		t.Fatalf("default MembershipTTL = %s", cfg.MembershipTTL)
	}
	for _, bad := range []string{"0s", "10m", "soon"} {
		t.Setenv("REALTIME_MEMBERSHIP_TTL", bad)
		if _, err := Load(); err == nil {
			t.Fatalf("REALTIME_MEMBERSHIP_TTL=%q should be rejected", bad)
		}
	}
}

func TestLoadRequiresJWTSecret(t *testing.T) {
	t.Setenv("DATABASE_URL", "postgres://u:p@localhost:5433/db")
	t.Setenv("REALTIME_MEMBERSHIP_TTL", "")
	t.Setenv("JWT_SECRET", "")
	t.Setenv("APP_ENV", "")
	if _, err := Load(); err == nil {
		t.Fatal("Load() should fail when JWT_SECRET is unset")
	}

	t.Setenv("JWT_SECRET", "replace-me-before-running-api")
	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load() in development with the compose default: %v", err)
	}
	if cfg.JWTSecret != "replace-me-before-running-api" {
		t.Fatalf("JWTSecret = %q", cfg.JWTSecret)
	}

	t.Setenv("APP_ENV", "production")
	if _, err := Load(); err == nil {
		t.Fatal("Load() should reject the placeholder secret in production")
	}
}
