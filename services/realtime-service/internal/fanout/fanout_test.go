package fanout

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"github.com/codersmind/realtime-service/internal/filter"
	"github.com/codersmind/realtime-service/internal/metrics"
	"github.com/codersmind/realtime-service/internal/policy"
)

func never(t *testing.T) []string {
	t.Helper()
	path := filepath.Join("..", "..", "..", "..", "packages", "event-contract", "never-broadcast.json")
	names, err := policy.LoadNeverBroadcast(path)
	if err != nil {
		t.Fatal(err)
	}
	return names
}

func TestClassifyNeverBroadcastEvenIfMalformedPayload(t *testing.T) {
	n := never(t)
	a := policy.AllowList
	cases := []string{
		`{"name":"password_reset_requested","payload":{"orgId":"org-a","resetToken":"SECRET"}}`,
		`{"name":"password_reset_requested","payload":"not-an-object"}`,
		`{"name":"password_reset_requested"}`,
		`{"name":"invite_created","payload":{"orgId":"org-a","inviteToken":"SECRET"}}`,
		`{"name":"invite_created","payload":null}`,
	}
	for _, raw := range cases {
		d, name, _ := Classify([]byte(raw), n, a)
		if d != filter.NeverBroadcast {
			t.Fatalf("%s => %s (name=%s)", raw, d, name)
		}
	}
}

func TestClassifyMalformedEnvelopeDropped(t *testing.T) {
	d, _, _ := Classify([]byte(`not-json`), never(t), policy.AllowList)
	if d != filter.Malformed {
		t.Fatalf("got %s", d)
	}
	d, _, _ = Classify([]byte(`{"payload":{"orgId":"org-a"}}`), never(t), policy.AllowList)
	if d != filter.Malformed {
		t.Fatalf("missing name got %s", d)
	}
}

func TestClassifyUnknownDropped(t *testing.T) {
	d, _, _ := Classify([]byte(`{"name":"totally_unknown","payload":{"orgId":"org-a"}}`), never(t), policy.AllowList)
	if d != filter.NotAllowlisted {
		t.Fatalf("got %s", d)
	}
}

func TestClassifyAllowListed(t *testing.T) {
	d, _, org := Classify([]byte(`{"name":"due_date_reminder","payload":{"orgId":"org-a"}}`), never(t), policy.AllowList)
	if d != filter.Broadcast || org != "org-a" {
		t.Fatalf("got %s org=%s", d, org)
	}
}

func TestHandleNeverBroadcastDoesNotPublish(t *testing.T) {
	p := Processor{Never: never(t), Allow: policy.AllowList, Metrics: &metrics.Counters{}}
	// Redis is nil; Publish would panic. Never-broadcast / malformed must return first.
	p.HandleStreamPayload(context.Background(), []byte(`{"name":"invite_created","payload":{"orgId":"org-a","inviteToken":"SECRET"}}`))
	p.HandleStreamPayload(context.Background(), []byte(`{"name":"password_reset_requested","payload":"broken"}`))
	p.HandleStreamPayload(context.Background(), []byte(`not-json`))
	p.HandleStreamPayload(context.Background(), []byte(`{"name":"totally_unknown","payload":{"orgId":"org-a"}}`))
	if p.Metrics.DroppedNever.Load() != 2 || p.Metrics.DroppedAllow.Load() != 1 {
		t.Fatalf("never=%d allow=%d", p.Metrics.DroppedNever.Load(), p.Metrics.DroppedAllow.Load())
	}
}

func TestNeverBroadcastFileExists(t *testing.T) {
	path := filepath.Join("..", "..", "..", "..", "packages", "event-contract", "never-broadcast.json")
	if _, err := os.Stat(path); err != nil {
		t.Fatal(err)
	}
}
