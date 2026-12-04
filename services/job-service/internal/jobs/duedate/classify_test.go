package duedate

import (
	"testing"
	"time"
)

func TestTodayInZoneAndClassify(t *testing.T) {
	due := time.Date(2026, 9, 15, 0, 0, 0, 0, time.UTC)

	cases := []struct {
		name    string
		nowUTC  time.Time
		iana    string
		want    Kind
		wantOK  bool
	}{
		{
			name:   "NY 03:00Z still Sept 14 - due tomorrow",
			nowUTC: time.Date(2026, 9, 15, 3, 0, 0, 0, time.UTC),
			iana:   "America/New_York",
			want:   KindDueTomorrow,
			wantOK: true,
		},
		{
			name:   "Kolkata 03:00Z already Sept 15 - due today",
			nowUTC: time.Date(2026, 9, 15, 3, 0, 0, 0, time.UTC),
			iana:   "Asia/Kolkata",
			want:   KindDueToday,
			wantOK: true,
		},
		{
			name:   "NY 04:00Z midnight EDT - due today",
			nowUTC: time.Date(2026, 9, 15, 4, 0, 0, 0, time.UTC),
			iana:   "America/New_York",
			want:   KindDueToday,
			wantOK: true,
		},
		{
			name:   "NY 22:00Z Sept 14 - due tomorrow",
			nowUTC: time.Date(2026, 9, 14, 22, 0, 0, 0, time.UTC),
			iana:   "America/New_York",
			want:   KindDueTomorrow,
			wantOK: true,
		},
		{
			name:   "NY 04:00Z Sept 16 - overdue",
			nowUTC: time.Date(2026, 9, 16, 4, 0, 0, 0, time.UTC),
			iana:   "America/New_York",
			want:   KindOverdue,
			wantOK: true,
		},
		{
			name:   "UTC two days out - no reminder",
			nowUTC: time.Date(2026, 9, 13, 12, 0, 0, 0, time.UTC),
			iana:   "UTC",
			want:   "",
			wantOK: false,
		},
		{
			name:   "invalid zone falls back to UTC - due today at 03:00Z",
			nowUTC: time.Date(2026, 9, 15, 3, 0, 0, 0, time.UTC),
			iana:   "Not/AZone",
			want:   KindDueToday,
			wantOK: true,
		},
		{
			name:   "empty zone falls back to UTC",
			nowUTC: time.Date(2026, 9, 15, 3, 0, 0, 0, time.UTC),
			iana:   "",
			want:   KindDueToday,
			wantOK: true,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			today := TodayInZone(tc.nowUTC, tc.iana)
			got, ok := Classify(due, today)
			if ok != tc.wantOK || got != tc.want {
				t.Fatalf("today=%s classify=%q ok=%v; want %q ok=%v", today.Format("2006-01-02"), got, ok, tc.want, tc.wantOK)
			}
		})
	}
}
