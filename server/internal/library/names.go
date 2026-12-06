package library

import (
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"unicode"
)

var videoExts = map[string]bool{
	".mkv": true, ".mp4": true, ".m4v": true, ".avi": true, ".mov": true, ".wmv": true, ".ts": true, ".m2ts": true,
	".webm": true, ".mpg": true, ".mpeg": true, ".flv": true, ".ogm": true, ".divx": true, ".3gp": true,
}

// Folders that hold extras, NAS metadata or system files rather than the main video.
var skipDirs = map[string]bool{
	"extras": true, "featurettes": true, "behind the scenes": true, "deleted scenes": true, "trailers": true,
	"interviews": true, "scenes": true, "shorts": true, "other": true, "samples": true, "sample": true,
	"@eadir": true, "#recycle": true, "$recycle.bin": true, "system volume information": true, ".trash": true,
}

var (
	reSample   = regexp.MustCompile(`(?i)(^|[\W_])sample([\W_]|$)`)
	reTMDBHint = regexp.MustCompile(`(?i)[\[{(]\s*tmdb(?:id)?[-=: ](\d+)\s*[\]})]`)
	reTVDBHint = regexp.MustCompile(`(?i)[\[{(]\s*tvdb(?:id)?[-=: ](\d+)\s*[\]})]`)
	reIMDbHint = regexp.MustCompile(`(?i)[\[{(]\s*imdb(?:id)?[-=: ](tt\d+)\s*[\]})]`)
	reBrackets = regexp.MustCompile(`[\[{][^\]}]*[\]}]`)
	reJunk     = regexp.MustCompile(`(?i)[\s._\-(\[](2160p|1080p|720p|576p|480p|4k|uhd|bluray|blu-ray|bdrip|brrip|web-?dl|webrip|web|hdtv|dvdrip|remux|x264|x265|h\.?264|h\.?265|hevc|avc|hdr10?|dv|atmos|truehd|dts|ddp?5\.1|aac|proper|repack|extended|unrated|imax|criterion)([\s._\-)\]]|$).*$`)
	reDigits   = regexp.MustCompile(`\d+`)
	reEpisode  = regexp.MustCompile(`(?i)s((?:19|20)\d{2}|\d{1,3})[ ._-]?e(\d{1,4})`)
	reEpisodeX = regexp.MustCompile(`(?i)(?:^|[\s._\-])(\d{1,2})x(\d{2,3})(?:[\s._\-]|$)`)
	reSeason   = regexp.MustCompile(`(?i)^(?:season|series|staffel|saison|s)[ ._-]*((?:19|20)\d{2}|\d{1,3})$`)
	reLeadNum  = regexp.MustCompile(`^(\d{1,3})(?:[\s._\-]|$)`)
	reEpWord   = regexp.MustCompile(`(?i)(?:^|[\s._\-])(special|episode|ep|part|pt)[\s._\-]*(\d{1,3})(?:[\s._\-]|$)`)
	reBareNum  = regexp.MustCompile(`(?:^|[\s._\-])(\d{3,4})(?:[\s._\-]|$)`)
	reSpaces   = regexp.MustCompile(`\s{2,}`)
)

func isVideo(name string) bool { return videoExts[strings.ToLower(filepath.Ext(name))] }

func isSample(name string) bool {
	return reSample.MatchString(strings.TrimSuffix(name, filepath.Ext(name)))
}

func skipDir(name string) bool {
	return strings.HasPrefix(name, ".") || skipDirs[strings.ToLower(name)]
}

// parseTitleYear splits "Blade.Runner.2049.2017.1080p.BluRay" into
// ("Blade Runner 2049", 2017). The last plausible year wins, as long as it
// is not the first token (so "1917 (2019)" and "2012" both work).
func parseTitleYear(name string) (title string, year int, tmdbID int64) {
	if m := reTMDBHint.FindStringSubmatch(name); m != nil {
		tmdbID, _ = strconv.ParseInt(m[1], 10, 64)
		name = strings.Replace(name, m[0], " ", 1)
	}
	name = reTVDBHint.ReplaceAllString(name, " ")
	name = reIMDbHint.ReplaceAllString(name, " ")
	cut := -1
	for _, loc := range reDigits.FindAllStringIndex(name, -1) {
		tok := name[loc[0]:loc[1]]
		if len(tok) != 4 || loc[0] == 0 {
			continue
		}
		n, _ := strconv.Atoi(tok)
		if n < 1900 || n > 2100 {
			continue
		}
		if !isSep(rune(name[loc[0]-1])) || (loc[1] < len(name) && !isSep(rune(name[loc[1]]))) {
			continue
		}
		year, cut = n, loc[0]
	}
	if cut > 0 {
		name = name[:cut]
	}
	return cleanTitle(name), year, tmdbID
}

// idHints reads TheTVDB and IMDb ids from a folder or file name, written the
// way Plex, Sonarr and Radarr do: "Show (2019) {tvdb-12345}",
// "Movie (2010) [imdbid-tt1375666]".
func idHints(name string) (tvdbID int64, imdbID string) {
	if m := reTVDBHint.FindStringSubmatch(name); m != nil {
		tvdbID, _ = strconv.ParseInt(m[1], 10, 64)
	}
	if m := reIMDbHint.FindStringSubmatch(name); m != nil {
		imdbID = strings.ToLower(m[1])
	}
	return tvdbID, imdbID
}

func isSep(r rune) bool {
	return unicode.IsSpace(r) || strings.ContainsRune("._-()[]{}", r)
}

func cleanTitle(s string) string {
	s = reBrackets.ReplaceAllString(s, " ")
	s = reJunk.ReplaceAllString(s, "")
	// Dots/underscores are word separators only in scene-style names without spaces.
	if !strings.Contains(s, " ") {
		s = strings.NewReplacer(".", " ", "_", " ").Replace(s)
	} else {
		s = strings.ReplaceAll(s, "_", " ")
	}
	s = strings.Trim(s, " -.([")
	return strings.TrimSpace(reSpaces.ReplaceAllString(s, " "))
}

// reAirDate matches date-named episodes ("Show - 2026-10-23" or, from the
// DVR, "Show - 2026-10-23 19.30").
var reAirDate = regexp.MustCompile(`(?:^|[\s._\-])((?:19|20)\d{2})[-.](\d{2})[-.](\d{2})(?:[ ._T](\d{2})[.:](\d{2}))?`)

// parseEpisode finds S01E02 / 1x02 markers. prefix is the text before the
// marker (often the show name), rest is what follows (often the episode title).
// Date-named episodes (daily shows, DVR recordings) use the year as the season
// and MMDDhhmm as the episode number, so they sort by air date. Shows that are
// numbered by year (S1929E01) keep their plain episode numbers; dateNamed
// tells the two apart.
func parseEpisode(name string) (season, episode int, prefix, rest string, ok bool) {
	for _, re := range []*regexp.Regexp{reEpisode, reEpisodeX} {
		if loc := re.FindStringSubmatchIndex(name); loc != nil {
			season, _ = strconv.Atoi(name[loc[2]:loc[3]])
			episode, _ = strconv.Atoi(name[loc[4]:loc[5]])
			return season, episode, name[:loc[0]], name[loc[1]:], true
		}
	}
	if m := reAirDate.FindStringSubmatchIndex(name); m != nil {
		num := func(i int) int {
			if m[2*i] < 0 {
				return 0
			}
			n, _ := strconv.Atoi(name[m[2*i]:m[2*i+1]])
			return n
		}
		season = num(1)
		episode = num(2)*1000000 + num(3)*10000 + num(4)*100 + num(5)
		return season, episode, name[:m[0]], name[m[1]:], true
	}
	return 0, 0, "", "", false
}

// dateNamed reports whether an episode number came from an air date
// (MMDDhhmm, always at least 1000000) rather than a year-numbered season.
func dateNamed(season, episode int) bool { return season >= 1900 && episode >= 1000000 }

// parseSeasonDir reads "Season 2", "S02", "Specials" or a year, "Season 1929",
// for shows TMDB and TheTVDB number by year (classic cartoons, long-running
// anthologies).
func parseSeasonDir(name string) (int, bool) {
	if strings.EqualFold(name, "specials") {
		return 0, true
	}
	if m := reSeason.FindStringSubmatch(strings.TrimSpace(name)); m != nil {
		n, _ := strconv.Atoi(m[1])
		return n, true
	}
	return 0, false
}

// parseLooseEpisode is the last try for a name with no S01E02, 1x02 or date
// marker. It reads "Special 4" (a special), "Ep 6", "Episode 6" and "Part 3"
// (an episode of the season folder, or of season 1 when the file sits in the
// show folder, as mini-series often do), and, inside a season folder, a bare
// number that starts with the season: "show.2216" in Season 22 is episode 16.
// season is the season folder's number when inSeason is true.
func parseLooseEpisode(name string, season int, inSeason bool) (s, e int, prefix, rest string, ok bool) {
	if m := reEpWord.FindStringSubmatchIndex(name); m != nil {
		e, _ = strconv.Atoi(name[m[4]:m[5]])
		switch {
		case inSeason:
			s = season
		case strings.EqualFold(name[m[2]:m[3]], "special"):
			s = 0
		default:
			s = 1
		}
		return s, e, name[:m[0]], name[m[5]:], true
	}
	if inSeason && season > 0 {
		sp := strconv.Itoa(season)
		for _, m := range reBareNum.FindAllStringSubmatchIndex(name, -1) {
			digits := name[m[2]:m[3]]
			if len(digits) == len(sp)+2 && strings.HasPrefix(digits, sp) {
				e, _ = strconv.Atoi(digits[len(sp):])
				if e > 0 {
					return season, e, name[:m[2]], name[m[3]:], true
				}
			}
		}
	}
	return 0, 0, "", "", false
}

func parseLeadingNumber(name string) (int, bool) {
	if m := reLeadNum.FindStringSubmatch(name); m != nil {
		n, _ := strconv.Atoi(m[1])
		return n, true
	}
	return 0, false
}

// normKey reduces a title to letters and digits for stable match keys.
func normKey(s string) string {
	var b strings.Builder
	for _, r := range strings.ToLower(s) {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			b.WriteRune(r)
		}
	}
	return b.String()
}

// plainShowKey is the match key of a show called title, from its folder or
// a loose file's name.
func plainShowKey(title string, year int) string {
	return fmt.Sprintf("show:%s:%d", normKey(title), year)
}

// folderKeys gives every show folder in the library's roots its own match
// key, by folder name. Names that differ only in punctuation or case
// ("Mickey Mouse Clubhouse" and "Mickey Mouse Clubhouse+") reduce to the same
// plain key, which made them one show. The plainest name (fewest symbols,
// then shortest) keeps the plain key, so a show already in the library stays
// the same item, and each other folder adds its name to its key. Folders with
// no such twin aren't listed and use the plain key. extra names folders
// counted as if they were there already (one about to be moved in).
func folderKeys(roots []string, extra ...string) map[string]string {
	byKey := map[string][]string{}
	seen := map[string]bool{}
	add := func(name string) {
		if seen[name] {
			return
		}
		seen[name] = true
		title, year, _ := parseTitleYear(name)
		if title == "" {
			return
		}
		k := plainShowKey(title, year)
		byKey[k] = append(byKey[k], name)
	}
	for _, root := range roots {
		entries, err := os.ReadDir(root)
		if err != nil {
			continue
		}
		for _, e := range entries {
			if e.IsDir() && !strings.HasPrefix(e.Name(), ".") {
				add(e.Name())
			}
		}
	}
	for _, name := range extra {
		add(name)
	}
	out := map[string]string{}
	for k, names := range byKey {
		if len(names) < 2 {
			continue
		}
		sort.Slice(names, func(i, j int) bool {
			a, b := names[i], names[j]
			if sa, sb := symbols(a), symbols(b); sa != sb {
				return sa < sb
			}
			if len(a) != len(b) {
				return len(a) < len(b)
			}
			return a < b
		})
		for _, n := range names[1:] {
			out[n] = k + "|" + n
		}
	}
	return out
}

// symbols counts the characters of a name other than letters, digits and spaces.
func symbols(s string) int {
	n := 0
	for _, r := range s {
		if !unicode.IsLetter(r) && !unicode.IsDigit(r) && !unicode.IsSpace(r) {
			n++
		}
	}
	return n
}

// reMoreEpisodes matches one more episode right after the S01E01 marker of a
// multi-episode file, in the ways Sonarr and scene releases write it:
// S01E01E02, S01E01-E02, S01E01-02 and S01E01.S01E02.
var reMoreEpisodes = regexp.MustCompile(`(?i)^(?:[\s._-]?e(\d{1,4})|-(\d{1,4})|[._-]?s((?:19|20)\d{2}|\d{1,3})e(\d{1,4}))`)

// maxEpisodesPerFile keeps a stray number (S01E01-1080p is caught by the
// separator check, S01E01-500 is not) from making hundreds of episodes.
const maxEpisodesPerFile = 30

// lastEpisode reads the extra episodes that follow a file's first one and
// returns the last episode number in the file (first when there are none)
// and the rest of the name after them. Gaps are filled, so S01E01-03 is
// episodes 1, 2 and 3.
func lastEpisode(season, first int, rest string) (int, string) {
	last := first
	for {
		m := reMoreEpisodes.FindStringSubmatch(rest)
		if m == nil {
			return last, rest
		}
		// The number must end there: "S01E01-1080p" is a resolution.
		if len(rest) > len(m[0]) {
			if c := rune(rest[len(m[0])]); !isSep(c) && c != 'e' && c != 'E' && c != 's' && c != 'S' {
				return last, rest
			}
		}
		num := m[1] + m[2] + m[4]
		if m[3] != "" {
			if sn, _ := strconv.Atoi(m[3]); sn != season {
				return last, rest
			}
		}
		n, _ := strconv.Atoi(num)
		if n <= last || n-first >= maxEpisodesPerFile {
			return last, rest
		}
		last, rest = n, rest[len(m[0]):]
	}
}

func episodeTitle(rest string) string {
	return cleanTitle(rest)
}
