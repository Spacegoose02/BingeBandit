package store

import "testing"

func TestTheaterCopyNames(t *testing.T) {
	for path, want := range map[string]bool{
		"/movies/Sinners (2025)/Sinners (2025) TELESYNC.mkv":           true,
		"/movies/Sinners (2025)/Sinners.2025.HDTS.x264-GRP.mkv":        true,
		"/movies/Sinners (2025)/Sinners.2025.1080p.HD-TS.mkv":          true,
		"/movies/Film (2026)/Film.2026.CAMRip.mp4":                     true,
		"/movies/Film (2026)/Film 2026 HDCAM.mkv":                      true,
		"/movies/Film (2026)/Film.2026.TC.mkv":                         true,
		"/movies/Film (2026)/Film.2026.TELECINE.mkv":                   true,
		"/movies/Film (2026)/Film.2026.PDVD.mkv":                       true,
		"/movies/Film.2026.CAM-GRP/movie.mkv":                          true, // folder has the release name
		"/movies/Sinners (2025)/Sinners (2025) Bluray-1080p.mkv":       false,
		"/movies/Sinners (2025)/Sinners.2025.1080p.WEB-DL.mkv":         false,
		"/movies/Film (2026)/Film.2026.DVDSCR.mkv":                     false, // screener: the studio's copy
		"/movies/Cam (2018)/Cam (2018) WEBDL-1080p.mkv":                false, // the title, not the quality
		"/movies/TS (2020)/TS (2020).mkv":                              false,
		"/movies/Film (2026)/Film (2026).ts":                           false, // MPEG-TS container
		"/movies/Film (2026)/Film.2026.1080p.WEB.H264-TSPOISON.mkv":    false,
		"/movies/2001 A Space Odyssey (1968)/2001 A Space Odyssey.mkv": false,
		"/movies/No Year/No.Year.HDTS.mkv":                             false, // no year to anchor on
	} {
		if got := TheaterCopy(path); got != want {
			t.Errorf("TheaterCopy(%q) = %v, want %v", path, got, want)
		}
	}
}

// A movie is a theater copy while all its files are; a proper copy alongside
// clears it and plays first.
func TestItemTheaterCopy(t *testing.T) {
	s := openTest(t)
	lib := &Library{Name: "Movies", Kind: "movies", Paths: []string{}}
	if err := s.CreateLibrary(lib); err != nil {
		t.Fatal(err)
	}
	id, err := s.UpsertItem(&Item{LibraryID: lib.ID, Kind: "movie", Title: "Sinners", Year: 2025, MatchKey: "movie:sinners"})
	if err != nil {
		t.Fatal(err)
	}
	if err := s.UpsertFile(&MediaFile{ItemID: id, Path: "/m/Sinners (2025)/Sinners.2025.HDTS.2160p.mkv", Height: 2160}, 1); err != nil {
		t.Fatal(err)
	}
	it, err := s.Item(0, id)
	if err != nil {
		t.Fatal(err)
	}
	if !it.TheaterCopy {
		t.Fatal("a movie with only a telesync should be flagged")
	}
	if err := s.UpsertFile(&MediaFile{ItemID: id, Path: "/m/Sinners (2025)/Sinners (2025) WEBDL-1080p.mkv", Height: 1080}, 1); err != nil {
		t.Fatal(err)
	}
	if it, _ = s.Item(0, id); it.TheaterCopy {
		t.Fatal("a proper copy should clear the flag")
	}
	files, _ := s.FilesForItem(id)
	if len(files) != 2 || files[0].TheaterCopy || !files[1].TheaterCopy {
		t.Fatalf("the proper copy should come first: %+v", files)
	}
}

// Files stored before the column existed are flagged on upgrade.
func TestBackfillTheater(t *testing.T) {
	s := openTest(t)
	lib := &Library{Name: "Movies", Kind: "movies", Paths: []string{}}
	s.CreateLibrary(lib)
	id, _ := s.UpsertItem(&Item{LibraryID: lib.ID, Kind: "movie", Title: "Film", MatchKey: "movie:film"})
	s.UpsertFile(&MediaFile{ItemID: id, Path: "/m/Film.2026.CAM.mkv"}, 1)
	s.db.Exec(`UPDATE media_files SET theater = 0`)
	if err := s.backfillTheater(); err != nil {
		t.Fatal(err)
	}
	if it, _ := s.Item(0, id); !it.TheaterCopy {
		t.Fatal("backfill missed the cam")
	}
}
