package cleanup

import (
	"context"
	"log/slog"

	"github.com/codersmind/job-service/internal/metrics"
)

func Run(_ context.Context, counters *metrics.Counters) {
	counters.CleanupSkipped.Add(1)
	slog.Info("file_cleanup_skipped", "reason", "retention_not_confirmed")
}
