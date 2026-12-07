package metadata

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
)

func TestIsSeasonPoster(t *testing.T) {
	show := "Tom & Jerry Kids Show (1990)"
	cases := []struct {
		caption string
		season  int
		want    bool
	}{
		{"Tom &amp; Jerry Kids Show (1990) - Season 4", 4, false}, // captions are decoded before this
		{"Tom & Jerry Kids Show (1990) - Season 4", 4, true},
		{"Tom and Jerry Kids Show (1990) - Season 04", 4, true},
		{"Tom & Jerry Kids Show - Season 4", 4, true},
		{"Tom & Jerry Kids Show (1990) Season 4", 4, true},
		{"Tom & Jerry Kids Show (1990) - Season 14", 4, false},
		{"Tom & Jerry Kids Show (1990) - Season 3", 4, false},
		{"Tom & Jerry Kids Show (1990)", 4, false},
		{"Tom & Jerry Kids Show (1990) - Specials", 0, true},
		{"Tom & Jerry Kids Show (1990) - Specials", 1, false},
		{"Tom & Jerry Kids Show (1991) - Season 4", 4, false},
		{"Tom and Jerry (1940) - Season 4", 4, false},
		{"The Tom and Jerry Show (2014) - Season 4", 4, false},
	}
	for _, c := range cases {
		if got := IsSeasonPoster(c.caption, show, c.season); got != c.want {
			t.Errorf("IsSeasonPoster(%q, %d) = %v, want %v", c.caption, c.season, got, c.want)
		}
	}
}

func tpdbPoster(id int64, set int64, user, caption string) string {
	return fmt.Sprintf(`<div class="col"><div class="overlay rounded-poster" data-poster-id="%d" data-poster-type="Show">
<p class="p-0 mb-1 text-break">%s</p>
<p class="uploaded-by">by <a href="https://theposterdb.com/user/%s">%s</a></p>
<a href="https://theposterdb.com/set/%d" class="badge">9</a></div></div>`, id, caption, user, user, set)
}

// A season search opens the show's sets and keeps that season's posters.
func TestTPDbSearchSeason(t *testing.T) {
	var mu sync.Mutex
	var loads []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		loads = append(loads, r.URL.Path)
		mu.Unlock()
		switch r.URL.Path {
		case "/search":
			w.Write([]byte(`<a href="https://theposterdb.com/posters/7730">Tom &amp; Jerry Kids Show (1990)</a>
<a href="https://theposterdb.com/posters/27857">Droopy, Master Detective (1993)</a>`))
		case "/posters/7730":
			w.Write([]byte(tpdbPoster(165758, 101330, "mikenobbs", "Tom &amp; Jerry Kids Show (1990)") +
				tpdbPoster(669824, 374667, "jimtherabbit", "Tom &amp; Jerry Kids Show (1990)")))
		case "/set/101330":
			w.Write([]byte(tpdbPoster(165758, 101330, "mikenobbs", "Tom &amp; Jerry Kids Show (1990)") +
				tpdbPoster(165761, 101330, "mikenobbs", "Tom &amp; Jerry Kids Show (1990) - Season 3") +
				tpdbPoster(165762, 101330, "mikenobbs", "Tom &amp; Jerry Kids Show (1990) - Season 4") +
				tpdbPoster(165752, 101330, "mikenobbs", "The Tom and Jerry Show (2014) - Season 4")))
		case "/set/374667":
			w.Write([]byte(tpdbPoster(669828, 374667, "jimtherabbit", "Tom &amp; Jerry Kids Show (1990) - Season 4")))
		default:
			w.Write([]byte("<html></html>"))
		}
	}))
	defer srv.Close()
	got, err := NewTPDb(srv.URL, t.TempDir()).SearchSeason(context.Background(), "Tom & Jerry Kids Show", 1990, 4)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 {
		t.Fatalf("got %d titles: %+v", len(got), got)
	}
	if got[0].Title != "Tom & Jerry Kids Show (1990) - Season 4" {
		t.Errorf("season group title = %q", got[0].Title)
	}
	var ids []int64
	for _, p := range got[0].Posters {
		ids = append(ids, p.ID)
	}
	if fmt.Sprint(ids) != "[165762 669828]" {
		t.Errorf("season posters = %v, want [165762 669828]", ids)
	}
	if got[0].Posters[1].Uploader != "jimtherabbit" {
		t.Errorf("uploader = %q", got[0].Posters[1].Uploader)
	}
	if got[1].ID != 7730 || len(got[1].Posters) != 2 {
		t.Errorf("show group = %+v", got[1])
	}
	for _, l := range loads {
		if strings.Contains(l, "27857") {
			t.Errorf("opened an unrelated show: %v", loads)
		}
	}
}

func TestSeasonFirst(t *testing.T) {
	titles := []TPDbTitle{{Posters: []TPDbPoster{{ID: 1, Title: "Show (2000)"}, {ID: 2, Title: "Show (2000) - Season 1"}, {ID: 3, Title: "Show (2000) - Season 2"}}}}
	SeasonFirst(titles, "Show (2000)", 2)
	if titles[0].Posters[0].ID != 3 || len(titles[0].Posters) != 3 {
		t.Errorf("got %+v", titles[0].Posters)
	}
}
