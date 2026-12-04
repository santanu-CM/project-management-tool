package consumer

import "testing"

func TestAttemptTrackerGivesUpAtMax(t *testing.T) {
	tracker := newAttemptTracker(3)
	for want := 1; want <= 2; want++ {
		attempt, giveUp := tracker.fail("1-0")
		if attempt != want || giveUp {
			t.Fatalf("attempt %d: got attempt=%d giveUp=%v", want, attempt, giveUp)
		}
	}
	attempt, giveUp := tracker.fail("1-0")
	if attempt != 3 || !giveUp {
		t.Fatalf("third failure should give up, got attempt=%d giveUp=%v", attempt, giveUp)
	}
}

func TestAttemptTrackerCountsPerEntryAndForgets(t *testing.T) {
	tracker := newAttemptTracker(5)
	tracker.fail("1-0")
	tracker.fail("1-0")
	if attempt, _ := tracker.fail("2-0"); attempt != 1 {
		t.Fatalf("a different entry must start at 1, got %d", attempt)
	}
	if tracker.tracked() != 2 {
		t.Fatalf("tracked = %d, want 2", tracker.tracked())
	}
	tracker.forget("1-0")
	if tracker.tracked() != 1 {
		t.Fatalf("tracked after forget = %d, want 1", tracker.tracked())
	}
	if attempt, _ := tracker.fail("1-0"); attempt != 1 {
		t.Fatalf("a forgotten entry must restart at 1, got %d", attempt)
	}
}

func TestAttemptTrackerDefaultsWhenMaxInvalid(t *testing.T) {
	tracker := newAttemptTracker(0)
	var giveUp bool
	for i := 0; i < DefaultMaxAttempts; i++ {
		_, giveUp = tracker.fail("1-0")
	}
	if !giveUp {
		t.Fatalf("should give up after DefaultMaxAttempts (%d) failures", DefaultMaxAttempts)
	}
}
