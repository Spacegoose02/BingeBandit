package store

import "testing"

// Getting a new copy deletes the old file, and a scan before the new one is
// in drops the episode. The report has to stay (so it can still be marked
// fixed) and find the new episode once it's imported.
func TestProblemReportOutlivesItsEpisode(t *testing.T) {
	s := openTest(t)
	lib := &Library{Name: "TV", Kind: "shows", Paths: []string{}}
	if err := s.CreateLibrary(lib); err != nil {
		t.Fatal(err)
	}
	u, _ := s.CreateUser("ann", "x", false)
	six, two := 6, 2
	// A scan that finds the new file adds the show and season again too
	// (they went with their last episode).
	addEpisode := func(gen int64, path string) int64 {
		show, _ := s.UpsertItem(&Item{LibraryID: lib.ID, Kind: "show", Title: "Abbott Elementary", MatchKey: "show:abbott"})
		if err := s.SetMatch(show, 125935); err != nil {
			t.Fatal(err)
		}
		season, _ := s.UpsertItem(&Item{LibraryID: lib.ID, Kind: "season", ParentID: show, ShowID: show, Title: "Season 6", SeasonNumber: &six, MatchKey: "season:abbott:6"})
		ep, err := s.UpsertItem(&Item{LibraryID: lib.ID, Kind: "episode", ParentID: season, ShowID: show, Title: "Episode 2", SeasonNumber: &six, EpisodeNumber: &two, MatchKey: "ep:abbott:6:2"})
		if err != nil {
			t.Fatal(err)
		}
		if err := s.UpsertFile(&MediaFile{ItemID: ep, Path: path}, gen); err != nil {
			t.Fatal(err)
		}
		return ep
	}
	ep := addEpisode(1, "/tv/abbott/s06e02.mkv")
	p, created, err := s.ReportProblem(&ProblemReport{ItemID: ep, UserID: u.ID, Kind: "audio", Note: "no sound"})
	if err != nil || !created {
		t.Fatal(created, err)
	}
	if err := s.SetProblemStatus(p.ID, ProblemFixing, "Grabbed a different one."); err != nil {
		t.Fatal(err)
	}

	// The old file is deleted and a scan runs before the new one lands.
	if _, err := s.PruneLibrary(lib.ID, 2); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Item(0, ep); err == nil {
		t.Fatal("the episode should be gone with its file")
	}
	got, err := s.ProblemReport(p.ID)
	if err != nil {
		t.Fatalf("report went with the episode: %v", err)
	}
	if got.ItemID != 0 || got.ShowTitle != "Abbott Elementary" || got.TMDBID != 125935 || got.Season == nil || *got.Season != 6 || got.Episode == nil || *got.Episode != 2 || got.Status != ProblemFixing {
		t.Fatalf("report while the episode is gone: %+v", got)
	}
	if list, _ := s.ProblemReports(0, false); len(list) != 1 {
		t.Fatalf("listed: %+v", list)
	}
	// It can still be marked fixed by hand.
	if err := s.SetProblemStatus(p.ID, ProblemResolved, ""); err != nil {
		t.Fatalf("mark fixed: %v", err)
	}

	// The new copy is imported as a new episode; the report finds it.
	// (Something else came in meanwhile, so it gets another id.)
	s.UpsertItem(&Item{LibraryID: lib.ID, Kind: "show", Title: "Bluey", MatchKey: "show:bluey"})
	ep2 := addEpisode(3, "/tv/abbott/s06e02.new.mkv")
	if ep2 == ep {
		t.Fatal("expected a new item id")
	}
	got, err = s.ProblemReport(p.ID)
	if err != nil || got.ItemID != ep2 || got.Title != "Episode 2" {
		t.Fatalf("relinked: %+v %v", got, err)
	}
}
