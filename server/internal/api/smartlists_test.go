package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"bingebandit/internal/store"
)

func TestSmartPlaylistAPI(t *testing.T) {
	st, err := store.Open(filepath.Join(t.TempDir(), "bb.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	kids := &store.Library{Name: "Kids TV Shows", Kind: "shows", Paths: []string{}}
	adult := &store.Library{Name: "TV Shows", Kind: "shows", Paths: []string{}}
	st.CreateLibrary(kids)
	st.CreateLibrary(adult)
	dana, _ := st.CreateUser("dana", "x", false)
	st.SetUserLibraries(dana.ID, false, []int64{kids.ID})
	st.CreateSession("dana-token", dana.ID, "Web", "")
	show, _ := st.UpsertItem(&store.Item{LibraryID: kids.ID, Kind: "show", Title: "Bluey", MatchKey: "show:bluey"})
	ep := func(n int, title string) int64 {
		season := 1
		id, _ := st.UpsertItem(&store.Item{LibraryID: kids.ID, Kind: "episode", ParentID: show, ShowID: show, Title: title,
			SeasonNumber: &season, EpisodeNumber: &n, MatchKey: "show:bluey:s1:e" + itoa(int64(n))})
		return id
	}
	santa := ep(1, "Verandah Santa")
	other := ep(2, "Keepy Uppy")
	h := (&Server{Store: st}).Router(context.Background())
	call := func(method, path, body string, out any) int {
		t.Helper()
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer dana-token")
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if out != nil {
			json.Unmarshal(rec.Body.Bytes(), out)
		}
		return rec.Code
	}

	rule := `{"terms":["santa"],"libraryIds":[` + itoa(kids.ID) + `],"episodes":true}`
	var preview struct {
		Rows []store.SmartPreviewRow `json:"rows"`
	}
	if c := call("POST", "/api/playlists/smart/preview", `{"rule":`+rule+`}`, &preview); c != http.StatusOK || len(preview.Rows) != 1 || preview.Rows[0].Item.ID != santa {
		t.Fatalf("preview: %d %+v", c, preview)
	}
	// A library dana can't see is refused.
	if c := call("POST", "/api/playlists/smart/preview", `{"rule":{"terms":["santa"],"libraryIds":[`+itoa(adult.ID)+`],"episodes":true}}`, nil); c != http.StatusBadRequest {
		t.Fatalf("hidden library: %d", c)
	}

	var p store.Playlist
	if c := call("POST", "/api/playlists", `{"name":"Kids Christmas","smart":{"rule":`+rule+`}}`, &p); c != http.StatusCreated || !p.Smart || p.ItemCount != 1 {
		t.Fatalf("create: %d %+v", c, p)
	}
	pl := "/api/playlists/" + itoa(p.ID)
	// Added by hand, it's pinned; removed, it stays out after a rescan.
	call("POST", pl+"/items", `{"itemIds":[`+itoa(other)+`]}`, nil)
	call("DELETE", pl+"/items/"+itoa(santa), "", nil)
	st.SyncSmartPlaylists(kids.ID)
	var got struct {
		Items []store.Item `json:"items"`
	}
	call("GET", pl, "", &got)
	if len(got.Items) != 1 || got.Items[0].ID != other {
		t.Fatalf("items = %+v", got.Items)
	}
	var sp store.SmartPlaylist
	if c := call("GET", pl+"/smart", "", &sp); c != http.StatusOK || len(sp.Pinned) != 1 || len(sp.Excluded) != 1 || sp.Rule.Terms[0] != "santa" {
		t.Fatalf("smart: %d %+v", c, sp)
	}
	if c := call("PUT", pl+"/order", `{"itemIds":[]}`, nil); c != http.StatusBadRequest {
		t.Fatalf("reorder smart: %d", c)
	}
	// Editing the rule refills it.
	if c := call("PUT", pl+"/smart", `{"rule":{"terms":["keepy","santa"],"libraryIds":[`+itoa(kids.ID)+`],"episodes":true}}`, &p); c != http.StatusOK || p.ItemCount != 2 {
		t.Fatalf("save: %d %+v", c, p)
	}
}
