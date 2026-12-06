package library

import (
	"context"
	"os"
	"path/filepath"
	"testing"

	"bingebandit/internal/store"
)

// Shows that TMDB and TheTVDB number by year (Looney Tunes: Season 1929,
// 1930, ...) scan into those seasons with ordinary episode numbers, both as
// S1929E01 names and as bare numbers inside a "Season 1929" folder.
func TestYearNumberedSeasons(t *testing.T) {
	dir := t.TempDir()
	root := filepath.Join(dir, "TV")
	var files []found
	add := func(season, name string) {
		d := filepath.Join(root, "Looney Tunes", season)
		os.MkdirAll(d, 0o755)
		p := filepath.Join(d, name)
		if err := os.WriteFile(p, []byte("x"), 0o644); err != nil {
			t.Fatal(err)
		}
		files = append(files, found{root, p})
	}
	add("Season 1929", "Looney Tunes - S1929E01 - Sinkin' in the Bathtub.mkv")
	add("Season 1930", "Looney Tunes - S1930E02-E03.mkv")
	add("Season 1931", "04 - Lady, Play Your Mandolin!.mkv")

	st, err := store.Open(filepath.Join(dir, "t.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	lib := &store.Library{Name: "TV", Kind: "shows", Paths: []string{root}}
	if err := st.CreateLibrary(lib); err != nil {
		t.Fatal(err)
	}
	u, err := st.CreateUser("admin", "", true)
	if err != nil {
		t.Fatal(err)
	}
	sc := NewScanner(st, nil, "ffprobe-missing")
	for _, f := range files {
		if err := sc.processFile(context.Background(), lib, f, 1, nil); err != nil {
			t.Fatal(err)
		}
	}
	items, _, err := st.LibraryItems(u.ID, lib.ID, "title", 0, 10, nil)
	if err != nil || len(items) != 1 {
		t.Fatalf("shows = %v, %v; want one", items, err)
	}
	eps, err := st.ShowEpisodes(u.ID, items[0].ID)
	if err != nil {
		t.Fatal(err)
	}
	type key struct{ s, e int }
	want := map[key]string{
		{1929, 1}: "Sinkin' in the Bathtub",
		{1930, 2}: "Episode 2",
		{1930, 3}: "Episode 3",
		{1931, 4}: "Lady, Play Your Mandolin!",
	}
	if len(eps) != len(want) {
		t.Fatalf("got %d episodes, want %d", len(eps), len(want))
	}
	for _, e := range eps {
		k := key{*e.SeasonNumber, *e.EpisodeNumber}
		if title, ok := want[k]; !ok || e.Title != title {
			t.Errorf("S%dE%d %q; want %q (listed: %v)", k.s, k.e, e.Title, title, ok)
		}
	}
}
