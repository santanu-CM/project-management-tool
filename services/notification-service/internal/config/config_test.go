package config

import "testing"

func clearSMTPEnv(t *testing.T) {
	t.Helper()
	for _, key := range []string{"SMTP_TLS", "SMTP_USERNAME", "SMTP_PASSWORD", "SMTP_PORT", "SMTP_DAILY_LIMIT"} {
		t.Setenv(key, "")
	}
}

func TestLoadDefaultsSuitMailpit(t *testing.T) {
	clearSMTPEnv(t)
	cfg, err := Load()
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if cfg.SMTPTLS != "none" || cfg.SMTPUsername != "" {
		t.Fatalf("unexpected defaults: tls=%q user=%q", cfg.SMTPTLS, cfg.SMTPUsername)
	}
}

func TestLoadRejectsCredentialsWithoutTLS(t *testing.T) {
	clearSMTPEnv(t)
	t.Setenv("SMTP_USERNAME", "mailer@example.com")
	t.Setenv("SMTP_PASSWORD", "secret")
	if _, err := Load(); err == nil {
		t.Fatal("credentials with SMTP_TLS=none must be rejected")
	}
	t.Setenv("SMTP_TLS", "starttls")
	if _, err := Load(); err != nil {
		t.Fatalf("credentials with starttls should load: %v", err)
	}
}

func TestLoadRejectsUnknownTLSModeAndMissingPassword(t *testing.T) {
	clearSMTPEnv(t)
	t.Setenv("SMTP_TLS", "sometimes")
	if _, err := Load(); err == nil {
		t.Fatal("unknown SMTP_TLS must be rejected")
	}
	t.Setenv("SMTP_TLS", "implicit")
	t.Setenv("SMTP_USERNAME", "mailer@example.com")
	if _, err := Load(); err == nil {
		t.Fatal("a username without a password must be rejected")
	}
}
