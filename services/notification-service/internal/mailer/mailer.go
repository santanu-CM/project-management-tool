package mailer

import (
	"crypto/tls"
	"errors"
	"fmt"
	"mime"
	"net"
	"net/mail"
	"net/smtp"
	"strings"
	"time"
	"unicode"
)

// TLS modes for the SMTP connection.
const (
	// TLSNone is plain SMTP. Only for a local catcher such as Mailpit.
	TLSNone = "none"
	// TLSStartTLS upgrades a plain connection with STARTTLS (port 587) and
	// fails if the server does not offer it.
	TLSStartTLS = "starttls"
	// TLSImplicit connects over TLS from the first byte (port 465).
	TLSImplicit = "implicit"
)

const defaultTimeout = 30 * time.Second

type Mailer struct {
	Host string
	Port string
	From string
	// Username and Password enable SMTP AUTH PLAIN when Username is set.
	// Credentials are only ever sent over TLS.
	Username string
	Password string
	// TLSMode is one of TLSNone, TLSStartTLS, TLSImplicit. Empty means TLSNone.
	TLSMode string
	// Timeout bounds the dial and the whole SMTP conversation, so a stalled
	// server cannot block the event consumer. Zero means 30 seconds.
	Timeout time.Duration
}

// ValidTLSMode reports whether mode is a supported SMTP_TLS value.
func ValidTLSMode(mode string) bool {
	switch mode {
	case "", TLSNone, TLSStartTLS, TLSImplicit:
		return true
	}
	return false
}

func (m Mailer) Send(to, subject, body string) error {
	rcpt, err := mailbox(to)
	if err != nil {
		return fmt.Errorf("smtp to: %w", err)
	}
	from, err := mailbox(m.From)
	if err != nil {
		return fmt.Errorf("smtp from: %w", err)
	}
	msg := BuildMessage(from, rcpt, subject, body, time.Now().UTC())
	return m.deliver(from, rcpt, msg)
}

func (m Mailer) deliver(from, rcpt string, msg []byte) error {
	mode := m.TLSMode
	if mode == "" {
		mode = TLSNone
	}
	if !ValidTLSMode(mode) {
		return fmt.Errorf("smtp: unsupported TLS mode %q", mode)
	}
	if m.Username != "" && mode == TLSNone {
		return errors.New("smtp: refusing to send credentials without TLS (set SMTP_TLS=starttls or implicit)")
	}
	timeout := m.Timeout
	if timeout <= 0 {
		timeout = defaultTimeout
	}

	addr := net.JoinHostPort(m.Host, m.Port)
	dialer := &net.Dialer{Timeout: timeout}
	tlsConfig := &tls.Config{ServerName: m.Host, MinVersion: tls.VersionTLS12}

	var conn net.Conn
	var err error
	if mode == TLSImplicit {
		conn, err = tls.DialWithDialer(dialer, "tcp", addr, tlsConfig)
	} else {
		conn, err = dialer.Dial("tcp", addr)
	}
	if err != nil {
		return fmt.Errorf("smtp dial: %w", err)
	}
	// One deadline for the whole conversation.
	if err := conn.SetDeadline(time.Now().Add(2 * timeout)); err != nil {
		_ = conn.Close()
		return fmt.Errorf("smtp deadline: %w", err)
	}

	client, err := smtp.NewClient(conn, m.Host)
	if err != nil {
		_ = conn.Close()
		return fmt.Errorf("smtp greeting: %w", err)
	}
	defer client.Close()

	if mode == TLSStartTLS {
		if ok, _ := client.Extension("STARTTLS"); !ok {
			return errors.New("smtp: server does not offer STARTTLS")
		}
		if err := client.StartTLS(tlsConfig); err != nil {
			return fmt.Errorf("smtp starttls: %w", err)
		}
	}
	if m.Username != "" {
		if err := client.Auth(smtp.PlainAuth("", m.Username, m.Password, m.Host)); err != nil {
			return fmt.Errorf("smtp auth: %w", err)
		}
	}
	if err := client.Mail(from); err != nil {
		return fmt.Errorf("smtp mail from: %w", err)
	}
	if err := client.Rcpt(rcpt); err != nil {
		return fmt.Errorf("smtp rcpt to: %w", err)
	}
	writer, err := client.Data()
	if err != nil {
		return fmt.Errorf("smtp data: %w", err)
	}
	if _, err := writer.Write(msg); err != nil {
		return fmt.Errorf("smtp write: %w", err)
	}
	if err := writer.Close(); err != nil {
		return fmt.Errorf("smtp end of data: %w", err)
	}
	// The message is accepted at this point; a failed QUIT must not turn a
	// delivered email into a retry (and a duplicate).
	_ = client.Quit()
	return nil
}

// BuildMessage assembles the RFC 5322 message. from and to must already be
// bare addresses from mailbox(). The subject is built from user-controlled
// text (task, project, organization and discussion titles, author names), so
// it is sanitized here: a line break in it would otherwise let the author add
// headers or replace the body.
func BuildMessage(from, to, subject, body string, now time.Time) []byte {
	var msg strings.Builder
	fmt.Fprintf(&msg, "From: %s\r\n", from)
	fmt.Fprintf(&msg, "To: %s\r\n", to)
	fmt.Fprintf(&msg, "Subject: %s\r\n", EncodeSubject(subject))
	fmt.Fprintf(&msg, "Date: %s\r\n", now.UTC().Format(time.RFC1123Z))
	msg.WriteString("MIME-Version: 1.0\r\n")
	msg.WriteString("Content-Type: text/plain; charset=utf-8\r\n")
	msg.WriteString("\r\n")
	msg.WriteString(body)
	return []byte(msg.String())
}

// EncodeSubject collapses line breaks and other control characters to single
// spaces and RFC 2047-encodes non-ASCII text, so the result is always exactly
// one header line.
func EncodeSubject(subject string) string {
	return mime.QEncoding.Encode("utf-8", SanitizeHeaderValue(subject))
}

// SanitizeHeaderValue replaces every control character (including CR and LF)
// with a space and collapses runs of whitespace.
func SanitizeHeaderValue(value string) string {
	cleaned := strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || r == ' ' || r == ' ' {
			return ' '
		}
		return r
	}, value)
	return strings.Join(strings.Fields(cleaned), " ")
}

func mailbox(raw string) (string, error) {
	addr, err := mail.ParseAddress(strings.TrimSpace(raw))
	if err != nil {
		return "", err
	}
	if strings.ContainsAny(addr.Address, "\r\n") {
		return "", fmt.Errorf("address contains a line break")
	}
	return addr.Address, nil
}
