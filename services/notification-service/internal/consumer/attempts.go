package consumer

// attemptTracker counts failed handling attempts per stream entry id. It is
// in-memory: after a restart the count starts again, which only means a
// poison event gets up to max more tries before it is dead-lettered.
type attemptTracker struct {
	max    int
	counts map[string]int
}

func newAttemptTracker(max int) *attemptTracker {
	if max < 1 {
		max = DefaultMaxAttempts
	}
	return &attemptTracker{max: max, counts: make(map[string]int)}
}

// fail records one more failed attempt and reports whether to give up.
func (t *attemptTracker) fail(id string) (attempt int, giveUp bool) {
	t.counts[id]++
	attempt = t.counts[id]
	return attempt, attempt >= t.max
}

// forget drops the counter once an entry is acknowledged.
func (t *attemptTracker) forget(id string) {
	delete(t.counts, id)
}

func (t *attemptTracker) tracked() int {
	return len(t.counts)
}
