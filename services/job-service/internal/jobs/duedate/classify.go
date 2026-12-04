package duedate

import (
	"time"

	_ "time/tzdata"
)

type Kind string

const (
	KindDueTomorrow Kind = "due_tomorrow"
	KindDueToday    Kind = "due_today"
	KindOverdue     Kind = "overdue"
)

// CivilDate keeps only Y-M-D in UTC so DATE values compare as calendar days.
func CivilDate(t time.Time) time.Time {
	return time.Date(t.Year(), t.Month(), t.Day(), 0, 0, 0, 0, time.UTC)
}

// TodayInZone is the assignee's calendar date at nowUTC.
// Empty or invalid IANA names fall back to UTC.
func TodayInZone(nowUTC time.Time, iana string) time.Time {
	if iana == "" {
		iana = "UTC"
	}
	loc, err := time.LoadLocation(iana)
	if err != nil {
		loc = time.UTC
	}
	local := nowUTC.UTC().In(loc)
	return time.Date(local.Year(), local.Month(), local.Day(), 0, 0, 0, 0, time.UTC)
}

// Classify compares a stored DATE (year-month-day only) to assignee-today.
func Classify(dueDate, todayCivil time.Time) (Kind, bool) {
	due := CivilDate(dueDate)
	today := CivilDate(todayCivil)
	days := int(due.Sub(today).Hours() / 24)
	switch {
	case days == 1:
		return KindDueTomorrow, true
	case days == 0:
		return KindDueToday, true
	case days < 0:
		return KindOverdue, true
	default:
		return "", false
	}
}
