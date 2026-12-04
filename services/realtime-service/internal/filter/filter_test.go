package filter

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/codersmind/realtime-service/internal/policy"
)

func contractNever(t *testing.T) []string {
	t.Helper()
	path := filepath.Join("..", "..", "..", "..", "packages", "event-contract", "never-broadcast.json")
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	if err := json.Unmarshal(raw, &names); err != nil {
		t.Fatal(err)
	}
	return names
}

func TestNeverBroadcastJSONHasResetAndInvite(t *testing.T) {
	never := contractNever(t)
	want := map[string]bool{"password_reset_requested": true, "invite_created": true}
	if len(never) != 2 {
		t.Fatalf("never-broadcast.json = %v", never)
	}
	for _, n := range never {
		if !want[n] {
			t.Fatalf("unexpected never-broadcast name %q", n)
		}
	}
}

func TestAllowListDoesNotOverlapNeverBroadcast(t *testing.T) {
	if err := policy.MustNoOverlap(policy.AllowList, contractNever(t)); err != nil {
		t.Fatal(err)
	}
}

func TestPasswordResetNeverDeliveredEvenWithOrgAndAllowNameShape(t *testing.T) {
	never := contractNever(t)
	d := Decide("password_reset_requested", "org-a", never, policy.AllowList)
	if d != NeverBroadcast {
		t.Fatalf("got %s", d)
	}
	d = Decide("invite_created", "org-a", never, policy.AllowList)
	if d != NeverBroadcast {
		t.Fatalf("invite_created got %s", d)
	}
}

func TestUnknownTypeSilentlyDropped(t *testing.T) {
	d := Decide("totally_unknown", "org-a", contractNever(t), policy.AllowList)
	if d != NotAllowlisted {
		t.Fatalf("got %s", d)
	}
}

func TestAllowListedNeedsOrg(t *testing.T) {
	if Decide("due_date_reminder", "", contractNever(t), policy.AllowList) != MissingOrg {
		t.Fatal("missing org must drop")
	}
	if Decide("due_date_reminder", "org-a", contractNever(t), policy.AllowList) != Broadcast {
		t.Fatal("due_date_reminder should broadcast")
	}
}

func TestProofEventsBroadcast(t *testing.T) {
	never := contractNever(t)
	for _, name := range []string{"proof_annotation_changed", "proof_file_uploaded"} {
		if d := Decide(name, "org-a", never, policy.AllowList); d != Broadcast {
			t.Fatalf("%s got %s", name, d)
		}
		if d := Decide(name, "", never, policy.AllowList); d != MissingOrg {
			t.Fatalf("%s without org got %s", name, d)
		}
	}
}

func TestStartupGuardCatchesOverlap(t *testing.T) {
	err := policy.MustNoOverlap([]string{"invite_created", "task_assigned"}, []string{"invite_created"})
	if err == nil {
		t.Fatal("expected overlap error")
	}
}
