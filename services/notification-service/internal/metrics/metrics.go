package metrics

import (
	"fmt"
	"net/http"
	"sync/atomic"
)

type Counters struct {
	Processed atomic.Int64
	Sent      atomic.Int64
	Failed    atomic.Int64
	Skipped   atomic.Int64
	Deferred  atomic.Int64
	// LimitBypassed counts account emails sent above the daily soft limit.
	LimitBypassed atomic.Int64

	DailyLimit int64
	// SentToday is optional; when set, /metrics includes the UTC-day gauge.
	SentToday func() int64
}

func (c *Counters) Handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/plain; version=0.0.4")
		fmt.Fprintf(w, "# HELP notification_events_processed_total Events read from pm.events.\n")
		fmt.Fprintf(w, "# TYPE notification_events_processed_total counter\n")
		fmt.Fprintf(w, "notification_events_processed_total %d\n", c.Processed.Load())
		fmt.Fprintf(w, "# HELP notification_emails_sent_total Emails accepted by SMTP.\n")
		fmt.Fprintf(w, "# TYPE notification_emails_sent_total counter\n")
		fmt.Fprintf(w, "notification_emails_sent_total %d\n", c.Sent.Load())
		fmt.Fprintf(w, "# HELP notification_emails_failed_total Emails that exhausted SMTP retries.\n")
		fmt.Fprintf(w, "# TYPE notification_emails_failed_total counter\n")
		fmt.Fprintf(w, "notification_emails_failed_total %d\n", c.Failed.Load())
		fmt.Fprintf(w, "# HELP notification_events_skipped_total Unknown event types skipped.\n")
		fmt.Fprintf(w, "# TYPE notification_events_skipped_total counter\n")
		fmt.Fprintf(w, "notification_events_skipped_total %d\n", c.Skipped.Load())
		fmt.Fprintf(w, "# HELP notification_emails_deferred_limit_total Emails skipped because the UTC daily SMTP soft limit was reached.\n")
		fmt.Fprintf(w, "# TYPE notification_emails_deferred_limit_total counter\n")
		fmt.Fprintf(w, "notification_emails_deferred_limit_total %d\n", c.Deferred.Load())
		fmt.Fprintf(w, "# HELP notification_emails_limit_bypassed_total Account emails (password reset, invite) sent above the daily soft limit.\n")
		fmt.Fprintf(w, "# TYPE notification_emails_limit_bypassed_total counter\n")
		fmt.Fprintf(w, "notification_emails_limit_bypassed_total %d\n", c.LimitBypassed.Load())
		fmt.Fprintf(w, "# HELP notification_smtp_daily_limit Soft daily outbound email limit (UTC).\n")
		fmt.Fprintf(w, "# TYPE notification_smtp_daily_limit gauge\n")
		fmt.Fprintf(w, "notification_smtp_daily_limit %d\n", c.DailyLimit)
		if c.SentToday != nil {
			fmt.Fprintf(w, "# HELP notification_emails_sent_today Emails accepted by SMTP today (UTC).\n")
			fmt.Fprintf(w, "# TYPE notification_emails_sent_today gauge\n")
			fmt.Fprintf(w, "notification_emails_sent_today %d\n", c.SentToday())
		}
	})
}
