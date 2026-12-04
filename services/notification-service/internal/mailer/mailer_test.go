package mailer

import (
	"strings"
	"testing"
	"time"
)

var fixedNow = time.Date(2026, 11, 14, 9, 0, 0, 0, time.UTC)

func headerBlock(t *testing.T, msg []byte) []string {
	t.Helper()
	head, _, ok := strings.Cut(string(msg), "\r\n\r\n")
	if !ok {
		t.Fatalf("message has no header/body separator: %q", msg)
	}
	return strings.Split(head, "\r\n")
}

func TestBuildMessageSubjectCannotInjectHeaders(t *testing.T) {
	subject := "You were assigned: Fix login\r\nBcc: attacker@evil.example\r\n\r\nInjected body"
	msg := BuildMessage("noreply@example.com", "user@example.com", subject, "Real body\n", fixedNow)

	headers := headerBlock(t, msg)
	want := []string{"From", "To", "Subject", "Date", "MIME-Version", "Content-Type"}
	if len(headers) != len(want) {
		t.Fatalf("expected %d header lines, got %d: %q", len(want), len(headers), headers)
	}
	for i, name := range want {
		if !strings.HasPrefix(headers[i], name+": ") {
			t.Fatalf("header %d = %q, want prefix %q", i, headers[i], name+": ")
		}
	}
	for _, line := range headers {
		if strings.HasPrefix(strings.ToLower(line), "bcc:") {
			t.Fatalf("injected Bcc header present: %q", line)
		}
	}
	_, body, _ := strings.Cut(string(msg), "\r\n\r\n")
	if body != "Real body\n" {
		t.Fatalf("body = %q, want the template body only", body)
	}
	if !strings.Contains(headers[2], "Bcc: attacker@evil.example") {
		t.Fatalf("sanitized text should stay inside the Subject line, got %q", headers[2])
	}
}

func TestSanitizeHeaderValue(t *testing.T) {
	cases := map[string]string{
		"plain subject":           "plain subject",
		"line\nbreak":             "line break",
		"carriage\r\nreturn":      "carriage return",
		"tab\tand\x00null":        "tab and null",
		"  many   spaces  ":       "many spaces",
		"unicode separator":  "unicode separator",
		"lone\rCR and lone\nLF\n": "lone CR and lone LF",
	}
	for in, want := range cases {
		if got := SanitizeHeaderValue(in); got != want {
			t.Errorf("SanitizeHeaderValue(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestEncodeSubjectNonASCIIIsSingleEncodedLine(t *testing.T) {
	got := EncodeSubject("Aufgabe: Überprüfung\nfällig")
	if strings.ContainsAny(got, "\r\n") {
		t.Fatalf("encoded subject contains a line break: %q", got)
	}
	if !strings.HasPrefix(got, "=?utf-8?q?") {
		t.Fatalf("non-ASCII subject should be RFC 2047 encoded, got %q", got)
	}
	if plain := EncodeSubject("Password reset"); plain != "Password reset" {
		t.Fatalf("ASCII subject should be unchanged, got %q", plain)
	}
}

func TestMailboxRejectsInvalidAddresses(t *testing.T) {
	if _, err := mailbox("not-an-address"); err == nil {
		t.Fatal("expected an error for an invalid address")
	}
	if got, err := mailbox("  Jane <jane@example.com> "); err != nil || got != "jane@example.com" {
		t.Fatalf("mailbox = %q, %v", got, err)
	}
}
