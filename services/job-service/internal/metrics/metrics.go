package metrics

import (
	"fmt"
	"net/http"
	"sync/atomic"
)

type Counters struct {
	Runs           atomic.Int64
	RunsFailed     atomic.Int64
	Published      atomic.Int64
	SkippedLedger  atomic.Int64
	CleanupSkipped atomic.Int64
}

func (c *Counters) Handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/plain; version=0.0.4")
		fmt.Fprintf(w, "# HELP job_runs_total Job executions that started.\n")
		fmt.Fprintf(w, "# TYPE job_runs_total counter\n")
		fmt.Fprintf(w, "job_runs_total %d\n", c.Runs.Load())
		fmt.Fprintf(w, "# HELP job_runs_failed_total Job executions that finished failed.\n")
		fmt.Fprintf(w, "# TYPE job_runs_failed_total counter\n")
		fmt.Fprintf(w, "job_runs_failed_total %d\n", c.RunsFailed.Load())
		fmt.Fprintf(w, "# HELP job_reminders_published_total due_date_reminder events written to pm.events.\n")
		fmt.Fprintf(w, "# TYPE job_reminders_published_total counter\n")
		fmt.Fprintf(w, "job_reminders_published_total %d\n", c.Published.Load())
		fmt.Fprintf(w, "# HELP job_reminders_skipped_total Candidates skipped because the ledger already had a send.\n")
		fmt.Fprintf(w, "# TYPE job_reminders_skipped_total counter\n")
		fmt.Fprintf(w, "job_reminders_skipped_total %d\n", c.SkippedLedger.Load())
		fmt.Fprintf(w, "# HELP job_file_cleanup_skipped_total file_cleanup ticks that no-op'd.\n")
		fmt.Fprintf(w, "# TYPE job_file_cleanup_skipped_total counter\n")
		fmt.Fprintf(w, "job_file_cleanup_skipped_total %d\n", c.CleanupSkipped.Load())
	})
}
