package handler

import (
	"bytes"
	"context"
	"log/slog"
	"strings"
	"testing"
	"time"

	"github.com/codersmind/notification-service/internal/metrics"
	"github.com/codersmind/notification-service/internal/ratelimit"
	"github.com/codersmind/notification-service/internal/templates"
)

type fakeSender struct {
	err   error
	fails int
	calls int
	last  struct{ to, subject, body string }
}

func (f *fakeSender) Send(to, subject, body string) error {
	f.calls++
	f.last.to = to
	f.last.subject = subject
	f.last.body = body
	if f.fails > 0 {
		f.fails--
		return errSMTP
	}
	return f.err
}

var errSMTP = errString("smtp unavailable")

type errString string

func (e errString) Error() string { return string(e) }

func testHandler(t *testing.T, sender Sender) Handler {
	t.Helper()
	tmpl, err := templates.Load(
		"../../templates/password_reset.txt",
		"../../templates/invite_created.txt",
		"../../templates/task_assigned.txt",
		"../../templates/due_date_reminder.txt",
		"../../templates/discussion_notify.txt",
	)
	if err != nil {
		t.Fatal(err)
	}
	lim := ratelimit.NewMemoryDaily(1800)
	lim.Now = func() time.Time { return time.Date(2026, 9, 10, 12, 0, 0, 0, time.UTC) }
	return Handler{
		Mailer:       sender,
		Templates:    tmpl,
		AppPublicURL: "http://localhost:5173",
		Metrics:      &metrics.Counters{DailyLimit: 1800},
		Limiter:      lim,
		Now:          func() time.Time { return time.Date(2026, 9, 10, 12, 0, 0, 0, time.UTC) },
		Sleep:        func(time.Duration) {},
	}
}

func TestSkipsUnknownEvent(t *testing.T) {
	sender := &fakeSender{}
	h := testHandler(t, sender)
	if err := h.Handle([]byte(`{"name":"task_updated","version":1,"occurredAt":"2026-09-10T12:00:00Z","payload":{}}`)); err != nil {
		t.Fatal(err)
	}
	if h.Metrics.Skipped.Load() != 1 {
		t.Fatalf("skipped=%d", h.Metrics.Skipped.Load())
	}
	if sender.calls != 0 {
		t.Fatalf("unexpected send calls=%d", sender.calls)
	}
}

func TestPasswordResetEmailDoesNotLogToken(t *testing.T) {
	var buf bytes.Buffer
	slog.SetDefault(slog.New(slog.NewJSONHandler(&buf, nil)))
	sender := &fakeSender{}
	h := testHandler(t, sender)

	raw := `{"name":"password_reset_requested","version":1,"occurredAt":"2026-09-10T12:00:00Z","payload":{"userId":"user-1","email":"a@example.com","resetToken":"SECRET_RESET_TOKEN","expiresAt":"2026-09-10T13:00:00Z"}}`
	if err := h.Handle([]byte(raw)); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(sender.last.body, "SECRET_RESET_TOKEN") {
		t.Fatal("email body should include the reset token in the URL")
	}
	if strings.Contains(buf.String(), "SECRET_RESET_TOKEN") {
		t.Fatal("logs must not contain resetToken")
	}
	if strings.Contains(buf.String(), "a@example.com") {
		t.Fatal("logs must not contain email")
	}
	if !strings.Contains(buf.String(), `"userId":"user-1"`) {
		t.Fatal("expected userId in log")
	}
}

func TestInviteEmailDoesNotLogToken(t *testing.T) {
	var buf bytes.Buffer
	slog.SetDefault(slog.New(slog.NewJSONHandler(&buf, nil)))
	sender := &fakeSender{}
	h := testHandler(t, sender)

	raw := `{"name":"invite_created","version":1,"occurredAt":"2026-09-10T12:00:00Z","payload":{"inviteId":"inv-1","orgId":"org-1","orgName":"Acme","email":"b@example.com","role":"admin","inviteToken":"SECRET_INVITE_TOKEN","expiresAt":"2026-09-13T12:00:00Z","invitedByUserId":"user-9"}}`
	if err := h.Handle([]byte(raw)); err != nil {
		t.Fatal(err)
	}
	if strings.Contains(buf.String(), "SECRET_INVITE_TOKEN") {
		t.Fatal("logs must not contain inviteToken")
	}
	if !strings.Contains(sender.last.body, "SECRET_INVITE_TOKEN") {
		t.Fatal("email body should include the invite token")
	}
}

func TestSMTPRetryThenSucceeds(t *testing.T) {
	sender := &fakeSender{fails: 2}
	h := testHandler(t, sender)
	raw := `{"name":"password_reset_requested","version":1,"occurredAt":"2026-09-10T12:00:00Z","payload":{"userId":"user-1","email":"a@example.com","resetToken":"tok","expiresAt":"2026-09-10T13:00:00Z"}}`
	if err := h.Handle([]byte(raw)); err != nil {
		t.Fatal(err)
	}
	if sender.calls != 3 {
		t.Fatalf("calls=%d want 3", sender.calls)
	}
}

func TestDropsPasswordResetMissingEmailLoudly(t *testing.T) {
	var buf bytes.Buffer
	slog.SetDefault(slog.New(slog.NewJSONHandler(&buf, nil)))
	sender := &fakeSender{}
	h := testHandler(t, sender)
	raw := `{"name":"password_reset_requested","version":1,"occurredAt":"2026-09-10T12:00:00Z","payload":{"orgId":"org-1","resetToken":"tok"}}`
	if err := h.Handle([]byte(raw)); err != nil {
		t.Fatal(err)
	}
	if sender.calls != 0 {
		t.Fatalf("unexpected send calls=%d", sender.calls)
	}
	if h.Metrics.Failed.Load() != 1 {
		t.Fatalf("failed=%d", h.Metrics.Failed.Load())
	}
	logs := buf.String()
	if !strings.Contains(logs, `"level":"ERROR"`) || !strings.Contains(logs, `"reason":"missing_email"`) {
		t.Fatalf("expected ERROR missing_email log, got %s", logs)
	}
}

func TestDropsInviteMissingEmailLoudly(t *testing.T) {
	var buf bytes.Buffer
	slog.SetDefault(slog.New(slog.NewJSONHandler(&buf, nil)))
	sender := &fakeSender{}
	h := testHandler(t, sender)
	raw := `{"name":"invite_created","version":1,"occurredAt":"2026-09-10T12:00:00Z","payload":{"orgId":"org-1","inviteToken":"tok"}}`
	if err := h.Handle([]byte(raw)); err != nil {
		t.Fatal(err)
	}
	if sender.calls != 0 {
		t.Fatalf("unexpected send calls=%d", sender.calls)
	}
	if h.Metrics.Failed.Load() != 1 {
		t.Fatalf("failed=%d", h.Metrics.Failed.Load())
	}
	logs := buf.String()
	if !strings.Contains(logs, `"level":"ERROR"`) || !strings.Contains(logs, `"reason":"missing_email"`) {
		t.Fatalf("expected ERROR missing_email log, got %s", logs)
	}
}

func TestAcksInvalidJSONLoudly(t *testing.T) {
	var buf bytes.Buffer
	slog.SetDefault(slog.New(slog.NewJSONHandler(&buf, nil)))
	sender := &fakeSender{}
	h := testHandler(t, sender)
	if err := h.Handle([]byte(`{name:due_date_reminder,payload:{}}`)); err != nil {
		t.Fatal(err)
	}
	if sender.calls != 0 {
		t.Fatalf("unexpected send calls=%d", sender.calls)
	}
	if h.Metrics.Failed.Load() != 1 {
		t.Fatalf("failed=%d", h.Metrics.Failed.Load())
	}
	logs := buf.String()
	if !strings.Contains(logs, `"level":"ERROR"`) || !strings.Contains(logs, `"reason":"malformed_json"`) {
		t.Fatalf("expected ERROR malformed_json log, got %s", logs)
	}
}

func TestTaskAssignedEmail(t *testing.T) {
	sender := &fakeSender{}
	h := testHandler(t, sender)
	raw := `{"name":"task_assigned","version":1,"occurredAt":"2026-09-10T12:00:00Z","payload":{"orgId":"org-1","projectId":"proj-1","projectName":"Acme","taskId":"task-1","title":"Ship MVP","assigneeUserId":"u1","email":"a@example.com","assignedByUserId":"u2","dueDate":null}}`
	if err := h.Handle([]byte(raw)); err != nil {
		t.Fatal(err)
	}
	if sender.calls != 1 {
		t.Fatalf("calls=%d", sender.calls)
	}
	if sender.last.to != "a@example.com" {
		t.Fatalf("to=%s", sender.last.to)
	}
	if !strings.Contains(sender.last.body, "Ship MVP") || !strings.Contains(sender.last.body, "Acme") {
		t.Fatalf("body=%s", sender.last.body)
	}
	if !strings.Contains(sender.last.body, "/projects/proj-1/board?task=task-1") {
		t.Fatalf("missing task link: %s", sender.last.body)
	}
}

func TestTaskAssignedMissingEmail(t *testing.T) {
	var buf bytes.Buffer
	slog.SetDefault(slog.New(slog.NewJSONHandler(&buf, nil)))
	sender := &fakeSender{}
	h := testHandler(t, sender)
	raw := `{"name":"task_assigned","version":1,"occurredAt":"2026-09-10T12:00:00Z","payload":{"orgId":"org-1","projectId":"proj-1","projectName":"Acme","taskId":"task-1","title":"Ship","assigneeUserId":"u1","email":"","assignedByUserId":"u2","dueDate":null}}`
	if err := h.Handle([]byte(raw)); err != nil {
		t.Fatal(err)
	}
	if sender.calls != 0 {
		t.Fatalf("calls=%d", sender.calls)
	}
	if !strings.Contains(buf.String(), `"reason":"missing_email"`) {
		t.Fatalf("logs=%s", buf.String())
	}
}

func TestDueDateReminderEmail(t *testing.T) {
	sender := &fakeSender{}
	h := testHandler(t, sender)
	raw := `{"name":"due_date_reminder","version":1,"occurredAt":"2026-09-10T12:00:00Z","payload":{"taskId":"task-1","orgId":"org-1","projectId":"proj-1","title":"Pay invoice","projectName":"Acme","assigneeUserId":"u1","email":"a@example.com","dueDate":"2026-09-10","kind":"due_today","timezone":"UTC"}}`
	if err := h.Handle([]byte(raw)); err != nil {
		t.Fatal(err)
	}
	if sender.calls != 1 {
		t.Fatalf("calls=%d", sender.calls)
	}
	if !strings.Contains(sender.last.subject, "due today") {
		t.Fatalf("subject=%s", sender.last.subject)
	}
	if !strings.Contains(sender.last.body, "2026-09-10") {
		t.Fatalf("body=%s", sender.last.body)
	}
}

func TestDueDateReminderMissingEmail(t *testing.T) {
	var buf bytes.Buffer
	slog.SetDefault(slog.New(slog.NewJSONHandler(&buf, nil)))
	sender := &fakeSender{}
	h := testHandler(t, sender)
	raw := `{"name":"due_date_reminder","version":1,"occurredAt":"2026-09-10T12:00:00Z","payload":{"taskId":"task-1","orgId":"org-1","projectId":"proj-1","title":"Pay","projectName":"Acme","assigneeUserId":"u1","email":"","dueDate":"2026-09-10","kind":"overdue","timezone":"UTC"}}`
	if err := h.Handle([]byte(raw)); err != nil {
		t.Fatal(err)
	}
	if sender.calls != 0 {
		t.Fatalf("calls=%d", sender.calls)
	}
	if !strings.Contains(buf.String(), `"reason":"missing_email"`) {
		t.Fatalf("logs=%s", buf.String())
	}
}

func TestDailyLimitHardStopDefersSend(t *testing.T) {
	var buf bytes.Buffer
	slog.SetDefault(slog.New(slog.NewJSONHandler(&buf, nil)))
	sender := &fakeSender{}
	h := testHandler(t, sender)
	lim := ratelimit.NewMemoryDaily(5)
	lim.Now = func() time.Time { return time.Date(2026, 9, 10, 12, 0, 0, 0, time.UTC) }
	lim.Seed(5)
	h.Limiter = lim
	h.Metrics.DailyLimit = 5

	raw := `{"name":"task_assigned","version":1,"occurredAt":"2026-09-10T12:00:00Z","payload":{"orgId":"o","projectId":"p","projectName":"P","taskId":"t","title":"T","assigneeUserId":"u","email":"a@example.com","assignedByUserId":"b","dueDate":null}}`
	if err := h.Handle([]byte(raw)); err != nil {
		t.Fatal(err)
	}
	if sender.calls != 0 {
		t.Fatalf("SMTP must not be called when at daily limit, calls=%d", sender.calls)
	}
	if h.Metrics.Deferred.Load() != 1 {
		t.Fatalf("deferred=%d", h.Metrics.Deferred.Load())
	}
	if h.Metrics.Sent.Load() != 0 {
		t.Fatalf("sent=%d", h.Metrics.Sent.Load())
	}
	if !strings.Contains(buf.String(), `"msg":"smtp_daily_limit_reached"`) {
		t.Fatalf("expected smtp_daily_limit_reached ERROR, got %s", buf.String())
	}
}

func TestDailyLimitWarnOnceThenSends(t *testing.T) {
	var buf bytes.Buffer
	slog.SetDefault(slog.New(slog.NewJSONHandler(&buf, nil)))
	sender := &fakeSender{}
	h := testHandler(t, sender)
	lim := ratelimit.NewMemoryDaily(10) // warnAt = 8
	lim.Now = func() time.Time { return time.Date(2026, 9, 10, 12, 0, 0, 0, time.UTC) }
	lim.Seed(8)
	h.Limiter = lim

	raw := `{"name":"password_reset_requested","version":1,"occurredAt":"2026-09-10T12:00:00Z","payload":{"userId":"user-1","email":"a@example.com","resetToken":"tok","expiresAt":"2026-09-10T13:00:00Z"}}`
	if err := h.Handle([]byte(raw)); err != nil {
		t.Fatal(err)
	}
	if sender.calls != 1 {
		t.Fatalf("calls=%d", sender.calls)
	}
	if h.Metrics.Sent.Load() != 1 {
		t.Fatalf("sent=%d", h.Metrics.Sent.Load())
	}
	warns := strings.Count(buf.String(), `"msg":"smtp_daily_limit_approaching"`)
	if warns != 1 {
		t.Fatalf("warns=%d want 1 in %s", warns, buf.String())
	}

	buf.Reset()
	lim.Seed(9)
	if err := h.Handle([]byte(raw)); err != nil {
		t.Fatal(err)
	}
	warns = strings.Count(buf.String(), `"msg":"smtp_daily_limit_approaching"`)
	if warns != 0 {
		t.Fatalf("second send must not re-warn, got %d in %s", warns, buf.String())
	}
}

func TestDiscussionNotifyMentionEmail(t *testing.T) {
	sender := &fakeSender{}
	h := testHandler(t, sender)
	raw := `{"name":"discussion_notify","version":1,"occurredAt":"2026-09-10T12:00:00Z","payload":{"orgId":"org-1","projectId":"proj-1","projectName":"Acme","discussionId":"d1","discussionTitle":"Kickoff","messageId":"m1","authorUserId":"a1","authorName":"Ada","recipientUserId":"u2","email":"bob@example.com","reason":"mention"}}`
	if err := h.Handle([]byte(raw)); err != nil {
		t.Fatal(err)
	}
	if sender.calls != 1 {
		t.Fatalf("calls=%d", sender.calls)
	}
	if sender.last.to != "bob@example.com" {
		t.Fatalf("to=%s", sender.last.to)
	}
	if !strings.Contains(sender.last.subject, "mentioned you") {
		t.Fatalf("subject=%s", sender.last.subject)
	}
	if !strings.Contains(sender.last.body, "mentioned you") {
		t.Fatalf("body=%s", sender.last.body)
	}
	if !strings.Contains(sender.last.body, "/projects/proj-1/discussion/d1") {
		t.Fatalf("missing discussion URL in body=%s", sender.last.body)
	}
}

func TestDiscussionNotifySubscriptionEmail(t *testing.T) {
	sender := &fakeSender{}
	h := testHandler(t, sender)
	raw := `{"name":"discussion_notify","version":1,"occurredAt":"2026-09-10T12:00:00Z","payload":{"orgId":"org-1","projectId":"proj-1","projectName":"Acme","discussionId":"d1","discussionTitle":"Kickoff","messageId":"m2","authorUserId":"a1","authorName":"Ada","recipientUserId":"u3","email":"cara@example.com","reason":"subscription"}}`
	if err := h.Handle([]byte(raw)); err != nil {
		t.Fatal(err)
	}
	if sender.calls != 1 {
		t.Fatalf("calls=%d", sender.calls)
	}
	if !strings.Contains(sender.last.subject, "posted in") {
		t.Fatalf("subject=%s", sender.last.subject)
	}
	if !strings.Contains(sender.last.body, "posted in") {
		t.Fatalf("body=%s", sender.last.body)
	}
}

func TestDiscussionNotifyMissingEmail(t *testing.T) {
	var buf bytes.Buffer
	slog.SetDefault(slog.New(slog.NewJSONHandler(&buf, nil)))
	sender := &fakeSender{}
	h := testHandler(t, sender)
	raw := `{"name":"discussion_notify","version":1,"occurredAt":"2026-09-10T12:00:00Z","payload":{"orgId":"org-1","projectId":"proj-1","projectName":"Acme","discussionId":"d1","discussionTitle":"Kickoff","messageId":"m3","authorUserId":"a1","authorName":"Ada","recipientUserId":"u4","email":"","reason":"mention"}}`
	if err := h.Handle([]byte(raw)); err != nil {
		t.Fatal(err)
	}
	if sender.calls != 0 {
		t.Fatalf("calls=%d", sender.calls)
	}
	if !strings.Contains(buf.String(), `"reason":"missing_email"`) {
		t.Fatalf("logs=%s", buf.String())
	}
}


const (
	limitResetEvent  = `{"name":"password_reset_requested","version":1,"occurredAt":"2026-09-10T12:00:00Z","payload":{"userId":"user-1","email":"a@example.com","resetToken":"tok","expiresAt":"2026-09-10T13:00:00Z"}}`
	limitInviteEvent = `{"name":"invite_created","version":1,"occurredAt":"2026-09-10T12:00:00Z","payload":{"inviteId":"i","orgId":"o","orgName":"Acme","email":"new@example.com","inviteeName":"","role":"member","inviteToken":"tok","expiresAt":"2026-09-13T12:00:00Z","invitedByUserId":"u"}}`
	limitTaskEvent   = `{"name":"task_assigned","version":1,"occurredAt":"2026-09-10T12:00:00Z","payload":{"orgId":"o","projectId":"p","projectName":"P","taskId":"t","title":"T","assigneeUserId":"u","email":"a@example.com","assignedByUserId":"b","dueDate":null}}`
	limitDueEvent    = `{"name":"due_date_reminder","version":1,"occurredAt":"2026-09-10T12:00:00Z","payload":{"orgId":"o","projectId":"p","projectName":"P","taskId":"t","title":"T","assigneeUserId":"u","email":"a@example.com","kind":"due_today","dueDate":"2026-09-10"}}`
	limitDiscEvent   = `{"name":"discussion_notify","version":1,"occurredAt":"2026-09-10T12:00:00Z","payload":{"orgId":"o","projectId":"p","projectName":"P","discussionId":"d","discussionTitle":"D","messageId":"m","authorUserId":"a","authorName":"Ann","recipientUserId":"u","email":"a@example.com","reason":"mention"}}`
)

// limitHandler returns a handler whose limiter already counts `sent` emails
// today, with a soft limit of 5 and the given account-email reserve.
func limitHandler(t *testing.T, sender Sender, sent, reserve int64) Handler {
	t.Helper()
	h := testHandler(t, sender)
	lim := ratelimit.NewMemoryDaily(5)
	lim.Now = func() time.Time { return time.Date(2026, 9, 10, 12, 0, 0, 0, time.UTC) }
	lim.Seed(sent)
	h.Limiter = lim
	h.Metrics.DailyLimit = 5
	h.AuthReserve = reserve
	return h
}

func TestAccountEmailsStillSendAtDailyLimit(t *testing.T) {
	for name, event := range map[string]string{"password reset": limitResetEvent, "invite": limitInviteEvent} {
		t.Run(name, func(t *testing.T) {
			var buf bytes.Buffer
			slog.SetDefault(slog.New(slog.NewJSONHandler(&buf, nil)))
			sender := &fakeSender{}
			h := limitHandler(t, sender, 5, 3)

			if err := h.Handle([]byte(event)); err != nil {
				t.Fatal(err)
			}
			if sender.calls != 1 {
				t.Fatalf("account email must be sent at the soft limit, calls=%d", sender.calls)
			}
			if h.Metrics.Sent.Load() != 1 || h.Metrics.LimitBypassed.Load() != 1 || h.Metrics.Deferred.Load() != 0 {
				t.Fatalf("sent=%d bypassed=%d deferred=%d", h.Metrics.Sent.Load(), h.Metrics.LimitBypassed.Load(), h.Metrics.Deferred.Load())
			}
			if !strings.Contains(buf.String(), `"msg":"smtp_daily_limit_bypassed_for_account_email"`) {
				t.Fatalf("expected a bypass WARN, got %s", buf.String())
			}
			// The bypassed send still counts toward today's total.
			if n, _ := h.Limiter.SentToday(context.Background()); n != 6 {
				t.Fatalf("sentToday=%d want 6", n)
			}
		})
	}
}

func TestAccountEmailsStopAtReserveCeiling(t *testing.T) {
	sender := &fakeSender{}
	h := limitHandler(t, sender, 5, 2) // ceiling = 7

	for i := 0; i < 2; i++ {
		if err := h.Handle([]byte(limitResetEvent)); err != nil {
			t.Fatal(err)
		}
	}
	if sender.calls != 2 {
		t.Fatalf("both reserve slots should be used, calls=%d", sender.calls)
	}
	// Reserve exhausted: the next account email is dropped like any other.
	if err := h.Handle([]byte(limitResetEvent)); err != nil {
		t.Fatal(err)
	}
	if sender.calls != 2 {
		t.Fatalf("no send beyond limit+reserve, calls=%d", sender.calls)
	}
	if h.Metrics.Deferred.Load() != 1 || h.Metrics.LimitBypassed.Load() != 2 {
		t.Fatalf("deferred=%d bypassed=%d", h.Metrics.Deferred.Load(), h.Metrics.LimitBypassed.Load())
	}
}

func TestOrdinaryNotificationsNeverUseTheReserve(t *testing.T) {
	for name, event := range map[string]string{"task assigned": limitTaskEvent, "due date": limitDueEvent, "discussion": limitDiscEvent} {
		t.Run(name, func(t *testing.T) {
			sender := &fakeSender{}
			h := limitHandler(t, sender, 5, 100)
			if err := h.Handle([]byte(event)); err != nil {
				t.Fatal(err)
			}
			if sender.calls != 0 {
				t.Fatalf("ordinary notification must stay blocked at the soft limit, calls=%d", sender.calls)
			}
			if h.Metrics.Deferred.Load() != 1 || h.Metrics.LimitBypassed.Load() != 0 {
				t.Fatalf("deferred=%d bypassed=%d", h.Metrics.Deferred.Load(), h.Metrics.LimitBypassed.Load())
			}
		})
	}
}

func TestZeroReserveKeepsTheOldHardStop(t *testing.T) {
	sender := &fakeSender{}
	h := limitHandler(t, sender, 5, 0)
	if err := h.Handle([]byte(limitResetEvent)); err != nil {
		t.Fatal(err)
	}
	if sender.calls != 0 || h.Metrics.Deferred.Load() != 1 {
		t.Fatalf("with no reserve an account email is blocked at the limit: calls=%d deferred=%d", sender.calls, h.Metrics.Deferred.Load())
	}
}

func TestBelowLimitNothingIsBypassed(t *testing.T) {
	sender := &fakeSender{}
	h := limitHandler(t, sender, 1, 3)
	if err := h.Handle([]byte(limitResetEvent)); err != nil {
		t.Fatal(err)
	}
	if sender.calls != 1 || h.Metrics.LimitBypassed.Load() != 0 {
		t.Fatalf("calls=%d bypassed=%d", sender.calls, h.Metrics.LimitBypassed.Load())
	}
}
