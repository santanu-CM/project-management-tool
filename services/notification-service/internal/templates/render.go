package templates

import (
	"bytes"
	"fmt"
	"strings"
	"text/template"
)

type PasswordResetData struct {
	ResetURL  string
	ExpiresAt string
}

type InviteCreatedData struct {
	OrgName   string
	Role      string
	InviteURL string
	ExpiresAt string
}

type TaskAssignedData struct {
	Title       string
	ProjectName string
	TaskURL     string
}

type DueDateReminderData struct {
	SubjectLine string
	BodyLine    string
	DueDate     string
	TaskURL     string
}

type DiscussionNotifyData struct {
	AuthorName      string
	DiscussionTitle string
	ProjectName     string
	DiscussionURL   string
	Reason          string
}

type Rendered struct {
	Subject string
	Body    string
}

func RenderPasswordReset(tmpl *template.Template, data PasswordResetData) (Rendered, error) {
	return renderNamed(tmpl, "password_reset.txt", data)
}

func RenderInviteCreated(tmpl *template.Template, data InviteCreatedData) (Rendered, error) {
	return renderNamed(tmpl, "invite_created.txt", data)
}

func RenderTaskAssigned(tmpl *template.Template, data TaskAssignedData) (Rendered, error) {
	return renderNamed(tmpl, "task_assigned.txt", data)
}

func RenderDueDateReminder(tmpl *template.Template, data DueDateReminderData) (Rendered, error) {
	return renderNamed(tmpl, "due_date_reminder.txt", data)
}

func RenderDiscussionNotify(tmpl *template.Template, data DiscussionNotifyData) (Rendered, error) {
	return renderNamed(tmpl, "discussion_notify.txt", data)
}

func Load(files ...string) (*template.Template, error) {
	return template.ParseFiles(files...)
}

func renderNamed(tmpl *template.Template, name string, data any) (Rendered, error) {
	var buf bytes.Buffer
	if err := tmpl.ExecuteTemplate(&buf, name, data); err != nil {
		return Rendered{}, err
	}
	raw := strings.ReplaceAll(buf.String(), "\r\n", "\n")
	subject, body, ok := strings.Cut(raw, "\n\n")
	if !ok {
		return Rendered{}, fmt.Errorf("template %s missing subject/body blank line", name)
	}
	subject = strings.TrimPrefix(subject, "Subject: ")
	subject = strings.TrimSpace(subject)
	return Rendered{Subject: subject, Body: strings.TrimSpace(body) + "\n"}, nil
}
