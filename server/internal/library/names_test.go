package library

import "testing"

func TestParseTitleYear(t *testing.T) {
	cases := []struct {
		in    string
		title string
		year  int
		tmdb  int64
	}{
		{"The Matrix (1999)", "The Matrix", 1999, 0},
		{"Blade.Runner.2049.2017.1080p.BluRay.x264", "Blade Runner 2049", 2017, 0},
		{"Blade Runner 2049 (2017)", "Blade Runner 2049", 2017, 0},
		{"1917 (2019)", "1917", 2019, 0},
		{"2012", "2012", 0, 0},
		{"Mr. Nobody (2009) [1080p]", "Mr. Nobody", 2009, 0},
		{"Dune Part Two (2024) {tmdb-693134}", "Dune Part Two", 2024, 693134},
		{"Some_Movie_2010_720p", "Some Movie", 2010, 0},
		{"Arrival", "Arrival", 0, 0},
		{"Inception (2010) [imdbid-tt1375666]", "Inception", 2010, 0},
		{"The Office (US) (2005) {tvdb-73244}", "The Office (US)", 2005, 0},
	}
	for _, c := range cases {
		title, year, tmdb := parseTitleYear(c.in)
		if title != c.title || year != c.year || tmdb != c.tmdb {
			t.Errorf("parseTitleYear(%q) = %q, %d, %d; want %q, %d, %d", c.in, title, year, tmdb, c.title, c.year, c.tmdb)
		}
	}
}

func TestIDHints(t *testing.T) {
	cases := []struct {
		in   string
		tvdb int64
		imdb string
	}{
		{"The Office (US) (2005) {tvdb-73244}", 73244, ""},
		{"Inception (2010) [imdbid-tt1375666]", 0, "tt1375666"},
		{"Show {tvdbid=81189} {imdb-TT0903747}", 81189, "tt0903747"},
		{"Arrival (2016)", 0, ""},
	}
	for _, c := range cases {
		if tvdb, imdb := idHints(c.in); tvdb != c.tvdb || imdb != c.imdb {
			t.Errorf("idHints(%q) = %d, %q; want %d, %q", c.in, tvdb, imdb, c.tvdb, c.imdb)
		}
	}
}

func TestParseEpisode(t *testing.T) {
	cases := []struct {
		in      string
		s, e    int
		ok      bool
		epTitle string
	}{
		{"Breaking Bad - S01E02 - Cat's in the Bag", 1, 2, true, "Cat's in the Bag"},
		{"show.name.s02e10.720p.hdtv", 2, 10, true, ""},
		{"Show 3x07 Title Here", 3, 7, true, "Title Here"},
		{"S01E01E02 Pilot", 1, 1, true, "Pilot"},
		{"Show - S02E05-E06 - Finale", 2, 5, true, "Finale"},
		{"The Daily Show - 2026-10-23", 2026, 10230000, true, ""},
		{"Bandit News - 2026-10-23 19.30", 2026, 10231930, true, ""},
		{"Random file", 0, 0, false, ""},
		{"Looney Tunes - S1929E01 - Sinkin' in the Bathtub", 1929, 1, true, "Sinkin' in the Bathtub"},
		{"Looney.Tunes.S1940E03E04.720p", 1940, 3, true, ""},
		{"Show S2001E05 Title", 2001, 5, true, "Title"},
	}
	for _, c := range cases {
		s, e, _, rest, ok := parseEpisode(c.in)
		if s != c.s || e != c.e || ok != c.ok {
			t.Errorf("parseEpisode(%q) = %d, %d, %v; want %d, %d, %v", c.in, s, e, ok, c.s, c.e, c.ok)
		}
		if ok {
			_, rest = lastEpisode(s, e, rest)
		}
		if ok && episodeTitle(rest) != c.epTitle {
			t.Errorf("episodeTitle(%q) = %q; want %q", rest, episodeTitle(rest), c.epTitle)
		}
	}
}

func TestParseSeasonDir(t *testing.T) {
	for in, want := range map[string]int{"Season 1": 1, "season 12": 12, "S03": 3, "Specials": 0, "Series 2": 2, "Season 1929": 1929, "S1950": 1950} {
		if got, ok := parseSeasonDir(in); !ok || got != want {
			t.Errorf("parseSeasonDir(%q) = %d, %v; want %d", in, got, ok, want)
		}
	}
	if _, ok := parseSeasonDir("Extras"); ok {
		t.Error("parseSeasonDir(Extras) should fail")
	}
}

func TestLastEpisode(t *testing.T) {
	cases := []struct {
		in   string
		last int
		rest string
	}{
		{"Show - S01E01E02 - Pilot", 2, " - Pilot"},
		{"Show S01E01E02E03", 3, ""},
		{"Show.S01E01-E02.720p", 2, ".720p"},
		{"Show.S01E01-03.HDTV", 3, ".HDTV"},
		{"Show.S01E01.S01E02.HDTV", 2, ".HDTV"},
		{"Show.S01E01.S02E02", 1, ".S02E02"}, // another season: not this file's
		{"Show.S01E01-1080p", 1, "-1080p"},   // a resolution, not an episode
		{"Show - S01E01 - Episode 2", 1, " - Episode 2"},
		{"Show - S01E01 - 24 Hours", 1, " - 24 Hours"},
		{"Show.S01E05E04", 5, "E04"},     // backwards: ignored
		{"Show.S01E01-E500", 1, "-E500"}, // too many
	}
	for _, c := range cases {
		s, e, _, rest, ok := parseEpisode(c.in)
		if !ok {
			t.Fatalf("parseEpisode(%q) failed", c.in)
		}
		last, r := lastEpisode(s, e, rest)
		if last != c.last || r != c.rest {
			t.Errorf("lastEpisode(%q) = %d, %q; want %d, %q", c.in, last, r, c.last, c.rest)
		}
	}
}

func TestParseLooseEpisode(t *testing.T) {
	cases := []struct {
		in       string
		season   int
		inSeason bool
		s, e     int
		ok       bool
		epTitle  string
	}{
		{"ridiculousness.2216.720p-yestv", 22, true, 22, 16, true, ""},
		{"South Park - Special 41 - Six Days to Air The Making of South Park", 0, true, 0, 41, true, "Six Days to Air The Making of South Park"},
		{"Teen Mom 2 - Special 6 - Season 2 Unseen Moments", 0, true, 0, 6, true, "Season 2 Unseen Moments"},
		{"Ep 6 - This episode has been removed - Season 5 - TruBlu", 5, true, 5, 6, true, "This episode has been removed - Season 5 - TruBlu"},
		{"The.Night.Of.Part1.1080p.BluRay.x264-DEPTH-Obfuscated", 0, false, 1, 1, true, ""},
		{"The.Night.Of.Part8.1080p.BluRay.x265.HEVC.6CH-MRN", 0, false, 1, 8, true, ""},
		{"To Catch a Predator - Ep04 HD Watch", 0, false, 1, 4, true, "HD Watch"},
		{"To Catch a Predator - Special 5 - Predator Raw - The Unseen Tapes 4", 0, false, 0, 5, true, "Predator Raw - The Unseen Tapes 4"},
		{"show.2216.720p", 21, true, 0, 0, false, ""},
		{"Show 720p", 7, true, 0, 0, false, ""},
		{"Hammy's Boomerang Adventure (2006)", 0, false, 0, 0, false, ""},
	}
	for _, c := range cases {
		s, e, _, rest, ok := parseLooseEpisode(c.in, c.season, c.inSeason)
		if s != c.s || e != c.e || ok != c.ok {
			t.Errorf("parseLooseEpisode(%q) = %d, %d, %v; want %d, %d, %v", c.in, s, e, ok, c.s, c.e, c.ok)
			continue
		}
		if ok && episodeTitle(rest) != c.epTitle {
			t.Errorf("episodeTitle(%q) = %q; want %q", rest, episodeTitle(rest), c.epTitle)
		}
	}
}
