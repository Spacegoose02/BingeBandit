package store

import (
	"errors"
	"testing"
)

func TestSessionsExpireWhenIdle(t *testing.T) {
	s := openTest(t)
	u, _ := s.CreateUser("dana", "x", false)
	for _, tok := range []string{"fresh", "stale"} {
		if err := s.CreateSession(tok, u.ID, "TV", ""); err != nil {
			t.Fatal(err)
		}
	}
	// Push "stale" past the idle limit and "fresh" to just inside it.
	s.db.Exec(`UPDATE sessions SET last_seen = ? WHERE token_hash = ?`, now()-SessionIdleLimit-60, hashToken("stale"))
	s.db.Exec(`UPDATE sessions SET last_seen = ? WHERE token_hash = ?`, now()-SessionIdleLimit+3600, hashToken("fresh"))

	if list, _ := s.Sessions(u.ID, ""); len(list) != 1 {
		t.Fatalf("signed-in devices list shows expired sessions: %+v", list)
	}
	if _, err := s.UserBySession("stale"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("idle session still works: %v", err)
	}
	var n int
	s.db.QueryRow(`SELECT COUNT(*) FROM sessions WHERE token_hash = ?`, hashToken("stale")).Scan(&n)
	if n != 0 {
		t.Fatal("expired session wasn't removed")
	}
	// Using a session pushes its expiry out again.
	if _, err := s.UserBySession("fresh"); err != nil {
		t.Fatalf("recent session: %v", err)
	}
	var seen int64
	s.db.QueryRow(`SELECT last_seen FROM sessions WHERE token_hash = ?`, hashToken("fresh")).Scan(&seen)
	if now()-seen > 60 {
		t.Fatal("using a session didn't refresh it")
	}
}

func TestDeleteOtherSessions(t *testing.T) {
	s := openTest(t)
	owner, _ := s.CreateUser("dana", "x", false)
	other, _ := s.CreateUser("sam", "x", false)
	kid, err := s.CreateProfile(owner, "Kid")
	if err != nil {
		t.Fatal(err)
	}
	s.CreateSession("this-phone", owner.ID, "Phone", "")
	s.CreateSession("old-laptop", owner.ID, "Laptop", "")
	s.CreateSession("kid-tv", kid.ID, "TV", "")
	s.CreateSession("sams-tv", other.ID, "TV", "")

	if err := s.DeleteOtherSessions(owner.ID, "this-phone"); err != nil {
		t.Fatal(err)
	}
	for tok, want := range map[string]bool{"this-phone": true, "old-laptop": false, "kid-tv": false, "sams-tv": true} {
		_, err := s.UserBySession(tok)
		if got := err == nil; got != want {
			t.Errorf("%s signed in = %v, want %v", tok, got, want)
		}
	}
}
