package membership

import (
	"context"
	"errors"
	"testing"
	"time"
)

type fakeLookup struct {
	calls  int
	result map[string][]string
	err    error
}

func (f *fakeLookup) lookup(_ context.Context, orgID, projectID string) ([]string, error) {
	f.calls++
	if f.err != nil {
		return nil, f.err
	}
	return f.result[orgID+"/"+projectID], nil
}

func newTestCache(f *fakeLookup, ttl time.Duration) (*Cache, *time.Time) {
	now := time.Date(2026, 11, 14, 10, 0, 0, 0, time.UTC)
	c := NewCache(f.lookup, ttl)
	c.now = func() time.Time { return now }
	return c, &now
}

func TestCacheReusesAnswerWithinTTL(t *testing.T) {
	f := &fakeLookup{result: map[string][]string{"org/p1": {"u1", "u2"}}}
	c, _ := newTestCache(f, 30*time.Second)

	for i := 0; i < 3; i++ {
		users, err := c.AllowedUsers(context.Background(), "org", "p1")
		if err != nil {
			t.Fatal(err)
		}
		if _, ok := users["u1"]; !ok || len(users) != 2 {
			t.Fatalf("users = %v", users)
		}
	}
	if f.calls != 1 {
		t.Fatalf("lookup calls = %d, want 1", f.calls)
	}
}

func TestCacheRefreshesAfterTTLSoRemovedMembersStopReceiving(t *testing.T) {
	f := &fakeLookup{result: map[string][]string{"org/p1": {"u1", "u2"}}}
	c, now := newTestCache(f, 30*time.Second)

	if _, err := c.AllowedUsers(context.Background(), "org", "p1"); err != nil {
		t.Fatal(err)
	}
	f.result["org/p1"] = []string{"u1"} // u2 removed from the project
	*now = now.Add(31 * time.Second)

	users, err := c.AllowedUsers(context.Background(), "org", "p1")
	if err != nil {
		t.Fatal(err)
	}
	if _, stillThere := users["u2"]; stillThere {
		t.Fatal("u2 was removed and the TTL has passed; must no longer be allowed")
	}
	if f.calls != 2 {
		t.Fatalf("lookup calls = %d, want 2", f.calls)
	}
}

func TestCacheKeysByOrgAndProject(t *testing.T) {
	f := &fakeLookup{result: map[string][]string{"org-a/p1": {"u1"}, "org-b/p1": {"u9"}}}
	c, _ := newTestCache(f, time.Minute)

	a, _ := c.AllowedUsers(context.Background(), "org-a", "p1")
	b, _ := c.AllowedUsers(context.Background(), "org-b", "p1")
	if _, ok := a["u9"]; ok {
		t.Fatal("org-a answer must not contain org-b users")
	}
	if _, ok := b["u9"]; !ok {
		t.Fatal("org-b answer missing its user")
	}
}

func TestCacheDoesNotCacheErrors(t *testing.T) {
	f := &fakeLookup{err: errors.New("db down")}
	c, _ := newTestCache(f, time.Minute)

	if _, err := c.AllowedUsers(context.Background(), "org", "p1"); err == nil {
		t.Fatal("expected the lookup error")
	}
	f.err = nil
	f.result = map[string][]string{"org/p1": {"u1"}}
	users, err := c.AllowedUsers(context.Background(), "org", "p1")
	if err != nil || len(users) != 1 {
		t.Fatalf("after recovery: users=%v err=%v", users, err)
	}
}

func TestCacheCachesEmptyAnswerForUnknownProject(t *testing.T) {
	f := &fakeLookup{result: map[string][]string{}}
	c, _ := newTestCache(f, time.Minute)
	for i := 0; i < 2; i++ {
		users, err := c.AllowedUsers(context.Background(), "org", "missing")
		if err != nil || len(users) != 0 {
			t.Fatalf("users=%v err=%v", users, err)
		}
	}
	if f.calls != 1 {
		t.Fatalf("lookup calls = %d, want 1", f.calls)
	}
}
