package api

import (
	"context"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/crypto/bcrypt"

	"bingebandit/internal/store"
)

func TestChangePasswordSignsOutOtherDevices(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "bb.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	hash, _ := bcrypt.GenerateFromPassword([]byte("old-password"), bcrypt.MinCost)
	u, _ := st.CreateUser("dana", string(hash), false)
	st.CreateSession("this-browser", u.ID, "Web", "")
	st.CreateSession("lost-phone", u.ID, "Phone", "")
	h := (&Server{Store: st}).Router(context.Background())

	call := func(token, method, path, body string) int {
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+token)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec.Code
	}
	if c := call("this-browser", "PUT", "/api/me/password", `{"current":"wrong-one","new":"new-password"}`); c != http.StatusUnauthorized {
		t.Fatalf("wrong current password: %d", c)
	}
	if c := call("lost-phone", "GET", "/api/me", ""); c != http.StatusOK {
		t.Fatalf("a failed change signed others out: %d", c)
	}
	if c := call("this-browser", "PUT", "/api/me/password", `{"current":"old-password","new":"new-password"}`); c != http.StatusNoContent {
		t.Fatalf("change password: %d", c)
	}
	if c := call("this-browser", "GET", "/api/me", ""); c != http.StatusOK {
		t.Fatalf("the device that changed it was signed out: %d", c)
	}
	if c := call("lost-phone", "GET", "/api/me", ""); c != http.StatusUnauthorized {
		t.Fatalf("other device still signed in: %d", c)
	}
}
