package metadata

import (
	"context"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

// A show's page on ThePosterDB only lists each set's main poster. The season
// posters live on the set pages, captioned like "Show (1990) - Season 4", so a
// season search opens the show's sets and keeps the posters for that season.

// maxSeasonSets caps how many of a show's sets a season search opens.
const maxSeasonSets = 8

var (
	reNonAlnum    = regexp.MustCompile(`[^a-z0-9]+`)
	reSeasonLabel = regexp.MustCompile(`(?i)[\s\-–—:,]+(?:season\s*0*(\d+)|(specials?))\s*$`)
)

// normTitle lowercases a title, spells out "&" and keeps only letters and digits.
func normTitle(s string) string {
	s = strings.ReplaceAll(strings.ToLower(s), "&", " and ")
	return strings.TrimSpace(reNonAlnum.ReplaceAllString(s, " "))
}

// splitYear takes "Show (1990)" apart into "Show" and "1990".
func splitYear(s string) (string, string) {
	if loc := reYear.FindStringSubmatchIndex(s); loc != nil {
		return strings.TrimSpace(s[:loc[0]] + s[loc[1]:]), s[loc[2]:loc[3]]
	}
	return strings.TrimSpace(s), ""
}

// IsSeasonPoster reports whether a poster's caption names the given season
// (0 is Specials) of the show titled show, e.g. "Show (1990) - Season 4".
func IsSeasonPoster(caption, show string, season int) bool {
	name, year := splitYear(show)
	// The season label ends the caption; before it are the show's name and year.
	loc := reSeasonLabel.FindStringSubmatchIndex(caption)
	if loc == nil {
		return false
	}
	m := make([]string, 3)
	for g := 1; g < 3; g++ {
		if loc[2*g] >= 0 {
			m[g] = caption[loc[2*g]:loc[2*g+1]]
		}
	}
	i := loc[0]
	if m[2] != "" {
		if season != 0 {
			return false
		}
	} else if n, _ := strconv.Atoi(m[1]); n != season {
		return false
	}
	cname, cyear := splitYear(caption[:i])
	if year != "" && cyear != "" && year != cyear {
		return false
	}
	return normTitle(cname) == normTitle(name)
}

// SeasonFirst moves the posters for a season of show to the front of each
// title's list, so a pasted set link shows that season first.
func SeasonFirst(titles []TPDbTitle, show string, season int) {
	for i := range titles {
		var match, rest []TPDbPoster
		for _, p := range titles[i].Posters {
			if IsSeasonPoster(p.Title, show, season) {
				match = append(match, p)
			} else {
				rest = append(rest, p)
			}
		}
		if match != nil {
			titles[i].Posters = append(match, rest...)
		}
	}
}

func seasonLabel(season int) string {
	if season == 0 {
		return "Specials"
	}
	return fmt.Sprintf("Season %d", season)
}

// SearchSeason finds a show on ThePosterDB and returns the posters for one of
// its seasons from the show's sets, followed by the show's own posters.
func (t *TPDb) SearchSeason(ctx context.Context, query string, year, season int) ([]TPDbTitle, error) {
	query = strings.TrimSpace(query)
	if query == "" {
		return nil, errors.New("enter a title to search for")
	}
	key := fmt.Sprintf("season|%d|%d|%s", year, season, strings.ToLower(query))
	t.mu.Lock()
	if c, ok := t.cache[key]; ok && time.Since(c.at) < time.Hour {
		t.mu.Unlock()
		return c.res, nil
	}
	t.mu.Unlock()

	shows, err := t.search(ctx, "show", query, year, 1) // only the best match's sets are opened
	if err != nil || len(shows) == 0 {
		return shows, err
	}
	show := shows[0] // the year-matched title when there is one
	name := show.Title

	var sets []int64
	seen := map[int64]bool{}
	for _, p := range show.Posters {
		if p.Set != 0 && !seen[p.Set] && len(sets) < maxSeasonSets {
			seen[p.Set] = true
			sets = append(sets, p.Set)
		}
	}
	found := make([][]TPDbPoster, len(sets))
	var wg sync.WaitGroup
	sem := make(chan struct{}, 4) // gentle on their site
	for i, id := range sets {
		wg.Add(1)
		go func() {
			defer wg.Done()
			sem <- struct{}{}
			defer func() { <-sem }()
			page, err := t.get(ctx, fmt.Sprintf("%s/set/%d", t.base, id))
			if err != nil {
				return // one set failing shouldn't hide the others
			}
			for _, p := range t.parsePosters(page) {
				if IsSeasonPoster(p.Title, name, season) {
					found[i] = append(found[i], p)
				}
			}
		}()
	}
	wg.Wait()

	posters := []TPDbPoster{}
	got := map[int64]bool{}
	for _, ps := range found {
		for _, p := range ps {
			if !got[p.ID] {
				got[p.ID] = true
				posters = append(posters, p)
			}
		}
	}
	res := []TPDbTitle{{ID: show.ID, Title: fmt.Sprintf("%s - %s", name, seasonLabel(season)), URL: show.URL, Posters: posters}, show}
	t.mu.Lock()
	if len(t.cache) > 200 {
		t.cache = map[string]tpdbCached{}
	}
	t.cache[key] = tpdbCached{time.Now(), res}
	t.mu.Unlock()
	return res, nil
}
