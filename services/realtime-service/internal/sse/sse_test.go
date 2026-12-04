package sse

import (
	"bufio"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/codersmind/realtime-service/internal/hub"
	"github.com/golang-jwt/jwt/v5"
)

const secret = "test-sse-secret"

func sign(t *testing.T, orgID string, exp time.Time) string {
	t.Helper()
	tok := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{
		"typ":   "sse",
		"sub":   "user-1",
		"orgId": orgID,
		"exp":   exp.Unix(),
		"iat":   time.Now().Add(-time.Minute).Unix(),
	})
	s, err := tok.SignedString([]byte(secret))
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func TestRejectsInvalidAndExpiredTicket(t *testing.T) {
	h := Handler{Secret: secret, Hub: hub.New()}
	srv := httptest.NewServer(h)
	defer srv.Close()

	res, err := http.Get(srv.URL + "/events?ticket=nope")
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("invalid ticket status %d", res.StatusCode)
	}

	expired := sign(t, "org-a", time.Now().Add(-time.Minute))
	res, err = http.Get(srv.URL + "/events?ticket=" + expired)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("expired ticket status %d", res.StatusCode)
	}

	access := jwt.NewWithClaims(jwt.SigningMethodHS256, jwt.MapClaims{
		"sub":   "user-1",
		"orgId": "org-a",
		"exp":   time.Now().Add(time.Hour).Unix(),
	})
	raw, _ := access.SignedString([]byte(secret))
	res, err = http.Get(srv.URL + "/events?ticket=" + raw)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusUnauthorized {
		t.Fatalf("access JWT as ticket status %d", res.StatusCode)
	}
}

func TestAllowListedOrgANotDeliveredToOrgB(t *testing.T) {
	local := hub.New()
	h := Handler{Secret: secret, Hub: local, Heartbeat: time.Hour}
	srv := httptest.NewServer(h)
	defer srv.Close()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL+"?ticket="+sign(t, "org-b", time.Now().Add(time.Minute)), nil)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != 200 {
		t.Fatalf("status %d", res.StatusCode)
	}

	time.Sleep(50 * time.Millisecond)
	local.Broadcast("org-a", []byte(`{"name":"due_date_reminder","payload":{"orgId":"org-a","assigneeUserId":"user-1"}}`))

	done := make(chan string, 1)
	go func() {
		r := bufio.NewReader(res.Body)
		line, err := r.ReadString('\n')
		if err != nil && err != io.EOF {
			done <- "err:" + err.Error()
			return
		}
		done <- line
	}()

	select {
	case got := <-done:
		if strings.Contains(got, "due_date_reminder") {
			t.Fatalf("org B received org A event: %q", got)
		}
	case <-time.After(200 * time.Millisecond):
	}
}

func TestAllowListedOrgADeliveredToOrgA(t *testing.T) {
	local := hub.New()
	h := Handler{Secret: secret, Hub: local, Heartbeat: time.Hour}
	srv := httptest.NewServer(h)
	defer srv.Close()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, http.MethodGet, srv.URL+"?ticket="+sign(t, "org-a", time.Now().Add(time.Minute)), nil)
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()

	time.Sleep(50 * time.Millisecond)
	payload := `{"name":"due_date_reminder","payload":{"orgId":"org-a","assigneeUserId":"user-1"}}`
	if local.Broadcast("org-a", []byte(payload)) != 1 {
		t.Fatal("expected 1 subscriber")
	}

	got := make(chan string, 1)
	go func() {
		r := bufio.NewReader(res.Body)
		var body strings.Builder
		for {
			line, err := r.ReadString('\n')
			body.WriteString(line)
			if strings.Contains(body.String(), "due_date_reminder") {
				got <- body.String()
				return
			}
			if err != nil {
				got <- body.String()
				return
			}
		}
	}()

	select {
	case s := <-got:
		if !strings.Contains(s, "due_date_reminder") {
			t.Fatalf("org A did not receive event: %q", s)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for org A event")
	}
	cancel()
}
