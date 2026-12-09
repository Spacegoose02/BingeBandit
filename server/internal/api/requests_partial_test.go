package api

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"golang.org/x/crypto/bcrypt"

	"bingebandit/internal/metadata"
	"bingebandit/internal/store"
)

// A season the server has some episodes of can be asked for, and the
// request isn't in until every episode TMDB lists is.
func TestRequestRestOfSeason(t *testing.T) {
	tmdb := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/tv/600" {
			http.NotFound(w, r)
			return
		}
		w.Write([]byte(`{"name":"Fish Tank","first_air_date":"2009-08-09","status":"Returning Series","seasons":[
			{"season_number":0,"name":"Specials","episode_count":4},
			{"season_number":1,"name":"Season 1","episode_count":2},
			{"season_number":2,"name":"Season 2","episode_count":3,"air_date":"2010-03-01"}]}`))
	}))
	defer tmdb.Close()
	defer metadata.SetTMDBBase(tmdb.URL)()

	st, err := store.Open(filepath.Join(t.TempDir(), "bb.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	st.SetSettings(map[string]string{store.SettingTMDBKey: "fake-key"})
	hash, _ := bcrypt.GenerateFromPassword([]byte("secret-password"), bcrypt.MinCost)
	dana, _ := st.CreateUser("dana", string(hash), true)
	sam, _ := st.CreateUser("sam", string(hash), false)
	st.CreateSession("dana", dana.ID, "Web", "")
	st.CreateSession("sam", sam.ID, "Web", "")
	shows := &store.Library{Name: "Shows", Kind: "shows", Paths: []string{}}
	st.CreateLibrary(shows)
	st.SetUserLibraries(sam.ID, true, nil)
	plugin := &store.Plugin{ID: "fetcher", Kind: "managed", Enabled: true}
	st.AddPlugin(plugin)
	srv := &Server{Store: st, Metadata: metadata.NewService(st)}
	h := srv.Router(context.Background())
	call := func(token, method, path, body string, out any) int {
		t.Helper()
		req := httptest.NewRequest(method, path, strings.NewReader(body))
		req.Header.Set("Authorization", "Bearer "+token)
		req.Header.Set("X-Requested-With", "BingeBandit")
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if out != nil {
			json.Unmarshal(rec.Body.Bytes(), out)
		}
		return rec.Code
	}

	// The server has all of season 1 and one of season 2's three episodes.
	show, _ := st.UpsertItem(&store.Item{LibraryID: shows.ID, Kind: "show", Title: "Fish Tank", MatchKey: "show:fish"})
	st.SetMatch(show, 600)
	episode := func(season, n int) {
		key := "fish:" + itoa(int64(season))
		se, _ := st.UpsertItem(&store.Item{LibraryID: shows.ID, Kind: "season", ParentID: show, ShowID: show, Title: "Season", SeasonNumber: &season, MatchKey: "season:" + key})
		st.UpsertItem(&store.Item{LibraryID: shows.ID, Kind: "episode", ParentID: se, ShowID: show, Title: "Pitch", SeasonNumber: &season,
			EpisodeNumber: &n, MatchKey: "ep:" + key + ":" + itoa(int64(n))})
	}
	episode(1, 1)
	episode(1, 2)
	episode(2, 1)

	// Season 1 is all here; the rest of season 2 can be asked for.
	if c := call("sam", "POST", "/api/requests", `{"kind":"show","tmdbId":600,"title":"Fish Tank","seasons":[1]}`, nil); c != http.StatusConflict {
		t.Errorf("full season: %d", c)
	}
	var req store.TitleRequest
	if c := call("sam", "POST", "/api/requests", `{"kind":"show","tmdbId":600,"title":"Fish Tank","seasons":[2]}`, &req); c != http.StatusCreated {
		t.Fatalf("rest of season 2: %d", c)
	}
	call("dana", "POST", "/api/admin/requests/"+itoa(req.ID)+"/approve", "", nil)
	call(plugin.Key, "PUT", "/api/plugin/v1/requests/"+itoa(req.ID), `{"status":"sent"}`, nil)

	// One more episode isn't the season; all three are.
	episode(2, 2)
	srv.markArrivedRequests()
	if got, _ := st.TitleRequest(req.ID); got.Status != store.RequestSent {
		t.Fatalf("2 of 3 here: %s", got.Status)
	}

	// A request closed before this fix, with season 2 still short, doesn't
	// stop asking for the rest, and asking starts it over.
	st.SetRequestStatus(req.ID, store.RequestAvailable, "", "", 0)
	var info struct {
		Seasons []struct {
			Number    int  `json:"number"`
			OnServer  int  `json:"onServer"`
			Requested bool `json:"requested"`
		} `json:"seasons"`
	}
	call("sam", "GET", "/api/requests/title/show/600", "", &info)
	if len(info.Seasons) != 2 || info.Seasons[1].OnServer != 2 || info.Seasons[1].Requested {
		t.Fatalf("title info: %+v", info.Seasons)
	}
	var again store.TitleRequest
	if c := call("sam", "POST", "/api/requests", `{"kind":"show","tmdbId":600,"title":"Fish Tank","seasons":[2]}`, &again); c != http.StatusOK ||
		again.ID != req.ID || again.Status != store.RequestPending {
		t.Fatalf("ask again: %d %+v", c, again)
	}

	episode(2, 3)
	srv.markArrivedRequests()
	if got, _ := st.TitleRequest(req.ID); got.Status != store.RequestAvailable {
		t.Fatalf("season 2 all here: %s", got.Status)
	}
	if c := call("sam", "POST", "/api/requests", `{"kind":"show","tmdbId":600,"title":"Fish Tank","seasons":[2]}`, nil); c != http.StatusConflict {
		t.Errorf("season 2 complete: %d", c)
	}
}
