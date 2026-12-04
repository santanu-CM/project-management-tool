package metrics

import (
	"fmt"
	"net/http"
	"sync/atomic"
)

type Counters struct {
	Connections     atomic.Int64
	Broadcast       atomic.Int64
	DroppedAllow    atomic.Int64
	DroppedOrg      atomic.Int64
	DroppedNever    atomic.Int64
	// ScopeDropped is optional: project events dropped because access could
	// not be established (fail closed).
	ScopeDropped func() int64
}

func (c *Counters) Handler(connections func() int) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/plain; version=0.0.4")
		fmt.Fprintf(w, "# HELP realtime_sse_connections Current SSE connections.\n")
		fmt.Fprintf(w, "# TYPE realtime_sse_connections gauge\n")
		fmt.Fprintf(w, "realtime_sse_connections %d\n", connections())
		fmt.Fprintf(w, "# HELP realtime_events_broadcast_total Events written to org SSE clients.\n")
		fmt.Fprintf(w, "# TYPE realtime_events_broadcast_total counter\n")
		fmt.Fprintf(w, "realtime_events_broadcast_total %d\n", c.Broadcast.Load())
		fmt.Fprintf(w, "# HELP realtime_events_dropped_allowlist_total Events dropped as not allow-listed.\n")
		fmt.Fprintf(w, "# TYPE realtime_events_dropped_allowlist_total counter\n")
		fmt.Fprintf(w, "realtime_events_dropped_allowlist_total %d\n", c.DroppedAllow.Load())
		fmt.Fprintf(w, "# HELP realtime_events_dropped_org_filter_total Allow-listed events dropped for missing orgId.\n")
		fmt.Fprintf(w, "# TYPE realtime_events_dropped_org_filter_total counter\n")
		fmt.Fprintf(w, "realtime_events_dropped_org_filter_total %d\n", c.DroppedOrg.Load())
		fmt.Fprintf(w, "# HELP realtime_events_dropped_never_broadcast_total Events dropped by NEVER_BROADCAST_TO_REALTIME.\n")
		fmt.Fprintf(w, "# TYPE realtime_events_dropped_never_broadcast_total counter\n")
		fmt.Fprintf(w, "realtime_events_dropped_never_broadcast_total %d\n", c.DroppedNever.Load())
		if c.ScopeDropped != nil {
			fmt.Fprintf(w, "# HELP realtime_events_dropped_project_scope_total Project events dropped because access could not be established.\n")
			fmt.Fprintf(w, "# TYPE realtime_events_dropped_project_scope_total counter\n")
			fmt.Fprintf(w, "realtime_events_dropped_project_scope_total %d\n", c.ScopeDropped())
		}
	})
}
