package hub

import (
	"context"
	"errors"
	"testing"
)

// fakeAccess is an in-memory ProjectAccess: project id -> allowed user ids.
type fakeAccess struct {
	allowed map[string][]string
	err     error
	calls   int
}

func (f *fakeAccess) AllowedUsers(_ context.Context, _ string, projectID string) (map[string]struct{}, error) {
	f.calls++
	if f.err != nil {
		return nil, f.err
	}
	users := map[string]struct{}{}
	for _, id := range f.allowed[projectID] {
		users[id] = struct{}{}
	}
	return users, nil
}

// allow builds a hub option where the given users may see projectID.
func allow(projectID string, users ...string) Option {
	return WithProjectAccess(&fakeAccess{allowed: map[string][]string{projectID: users}})
}

func received(ch <-chan []byte) bool {
	select {
	case <-ch:
		return true
	default:
		return false
	}
}

func TestOrgAEventDoesNotReachOrgB(t *testing.T) {
	h := New(allow("p", "user-1", "user-2"))
	a, unsubA := h.Subscribe("org-a", "user-1")
	defer unsubA()
	b, unsubB := h.Subscribe("org-b", "user-2")
	defer unsubB()

	if n := h.Broadcast("org-a", []byte(`{"name":"task_updated","payload":{"orgId":"org-a","projectId":"p"}}`)); n != 1 {
		t.Fatalf("sent=%d", n)
	}
	select {
	case got := <-a:
		if len(got) == 0 {
			t.Fatal("empty")
		}
	default:
		t.Fatal("org A should receive")
	}
	select {
	case <-b:
		t.Fatal("org B must not receive org A event")
	default:
	}
}

func TestPersonalEventOnlyReachesAssignee(t *testing.T) {
	h := New()
	assignee, unsub1 := h.Subscribe("org-a", "user-assignee")
	defer unsub1()
	other, unsub2 := h.Subscribe("org-a", "user-other")
	defer unsub2()

	payload := []byte(`{"name":"task_assigned","payload":{"orgId":"org-a","assigneeUserId":"user-assignee","email":"secret@example.com"}}`)
	if n := h.Broadcast("org-a", payload); n != 1 {
		t.Fatalf("sent=%d want 1", n)
	}
	select {
	case <-assignee:
	default:
		t.Fatal("assignee should receive")
	}
	select {
	case <-other:
		t.Fatal("non-assignee must not receive personal event")
	default:
	}
}

func TestDueDateReminderOnlyReachesAssignee(t *testing.T) {
	h := New()
	a, unsubA := h.Subscribe("org-a", "u1")
	defer unsubA()
	b, unsubB := h.Subscribe("org-a", "u2")
	defer unsubB()

	payload := []byte(`{"name":"due_date_reminder","payload":{"orgId":"org-a","assigneeUserId":"u2","email":"b@example.com"}}`)
	if n := h.Broadcast("org-a", payload); n != 1 {
		t.Fatalf("sent=%d", n)
	}
	select {
	case <-a:
		t.Fatal("u1 must not receive u2 reminder")
	default:
	}
	select {
	case <-b:
	default:
		t.Fatal("u2 should receive")
	}
}

func TestOrgWideStillReachesAllInOrg(t *testing.T) {
	h := New(allow("p", "u1", "u2"))
	a, unsubA := h.Subscribe("org-a", "u1")
	defer unsubA()
	b, unsubB := h.Subscribe("org-a", "u2")
	defer unsubB()

	if n := h.Broadcast("org-a", []byte(`{"name":"comment_added","payload":{"orgId":"org-a","projectId":"p"}}`)); n != 2 {
		t.Fatalf("sent=%d want 2", n)
	}
	<-a
	<-b
}

// Same userId with two SSE tickets (Org A + Org B). Personal events for Org A
// must not leak to the Org B connection - multi-org membership is a real case.
func TestSameUserMultiOrgSSEScoping(t *testing.T) {
	h := New()
	const userID = "user-multi-org"

	connA, unsubA := h.Subscribe("org-a", userID)
	defer unsubA()
	connB, unsubB := h.Subscribe("org-b", userID)
	defer unsubB()

	payload := []byte(`{"name":"task_assigned","payload":{"orgId":"org-a","assigneeUserId":"user-multi-org","email":"same@example.com"}}`)
	if n := h.Broadcast("org-a", payload); n != 1 {
		t.Fatalf("sent=%d want 1 (only Org A connection)", n)
	}

	select {
	case got := <-connA:
		if len(got) == 0 {
			t.Fatal("Org A connection received empty payload")
		}
	default:
		t.Fatal("Org A connection (same user) must receive task_assigned for Org A")
	}

	select {
	case <-connB:
		t.Fatal("Org B connection (same userId, different org) must not receive Org A task_assigned")
	default:
	}
}

func TestDiscussionNotifyOnlyReachesRecipient(t *testing.T) {
	h := New()
	recipient, unsub1 := h.Subscribe("org-a", "user-recipient")
	defer unsub1()
	other, unsub2 := h.Subscribe("org-a", "user-other")
	defer unsub2()

	payload := []byte(`{"name":"discussion_notify","payload":{"orgId":"org-a","recipientUserId":"user-recipient","email":"r@example.com","reason":"mention"}}`)
	if n := h.Broadcast("org-a", payload); n != 1 {
		t.Fatalf("sent=%d want 1", n)
	}
	select {
	case <-recipient:
	default:
		t.Fatal("recipient should receive discussion_notify")
	}
	select {
	case <-other:
		t.Fatal("non-recipient must not receive discussion_notify")
	default:
	}
}

func TestPrivateDiscussionMessageAddedIsPersonal(t *testing.T) {
	h := New()
	participant, unsub1 := h.Subscribe("org-a", "user-participant")
	defer unsub1()
	admin, unsub2 := h.Subscribe("org-a", "user-admin")
	defer unsub2()
	outsider, unsub3 := h.Subscribe("org-a", "user-outsider")
	defer unsub3()

	payload := []byte(`{"name":"discussion_message_added","payload":{"orgId":"org-a","projectId":"p","discussionId":"d","messageId":"m","authorUserId":"user-participant","recipientUserId":"user-admin"}}`)
	if n := h.Broadcast("org-a", payload); n != 1 {
		t.Fatalf("sent=%d want 1", n)
	}
	select {
	case <-admin:
	default:
		t.Fatal("admin recipient should receive private discussion_message_added")
	}
	select {
	case <-participant:
		t.Fatal("a different user must not receive this personal page-sync event")
	default:
	}
	select {
	case <-outsider:
		t.Fatal("outsider must not receive private discussion_message_added")
	default:
	}
}

func TestPrivatePageSyncIsNotDuplicatedOnOneConnection(t *testing.T) {
	h := New()
	admin, unsub := h.Subscribe("org-a", "user-admin")
	defer unsub()

	payload := []byte(`{"name":"discussion_message_added","payload":{"orgId":"org-a","recipientUserId":"user-admin"}}`)
	if n := h.Broadcast("org-a", payload); n != 1 {
		t.Fatalf("sent=%d want 1", n)
	}
	if n := h.Broadcast("org-a", payload); n != 1 {
		t.Fatalf("second send=%d want 1 (one frame per broadcast, not a doubled delivery)", n)
	}
	got := 0
	for {
		select {
		case <-admin:
			got++
		default:
			if got != 2 {
				t.Fatalf("frames=%d want 2 (one per broadcast)", got)
			}
			return
		}
	}
}

func TestRecipientUserIdDoesNotChangeOtherEventRouting(t *testing.T) {
	h := New(allow("p", "user-assignee", "user-other"))
	assignee, unsub1 := h.Subscribe("org-a", "user-assignee")
	defer unsub1()
	other, unsub2 := h.Subscribe("org-a", "user-other")
	defer unsub2()

	// A stray recipientUserId must not turn an org-wide event into a personal one.
	orgWide := []byte(`{"name":"comment_added","payload":{"orgId":"org-a","projectId":"p","recipientUserId":"user-assignee"}}`)
	if n := h.Broadcast("org-a", orgWide); n != 2 {
		t.Fatalf("comment_added sent=%d want 2", n)
	}
	<-assignee
	<-other

	// task_assigned still routes by assigneeUserId when recipientUserId names someone else.
	assigned := []byte(`{"name":"task_assigned","payload":{"orgId":"org-a","assigneeUserId":"user-assignee","recipientUserId":"user-other"}}`)
	if n := h.Broadcast("org-a", assigned); n != 1 {
		t.Fatalf("task_assigned sent=%d want 1", n)
	}
	select {
	case <-assignee:
	default:
		t.Fatal("assignee should receive task_assigned")
	}
	select {
	case <-other:
		t.Fatal("recipientUserId must not redirect task_assigned")
	default:
	}
}

func TestProofEventsAreOrgWideAndOrgScoped(t *testing.T) {
	h := New(allow("p", "u1", "u2"))
	a, unsubA := h.Subscribe("org-a", "u1")
	defer unsubA()
	b, unsubB := h.Subscribe("org-a", "u2")
	defer unsubB()
	other, unsubOther := h.Subscribe("org-b", "u1")
	defer unsubOther()

	for _, payload := range [][]byte{
		[]byte(`{"name":"proof_annotation_changed","payload":{"orgId":"org-a","projectId":"p","taskId":"t","attachmentId":"f","annotationId":"n","change":"created","actorUserId":"u1","recipientUserId":"u1"}}`),
		[]byte(`{"name":"proof_file_uploaded","payload":{"orgId":"org-a","projectId":"p","taskId":"t","attachmentId":"f","proofRootId":"f","version":1,"contentType":"image/png","uploadedByUserId":"u1"}}`),
	} {
		if n := h.Broadcast("org-a", payload); n != 2 {
			t.Fatalf("sent=%d want 2 (org-wide, stray recipientUserId ignored)", n)
		}
		<-a
		<-b
		select {
		case <-other:
			t.Fatal("org B must not receive org A proof events")
		default:
		}
	}
}

func TestPublicDiscussionMessageAddedStaysOrgWide(t *testing.T) {
	h := New(allow("p", "user-a", "user-b"))
	a, unsub1 := h.Subscribe("org-a", "user-a")
	defer unsub1()
	b, unsub2 := h.Subscribe("org-a", "user-b")
	defer unsub2()

	payload := []byte(`{"name":"discussion_message_added","payload":{"orgId":"org-a","projectId":"p","discussionId":"d","messageId":"m","authorUserId":"user-a"}}`)
	if n := h.Broadcast("org-a", payload); n != 2 {
		t.Fatalf("sent=%d want 2", n)
	}
	select {
	case <-a:
	default:
		t.Fatal("user-a should receive public discussion_message_added")
	}
	select {
	case <-b:
	default:
		t.Fatal("user-b should receive public discussion_message_added")
	}
}

func TestDiscussionProofEventsAreOrgWideAndOrgScoped(t *testing.T) {
	h := New(allow("p", "u1", "u2"))
	a, unsubA := h.Subscribe("org-a", "u1")
	defer unsubA()
	b, unsubB := h.Subscribe("org-a", "u2")
	defer unsubB()
	other, unsubOther := h.Subscribe("org-b", "u1")
	defer unsubOther()

	for _, payload := range [][]byte{
		[]byte(`{"name":"discussion_proof_annotation_changed","payload":{"orgId":"org-a","projectId":"p","discussionId":"d","attachmentId":"f","annotationId":"n","change":"created","actorUserId":"u1"}}`),
		[]byte(`{"name":"discussion_proof_file_uploaded","payload":{"orgId":"org-a","projectId":"p","discussionId":"d","attachmentId":"f","proofRootId":"f","version":2,"contentType":"image/png","uploadedByUserId":"u1"}}`),
	} {
		if n := h.Broadcast("org-a", payload); n != 2 {
			t.Fatalf("sent=%d want 2 (public discussion proof, stray recipientUserId ignored)", n)
		}
		<-a
		<-b
		select {
		case <-other:
			t.Fatal("org B must not receive org A discussion proof events")
		default:
		}
	}
}

func TestPrivateDiscussionProofEventsArePersonal(t *testing.T) {
	h := New()
	recipient, unsub1 := h.Subscribe("org-a", "user-recipient")
	defer unsub1()
	other, unsub2 := h.Subscribe("org-a", "user-other")
	defer unsub2()

	payload := []byte(`{"name":"discussion_proof_annotation_changed","payload":{"orgId":"org-a","projectId":"p","discussionId":"d","attachmentId":"f","annotationId":"n","change":"created","actorUserId":"user-recipient","recipientUserId":"user-recipient"}}`)
	if n := h.Broadcast("org-a", payload); n != 1 {
		t.Fatalf("sent=%d want 1", n)
	}
	select {
	case <-recipient:
	default:
		t.Fatal("recipient should receive private discussion_proof_annotation_changed")
	}
	select {
	case <-other:
		t.Fatal("non-recipient must not receive private discussion proof event")
	default:
	}
}

// The core rule: a project event reaches only users who may see that project,
// even though every connection here is in the same org.
func TestProjectEventOnlyReachesProjectMembers(t *testing.T) {
	access := &fakeAccess{allowed: map[string][]string{
		"project-a": {"admin", "member-on-a"},
		"project-b": {"admin", "client-on-b"},
	}}
	h := New(WithProjectAccess(access))
	admin, unsub1 := h.Subscribe("org-a", "admin")
	defer unsub1()
	memberA, unsub2 := h.Subscribe("org-a", "member-on-a")
	defer unsub2()
	clientB, unsub3 := h.Subscribe("org-a", "client-on-b")
	defer unsub3()

	names := []string{
		"task_updated",
		"comment_added",
		"proof_annotation_changed",
		"proof_file_uploaded",
		"discussion_message_added",
		"discussion_proof_file_uploaded",
	}
	for _, name := range names {
		payload := []byte(`{"name":"` + name + `","payload":{"orgId":"org-a","projectId":"project-a","taskId":"t"}}`)
		if n := h.Broadcast("org-a", payload); n != 2 {
			t.Fatalf("%s: sent=%d want 2 (admin + member on project-a)", name, n)
		}
		if !received(admin) || !received(memberA) {
			t.Fatalf("%s: admin and project member should receive", name)
		}
		if received(clientB) {
			t.Fatalf("%s: a client who is only on project-b must not receive a project-a event", name)
		}
	}
}

func TestProjectEventWithoutProjectIdIsDropped(t *testing.T) {
	h := New(allow("p", "u1"))
	conn, unsub := h.Subscribe("org-a", "u1")
	defer unsub()

	if n := h.Broadcast("org-a", []byte(`{"name":"task_updated","payload":{"orgId":"org-a"}}`)); n != 0 {
		t.Fatalf("sent=%d want 0: an event with no projectId cannot be scoped", n)
	}
	if received(conn) {
		t.Fatal("nothing may be delivered")
	}
	if h.ScopeDropped() != 1 {
		t.Fatalf("ScopeDropped=%d want 1", h.ScopeDropped())
	}
}

func TestProjectEventIsDroppedWhenLookupFails(t *testing.T) {
	access := &fakeAccess{err: errors.New("postgres unavailable")}
	h := New(WithProjectAccess(access))
	conn, unsub := h.Subscribe("org-a", "u1")
	defer unsub()

	payload := []byte(`{"name":"comment_added","payload":{"orgId":"org-a","projectId":"p"}}`)
	if n := h.Broadcast("org-a", payload); n != 0 {
		t.Fatalf("sent=%d want 0 (fail closed)", n)
	}
	if received(conn) {
		t.Fatal("a lookup failure must not fall back to org-wide delivery")
	}
	if h.ScopeDropped() != 1 {
		t.Fatalf("ScopeDropped=%d want 1", h.ScopeDropped())
	}
}

func TestProjectEventIsDroppedWithoutAccessChecker(t *testing.T) {
	h := New()
	conn, unsub := h.Subscribe("org-a", "u1")
	defer unsub()

	payload := []byte(`{"name":"task_updated","payload":{"orgId":"org-a","projectId":"p"}}`)
	if n := h.Broadcast("org-a", payload); n != 0 {
		t.Fatalf("sent=%d want 0: no checker means no project delivery", n)
	}
	if received(conn) {
		t.Fatal("nothing may be delivered")
	}
}

func TestPersonalEventsNeedNoProjectLookup(t *testing.T) {
	access := &fakeAccess{err: errors.New("postgres unavailable")}
	h := New(WithProjectAccess(access))
	assignee, unsub := h.Subscribe("org-a", "user-assignee")
	defer unsub()

	payload := []byte(`{"name":"task_assigned","payload":{"orgId":"org-a","projectId":"p","assigneeUserId":"user-assignee"}}`)
	if n := h.Broadcast("org-a", payload); n != 1 {
		t.Fatalf("sent=%d want 1: personal delivery must not depend on the lookup", n)
	}
	if !received(assignee) {
		t.Fatal("assignee should receive")
	}
	if access.calls != 0 {
		t.Fatalf("lookup calls=%d want 0 for a personal event", access.calls)
	}
}

func TestMalformedPayloadIsDropped(t *testing.T) {
	h := New(allow("p", "u1"))
	conn, unsub := h.Subscribe("org-a", "u1")
	defer unsub()
	if n := h.Broadcast("org-a", []byte(`not json`)); n != 0 {
		t.Fatalf("sent=%d want 0", n)
	}
	if received(conn) {
		t.Fatal("nothing may be delivered")
	}
}
