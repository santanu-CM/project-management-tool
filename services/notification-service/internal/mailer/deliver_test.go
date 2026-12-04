package mailer

import (
	"bufio"
	"net"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeSMTP is a minimal plain-SMTP server that records one conversation.
type fakeSMTP struct {
	listener net.Listener
	mu       sync.Mutex
	commands []string
	data     string
	// stall makes the server accept the connection and then say nothing.
	stall bool
}

func startFakeSMTP(t *testing.T, stall bool) *fakeSMTP {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	server := &fakeSMTP{listener: listener, stall: stall}
	t.Cleanup(func() { _ = listener.Close() })
	go server.serve()
	return server
}

func (s *fakeSMTP) hostPort(t *testing.T) (string, string) {
	t.Helper()
	host, port, err := net.SplitHostPort(s.listener.Addr().String())
	if err != nil {
		t.Fatal(err)
	}
	return host, port
}

func (s *fakeSMTP) serve() {
	conn, err := s.listener.Accept()
	if err != nil {
		return
	}
	defer conn.Close()
	if s.stall {
		time.Sleep(3 * time.Second)
		return
	}
	reader := bufio.NewReader(conn)
	write := func(line string) { _, _ = conn.Write([]byte(line + "\r\n")) }
	write("220 fake ESMTP")
	for {
		line, err := reader.ReadString('\n')
		if err != nil {
			return
		}
		line = strings.TrimRight(line, "\r\n")
		s.mu.Lock()
		s.commands = append(s.commands, line)
		s.mu.Unlock()
		upper := strings.ToUpper(line)
		switch {
		case strings.HasPrefix(upper, "EHLO"), strings.HasPrefix(upper, "HELO"):
			write("250 fake")
		case strings.HasPrefix(upper, "DATA"):
			write("354 go ahead")
			var body strings.Builder
			for {
				dataLine, err := reader.ReadString('\n')
				if err != nil {
					return
				}
				if dataLine == ".\r\n" {
					break
				}
				body.WriteString(dataLine)
			}
			s.mu.Lock()
			s.data = body.String()
			s.mu.Unlock()
			write("250 queued")
		case strings.HasPrefix(upper, "QUIT"):
			write("221 bye")
			return
		default:
			write("250 ok")
		}
	}
}

func (s *fakeSMTP) snapshot() ([]string, string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]string(nil), s.commands...), s.data
}

func TestSendDeliversOverPlainSMTP(t *testing.T) {
	server := startFakeSMTP(t, false)
	host, port := server.hostPort(t)
	m := Mailer{Host: host, Port: port, From: "noreply@example.com", Timeout: 2 * time.Second}

	if err := m.Send("user@example.com", "Hello\r\nBcc: evil@example.com", "Body line\n"); err != nil {
		t.Fatalf("Send: %v", err)
	}

	commands, data := server.snapshot()
	joined := strings.Join(commands, "\n")
	if !strings.Contains(joined, "MAIL FROM:<noreply@example.com>") {
		t.Fatalf("missing MAIL FROM, got:\n%s", joined)
	}
	if !strings.Contains(joined, "RCPT TO:<user@example.com>") {
		t.Fatalf("missing RCPT TO, got:\n%s", joined)
	}
	if strings.Count(joined, "RCPT TO:") != 1 {
		t.Fatalf("expected exactly one recipient, got:\n%s", joined)
	}
	if !strings.Contains(data, "Subject: Hello Bcc: evil@example.com\r\n") {
		t.Fatalf("subject should be one sanitized line, got:\n%s", data)
	}
	if !strings.HasSuffix(data, "\r\n\r\nBody line\r\n") {
		t.Fatalf("unexpected body, got:\n%q", data)
	}
}

func TestSendRefusesCredentialsWithoutTLS(t *testing.T) {
	m := Mailer{Host: "smtp.example.com", Port: "25", From: "noreply@example.com", Username: "u", Password: "p"}
	err := m.Send("user@example.com", "s", "b")
	if err == nil || !strings.Contains(err.Error(), "without TLS") {
		t.Fatalf("expected a refusal to send credentials without TLS, got %v", err)
	}
}

func TestSendRejectsUnknownTLSMode(t *testing.T) {
	m := Mailer{Host: "smtp.example.com", Port: "25", From: "noreply@example.com", TLSMode: "sometimes"}
	if err := m.Send("user@example.com", "s", "b"); err == nil {
		t.Fatal("expected an error for an unsupported TLS mode")
	}
	if ValidTLSMode("sometimes") || !ValidTLSMode("starttls") || !ValidTLSMode("") {
		t.Fatal("ValidTLSMode mismatch")
	}
}

func TestSendFailsWhenStartTLSIsNotOffered(t *testing.T) {
	server := startFakeSMTP(t, false)
	host, port := server.hostPort(t)
	m := Mailer{Host: host, Port: port, From: "noreply@example.com", TLSMode: TLSStartTLS, Timeout: 2 * time.Second}
	err := m.Send("user@example.com", "s", "b")
	if err == nil || !strings.Contains(err.Error(), "STARTTLS") {
		t.Fatalf("expected a STARTTLS error, got %v", err)
	}
	if _, data := server.snapshot(); data != "" {
		t.Fatal("no message may be sent when STARTTLS is required but unavailable")
	}
}

func TestSendTimesOutOnStalledServer(t *testing.T) {
	server := startFakeSMTP(t, true)
	host, port := server.hostPort(t)
	m := Mailer{Host: host, Port: port, From: "noreply@example.com", Timeout: 200 * time.Millisecond}

	start := time.Now()
	err := m.Send("user@example.com", "s", "b")
	if err == nil {
		t.Fatal("expected a timeout error from a stalled server")
	}
	if elapsed := time.Since(start); elapsed > 2*time.Second {
		t.Fatalf("Send blocked for %s; the deadline should stop it", elapsed)
	}
}
