package duedate

import (
	"context"
	"fmt"
	"time"
)

type Candidate struct {
	TaskID         string
	OrgID          string
	ProjectID      string
	Title          string
	ProjectName    string
	AssigneeUserID string
	Email          string
	Timezone       string
	DueDate        time.Time
}

type SendKey struct {
	TaskID         string
	OrgID          string
	DueDate        time.Time
	Kind           Kind
	AssigneeUserID string
}

type Ledger interface {
	TryRecord(ctx context.Context, key SendKey) (inserted bool, err error)
}

type Event struct {
	TaskID         string
	OrgID          string
	ProjectID      string
	Title          string
	ProjectName    string
	AssigneeUserID string
	Email          string
	DueDate        string
	Kind           Kind
	Timezone       string
	OccurredAt     time.Time
}

type Publisher interface {
	Publish(ctx context.Context, ev Event) error
}

type ProcessResult struct {
	Published int
	Skipped   int
}

// Process classifies candidates and publishes only when the ledger insert wins.
func Process(ctx context.Context, nowUTC time.Time, candidates []Candidate, ledger Ledger, pub Publisher) (ProcessResult, error) {
	var out ProcessResult
	for _, c := range candidates {
		if c.AssigneeUserID == "" {
			continue
		}
		kind, ok := Classify(c.DueDate, TodayInZone(nowUTC, c.Timezone))
		if !ok {
			continue
		}
		inserted, err := ledger.TryRecord(ctx, SendKey{
			TaskID:         c.TaskID,
			OrgID:          c.OrgID,
			DueDate:        CivilDate(c.DueDate),
			Kind:           kind,
			AssigneeUserID: c.AssigneeUserID,
		})
		if err != nil {
			return out, fmt.Errorf("ledger: %w", err)
		}
		if !inserted {
			out.Skipped++
			continue
		}
		tz := c.Timezone
		if tz == "" {
			tz = "UTC"
		}
		if err := pub.Publish(ctx, Event{
			TaskID:         c.TaskID,
			OrgID:          c.OrgID,
			ProjectID:      c.ProjectID,
			Title:          c.Title,
			ProjectName:    c.ProjectName,
			AssigneeUserID: c.AssigneeUserID,
			Email:          c.Email,
			DueDate:        CivilDate(c.DueDate).Format("2006-01-02"),
			Kind:           kind,
			Timezone:       tz,
			OccurredAt:     nowUTC.UTC(),
		}); err != nil {
			return out, fmt.Errorf("publish: %w", err)
		}
		out.Published++
	}
	return out, nil
}
