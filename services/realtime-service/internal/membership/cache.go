// Package membership answers "who may see this project's events" for the hub,
// caching the Postgres answer briefly so one lookup serves a burst of events.
package membership

import (
	"context"
	"sync"
	"time"
)

// Lookup returns the ids of users allowed to see projectID within orgID.
type Lookup func(ctx context.Context, orgID, projectID string) ([]string, error)

const (
	// DefaultTTL is how long an answer is reused. It is also the longest a
	// removed member can keep receiving a project's events.
	DefaultTTL = 30 * time.Second
	// maxEntries bounds memory; expired entries are purged when it is reached.
	maxEntries = 10000
)

type entry struct {
	users   map[string]struct{}
	expires time.Time
}

// Cache implements hub.ProjectAccess on top of a Lookup.
type Cache struct {
	lookup Lookup
	ttl    time.Duration
	now    func() time.Time

	mu      sync.Mutex
	entries map[string]entry
}

func NewCache(lookup Lookup, ttl time.Duration) *Cache {
	if ttl <= 0 {
		ttl = DefaultTTL
	}
	return &Cache{lookup: lookup, ttl: ttl, now: time.Now, entries: map[string]entry{}}
}

func cacheKey(orgID, projectID string) string {
	return orgID + "/" + projectID
}

// AllowedUsers returns the cached set when fresh, otherwise asks Lookup.
// Errors are returned to the caller and never cached, so the hub drops the
// event instead of delivering on stale or missing information.
func (c *Cache) AllowedUsers(ctx context.Context, orgID, projectID string) (map[string]struct{}, error) {
	key := cacheKey(orgID, projectID)
	now := c.now()

	c.mu.Lock()
	if cached, ok := c.entries[key]; ok && now.Before(cached.expires) {
		c.mu.Unlock()
		return cached.users, nil
	}
	c.mu.Unlock()

	ids, err := c.lookup(ctx, orgID, projectID)
	if err != nil {
		return nil, err
	}
	users := make(map[string]struct{}, len(ids))
	for _, id := range ids {
		users[id] = struct{}{}
	}

	c.mu.Lock()
	if len(c.entries) >= maxEntries {
		for k, v := range c.entries {
			if !now.Before(v.expires) {
				delete(c.entries, k)
			}
		}
		if len(c.entries) >= maxEntries {
			c.entries = map[string]entry{}
		}
	}
	c.entries[key] = entry{users: users, expires: now.Add(c.ttl)}
	c.mu.Unlock()
	return users, nil
}
