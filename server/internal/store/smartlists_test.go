package store

import (
	"fmt"
	"testing"
)

func TestSmartPlaylists(t *testing.T) {
	s := openTest(t)
	tv := &Library{Name: "TV Shows", Kind: "shows", Paths: []string{}}
	kids := &Library{Name: "Kids TV Shows", Kind: "shows", Paths: []string{}}
	movies := &Library{Name: "Movies", Kind: "movies", Paths: []string{}}
	for _, l := range []*Library{tv, kids, movies} {
		if err := s.CreateLibrary(l); err != nil {
			t.Fatal(err)
		}
	}
	u, _ := s.CreateUser("dana", "x", false)
	ep := func(lib int64, show string, season, n int, title, overview string) int64 {
		t.Helper()
		showID, err := s.UpsertItem(&Item{LibraryID: lib, Kind: "show", Title: show, MatchKey: "show:" + show})
		if err != nil {
			t.Fatal(err)
		}
		id, err := s.UpsertItem(&Item{LibraryID: lib, Kind: "episode", ParentID: showID, ShowID: showID, Title: title,
			SeasonNumber: &season, EpisodeNumber: &n, MatchKey: fmt.Sprintf("%s:s%d:e%d", show, season, n)})
		if err != nil {
			t.Fatal(err)
		}
		s.db.Exec(`UPDATE items SET overview = ? WHERE id = ?`, overview, id)
		return id
	}
	office := ep(tv.ID, "The Office", 2, 10, "Christmas Party", "Michael throws a party.")
	officeOther := ep(tv.ID, "The Office", 2, 11, "Booze Cruise", "A cruise in winter.")
	bluey := ep(kids.ID, "Bluey", 2, 51, "Verandah Santa", "The family plays a game.")
	blueyHolly := ep(kids.ID, "Bluey", 1, 3, "Hollywood", "Bingo meets Holly.")
	peppa := ep(kids.ID, "Peppa Pig", 1, 1, "Muddy Puddles", "Peppa jumps in puddles at xmas-time.")
	elf := addMovie(t, s, movies.ID, "Elf")
	s.SetKeywords(elf, []string{"christmas", "north pole"})

	rule := SmartRule{Terms: []string{"Christmas", "santa", "XMAS"}, LibraryIDs: []int64{kids.ID}, Episodes: true}
	m, err := s.SmartMatches(u.ID, rule)
	if err != nil {
		t.Fatal(err)
	}
	// Only Kids TV, in show order; "Holly" in Hollywood isn't a word match.
	if len(m) != 2 || m[0].ItemID != bluey || m[0].Word != "Santa" || m[0].Field != "title" || m[1].ItemID != peppa || m[1].Field != "plot" {
		t.Fatalf("kids matches = %+v", m)
	}

	// Two libraries together, plus movies by their TMDB keywords.
	rule.LibraryIDs, rule.Movies = []int64{tv.ID, kids.ID, movies.ID}, true
	if m, _ = s.SmartMatches(u.ID, rule); len(m) != 4 || m[1].ItemID != elf || m[1].Field != "keyword" {
		t.Fatalf("joined matches = %+v", m)
	}

	// Exclude words and prefixes.
	rule.Exclude = []string{"party"}
	if m, _ = s.SmartMatches(u.ID, rule); len(m) != 3 {
		t.Fatalf("party excluded: %+v", m)
	}
	rule.Exclude = nil
	if m, _ = s.SmartMatches(u.ID, SmartRule{Terms: []string{"holly*"}, LibraryIDs: []int64{kids.ID}, Episodes: true}); len(m) != 1 || m[0].ItemID != blueyHolly {
		t.Fatalf("prefix: %+v", m)
	}
	if err := (&SmartRule{Terms: []string{" "}, LibraryIDs: []int64{1}, Episodes: true}).Clean(); err != ErrBadRule {
		t.Fatalf("empty rule: %v", err)
	}

	// Saved: matches plus pins, less exclusions, in show order.
	p, _ := s.CreatePlaylist(u.ID, "Kids Christmas")
	if err := s.SetSmart(p.ID, SmartPlaylist{Rule: SmartRule{Terms: []string{"christmas", "santa", "xmas"}, LibraryIDs: []int64{tv.ID, kids.ID}, Episodes: true},
		Pinned: []int64{officeOther}, Excluded: []int64{peppa}}); err != nil {
		t.Fatal(err)
	}
	ids := func() []int64 {
		items, _ := s.PlaylistItems(u.ID, p.ID)
		out := []int64{}
		for _, it := range items {
			out = append(out, it.ID)
		}
		return out
	}
	if got := fmt.Sprint(ids()); got != fmt.Sprint([]int64{bluey, office, officeOther}) {
		t.Fatalf("items = %v", got)
	}
	if pl, _ := s.Playlist(u.ID, p.ID); !pl.Smart || pl.ItemCount != 3 {
		t.Fatalf("playlist = %+v", pl)
	}

	// A new matching episode shows up after the library's scan.
	grinch := ep(kids.ID, "Bluey", 3, 1, "Christmas Swim", "")
	if n, err := s.SyncSmartPlaylists(kids.ID); err != nil || n != 1 {
		t.Fatalf("sync: %d %v", n, err)
	}
	if got := ids(); len(got) != 4 || got[1] != grinch {
		t.Fatalf("after scan = %v", got)
	}
	if n, _ := s.SyncSmartPlaylists(movies.ID); n != 0 {
		t.Fatalf("movies library isn't in the rule, synced %d", n)
	}

	// Taking one out keeps it out; pinning brings it back.
	s.ExcludeFromSmart(p.ID, bluey)
	s.SyncSmartPlaylist(p.ID)
	if got := ids(); len(got) != 3 || got[0] == bluey {
		t.Fatalf("after exclude = %v", got)
	}
	s.PinToSmart(p.ID, []int64{bluey})
	s.SyncSmartPlaylist(p.ID)
	if got := ids(); len(got) != 4 {
		t.Fatalf("after pin = %v", got)
	}

	rows, more, err := s.SmartPreview(u.ID, SmartPlaylist{Rule: SmartRule{Terms: []string{"christmas"}, LibraryIDs: []int64{tv.ID}, Episodes: true}, Pinned: []int64{bluey}, Excluded: []int64{office}})
	if err != nil || more || len(rows) != 2 || rows[0].Item.ID != bluey || !rows[0].Pinned || rows[1].Item.ID != office || !rows[1].Excluded || rows[1].Word != "Christmas" {
		t.Fatalf("preview = %+v %v %v", rows, more, err)
	}

	// A plain playlist isn't touched by syncing.
	plain, _ := s.CreatePlaylist(u.ID, "Plain")
	s.AddToPlaylist(plain.ID, []int64{peppa})
	s.SyncSmartPlaylists(0)
	if items, _ := s.PlaylistItems(u.ID, plain.ID); len(items) != 1 {
		t.Fatal("plain playlist changed")
	}
}
