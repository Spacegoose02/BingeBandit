package api

import (
	"context"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"bingebandit/internal/livetv"
	"bingebandit/internal/store"
)

// A read-only key, as the IPTV links make, reads Live TV but can't reach
// anything else, even when an admin made it.
func TestLimitedAPIKey(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "bb.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	admin, err := st.CreateUser("admin", "", true)
	if err != nil {
		t.Fatal(err)
	}
	limited, _, err := st.CreateScopedAPIKey(admin.ID, "TiviMate", true)
	if err != nil {
		t.Fatal(err)
	}
	full, _, err := st.CreateAPIKey(admin.ID, "script")
	if err != nil {
		t.Fatal(err)
	}
	if keys, _ := st.APIKeys(admin.ID); len(keys) != 2 || keys[0].Limited == keys[1].Limited {
		t.Fatalf("keys don't say which is limited: %+v", keys)
	}
	s := &Server{Store: st, Live: livetv.NewManager(st, "ffmpeg", "ffprobe", t.TempDir())}
	h := s.Router(context.Background())
	do := func(method, path, key string) int {
		t.Helper()
		req := httptest.NewRequest(method, path, strings.NewReader("{}"))
		if key != "" && !strings.Contains(path, "token=") && !strings.HasPrefix(path, "/api/live/tuner/") {
			req.Header.Set("Authorization", "Bearer "+key)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec.Code
	}

	for _, c := range []struct {
		method, path string
		want         int
	}{
		{"GET", "/api/live/playlist.m3u?token=" + limited, http.StatusOK},
		{"GET", "/api/live/epg.xml", http.StatusOK},
		{"GET", "/api/live/tuner/" + limited + "/discover.json", http.StatusOK},
		{"POST", "/api/live/tuner/" + limited + "/lineup.post", http.StatusOK},
		{"GET", "/api/admin/settings", http.StatusForbidden},
		{"GET", "/api/admin/backups", http.StatusForbidden},
		{"GET", "/api/me", http.StatusForbidden},
		{"GET", "/api/me/keys", http.StatusForbidden},
		{"POST", "/api/me/keys", http.StatusForbidden},
		{"POST", "/api/live/categories", http.StatusForbidden},
	} {
		if got := do(c.method, c.path, limited); got != c.want {
			t.Errorf("limited key %s %s: %d, want %d", c.method, c.path, got, c.want)
		}
	}
	// A full key still does everything its owner can.
	if got := do("GET", "/api/admin/settings", full); got != http.StatusOK {
		t.Errorf("full key on admin settings: %d", got)
	}
}

func TestLimitedKeyIsNeverAdmin(t *testing.T) {
	var seen *store.User
	s := &Server{}
	st, err := store.Open(filepath.Join(t.TempDir(), "bb.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	s.Store = st
	admin, _ := st.CreateUser("admin", "", true)
	key, _, _ := st.CreateScopedAPIKey(admin.ID, "feeds", true)
	h := s.requireAuth(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { seen = currentUser(r) }))
	req := httptest.NewRequest("GET", "/api/plugins/watchlist-rss/feed.xml?token="+key, nil)
	h.ServeHTTP(httptest.NewRecorder(), req)
	if seen == nil || seen.IsAdmin || seen.ID != admin.ID {
		t.Fatalf("a limited key on an admin's account acts as %+v", seen)
	}
}
