package store

import (
	"testing"
)

func TestSearchRanksClosestTitlesFirst(t *testing.T) {
	s := openTest(t)
	lib := &Library{Name: "TV", Kind: "shows", Paths: []string{}}
	if err := s.CreateLibrary(lib); err != nil {
		t.Fatal(err)
	}
	titles := []struct{ kind, title string }{
		{"show", "Baby Looney Tunes"},
		{"movie", "Bah, Humduck!: A Looney Tunes Christmas"},
		{"show", "Looney Tunes Cartoons"},
		{"show", "The Looney Tunes Show"},
		{"movie", "Looney Tunes: Back in Action"},
		{"show", "New Looney Tunes"},
		{"show", "Looney Tunes"},
		{"movie", "Ballooney Tunesmith"},
	}
	for _, x := range titles {
		if _, err := s.UpsertItem(&Item{LibraryID: lib.ID, Kind: x.kind, Title: x.title, MatchKey: x.kind + ":" + x.title}); err != nil {
			t.Fatal(err)
		}
	}
	got, err := s.Search(0, "looney tunes", 60)
	if err != nil {
		t.Fatal(err)
	}
	want := []string{
		"Looney Tunes",
		"Looney Tunes Cartoons",
		"The Looney Tunes Show",
		"Looney Tunes: Back in Action",
		"New Looney Tunes",
		"Baby Looney Tunes",
		"Bah, Humduck!: A Looney Tunes Christmas",
		"Ballooney Tunesmith",
	}
	if len(got) != len(want) {
		t.Fatalf("got %d results, want %d", len(got), len(want))
	}
	for i, it := range got {
		if it.Title != want[i] {
			t.Errorf("result %d = %q, want %q", i, it.Title, want[i])
		}
		if r := SearchRank(it, "Looney Tunes"); i > 0 && r < SearchRank(got[i-1], "Looney Tunes") {
			t.Errorf("SearchRank disagrees with SQL order at %q", it.Title)
		}
	}
}
