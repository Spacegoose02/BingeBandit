package store

import (
	"database/sql"
	"encoding/json"
	"errors"
	"regexp"
	"sort"
	"strconv"
	"strings"
)

// SmartRule is what a smart playlist finds: episodes and movies in the
// chosen libraries whose title, plot, show name or (for a movie) TMDB
// keywords has one of Terms as a whole word, and none of Exclude. A term ending in * matches
// any word starting with it ("christmas*" finds "Christmastime").
type SmartRule struct {
	Terms      []string `json:"terms"`
	Exclude    []string `json:"exclude"`
	LibraryIDs []int64  `json:"libraryIds"`
	Episodes   bool     `json:"episodes"`
	Movies     bool     `json:"movies"`
}

// ErrBadRule is a smart rule that can't find anything.
var ErrBadRule = errors.New("add at least one word, one library, and episodes or movies")

// Clean trims and de-duplicates the words and libraries, and says whether
// the rule can match anything.
func (r *SmartRule) Clean() error {
	r.Terms, r.Exclude = cleanTerms(r.Terms), cleanTerms(r.Exclude)
	seen := map[int64]bool{}
	libs := []int64{}
	for _, id := range r.LibraryIDs {
		if id > 0 && !seen[id] {
			seen[id] = true
			libs = append(libs, id)
		}
	}
	r.LibraryIDs = libs
	if len(r.Terms) == 0 || len(r.LibraryIDs) == 0 || (!r.Episodes && !r.Movies) {
		return ErrBadRule
	}
	return nil
}

func cleanTerms(in []string) []string {
	out := []string{}
	for _, t := range in {
		t = strings.Join(strings.Fields(strings.ToLower(t)), " ")
		if strings.Trim(t, "*") == "" || hasFold(out, t) {
			continue
		}
		out = append(out, t)
	}
	return out
}

// termPattern matches any of terms as whole words (or word starts, for a
// trailing *), ignoring case. Nil for no terms.
func termPattern(terms []string) *regexp.Regexp {
	if len(terms) == 0 {
		return nil
	}
	alts := make([]string, len(terms))
	for i, t := range terms {
		prefix := strings.HasSuffix(t, "*")
		t = strings.TrimRight(t, "*")
		p := regexp.QuoteMeta(t)
		p = strings.ReplaceAll(p, " ", `\s+`)
		if prefix {
			p += `[\p{L}\p{N}]*`
		}
		alts[i] = p
	}
	return regexp.MustCompile(`(?i)(?:^|[^\p{L}\p{N}])(` + strings.Join(alts, "|") + `)(?:$|[^\p{L}\p{N}])`)
}

// SmartMatch is one title a rule found, and the word that found it.
type SmartMatch struct {
	ItemID int64  `json:"itemId"`
	Word   string `json:"word"`  // as written in the title or plot, e.g. "Christmas"
	Field  string `json:"field"` // title, plot, keyword, or show (the show's name)
}

// SmartMatches runs a rule as uid sees the library (0 for everything), in
// the playlist's order: by show (or movie) name, then season and episode.
func (s *Store) SmartMatches(uid int64, r SmartRule) ([]SmartMatch, error) {
	if err := r.Clean(); err != nil {
		return nil, err
	}
	include, exclude := termPattern(r.Terms), termPattern(r.Exclude)
	kinds := []string{}
	if r.Episodes {
		kinds = append(kinds, "episode")
	}
	if r.Movies {
		kinds = append(kinds, "movie")
	}
	// LIKE narrows the rows cheaply; the word match happens below.
	likes := []string{}
	args := []any{uidArg(uid)}
	for i, t := range r.Terms {
		name := "t" + strconv.Itoa(i)
		likes = append(likes, `(i.title LIKE @`+name+` ESCAPE '\' OR i.overview LIKE @`+name+` ESCAPE '\' OR i.tagline LIKE @`+name+` ESCAPE '\'
			OR i.keywords LIKE @`+name+` ESCAPE '\' OR sh.title LIKE @`+name+` ESCAPE '\')`)
		args = append(args, sql.Named(name, "%"+strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(strings.TrimRight(strings.Fields(t)[0], "*"))+"%"))
	}
	kj, _ := json.Marshal(kinds)
	lj, _ := json.Marshal(r.LibraryIDs)
	args = append(args, sql.Named("kinds", string(kj)), sql.Named("libs", string(lj)))
	rows, err := s.db.Query(`SELECT i.id, i.title, i.overview, i.tagline, i.keywords, COALESCE(sh.title, '') FROM items i
		LEFT JOIN items sh ON sh.id = i.show_id
		WHERE i.kind IN (SELECT value FROM json_each(@kinds)) AND i.library_id IN (SELECT value FROM json_each(@libs))
		AND (`+strings.Join(likes, " OR ")+`) AND `+visible+`
		ORDER BY COALESCE(sh.sort_title, i.sort_title) COLLATE NOCASE, i.show_id, COALESCE(i.season_number, 0) = 0, i.season_number, i.episode_number, i.release_date, i.id`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []SmartMatch{}
	for rows.Next() {
		var id int64
		var title, overview, tagline, kw, show string
		if err := rows.Scan(&id, &title, &overview, &tagline, &kw, &show); err != nil {
			return nil, err
		}
		var keywords []string
		json.Unmarshal([]byte(kw), &keywords)
		fields := [][2]string{{"title", title}, {"plot", overview + "\n" + tagline}, {"keyword", strings.Join(keywords, "\n")}, {"show", show}}
		if exclude != nil {
			hit := false
			for _, f := range fields {
				hit = hit || exclude.MatchString(f[1])
			}
			if hit {
				continue
			}
		}
		for _, f := range fields {
			if m := include.FindStringSubmatch(f[1]); m != nil {
				out = append(out, SmartMatch{ItemID: id, Word: m[1], Field: f[0]})
				break
			}
		}
	}
	return out, rows.Err()
}

// SmartPlaylist is a smart playlist's rule and its hand-made changes.
type SmartPlaylist struct {
	Rule     SmartRule `json:"rule"`
	Pinned   []int64   `json:"pinned"`   // added by hand
	Excluded []int64   `json:"excluded"` // taken out by hand
}

// SmartRuleOf is the playlist's rule, or nil for a plain playlist.
func (s *Store) SmartRuleOf(id int64) (*SmartRule, error) {
	var raw string
	if err := s.db.QueryRow(`SELECT rule FROM playlists WHERE id = ?`, id).Scan(&raw); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return nil, ErrNotFound
		}
		return nil, err
	}
	if raw == "" {
		return nil, nil
	}
	var r SmartRule
	if err := json.Unmarshal([]byte(raw), &r); err != nil {
		return nil, err
	}
	return &r, nil
}

// Smart returns a smart playlist's rule, pins and exclusions (nil for a
// plain playlist).
func (s *Store) Smart(id int64) (*SmartPlaylist, error) {
	r, err := s.SmartRuleOf(id)
	if err != nil || r == nil {
		return nil, err
	}
	sp := &SmartPlaylist{Rule: *r, Pinned: []int64{}, Excluded: []int64{}}
	rows, err := s.db.Query(`SELECT item_id, pinned FROM playlist_rule_items WHERE playlist_id = ? ORDER BY item_id`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var item int64
		var pinned bool
		if err := rows.Scan(&item, &pinned); err != nil {
			return nil, err
		}
		if pinned {
			sp.Pinned = append(sp.Pinned, item)
		} else {
			sp.Excluded = append(sp.Excluded, item)
		}
	}
	return sp, rows.Err()
}

// SetSmart turns a playlist into a smart one (or updates it): saves the
// rule, pins and exclusions, and rebuilds its items.
func (s *Store) SetSmart(id int64, sp SmartPlaylist) error {
	if err := sp.Rule.Clean(); err != nil {
		return err
	}
	rule, _ := json.Marshal(sp.Rule)
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`UPDATE playlists SET rule = ?, updated_at = ? WHERE id = ?`, string(rule), now(), id); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM playlist_rule_items WHERE playlist_id = ?`, id); err != nil {
		return err
	}
	excluded := map[int64]bool{}
	for _, item := range sp.Excluded {
		excluded[item] = true
		if _, err := tx.Exec(`INSERT OR IGNORE INTO playlist_rule_items (playlist_id, item_id, pinned) SELECT ?, id, 0 FROM items WHERE id = ?`, id, item); err != nil {
			return err
		}
	}
	for _, item := range sp.Pinned {
		if excluded[item] {
			continue
		}
		if _, err := tx.Exec(`INSERT OR IGNORE INTO playlist_rule_items (playlist_id, item_id, pinned) SELECT ?, id, 1 FROM items WHERE id = ?`, id, item); err != nil {
			return err
		}
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	return s.SyncSmartPlaylist(id)
}

// PinToSmart adds titles by hand to a smart playlist: they stay in it even
// when the rule doesn't find them.
func (s *Store) PinToSmart(id int64, itemIDs []int64) error {
	for _, item := range itemIDs {
		if _, err := s.db.Exec(`INSERT INTO playlist_rule_items (playlist_id, item_id, pinned) VALUES (?, ?, 1)
			ON CONFLICT (playlist_id, item_id) DO UPDATE SET pinned = 1`, id, item); err != nil {
			return err
		}
	}
	return nil
}

// ExcludeFromSmart takes a title out of a smart playlist for good, even
// when the rule finds it.
func (s *Store) ExcludeFromSmart(id, itemID int64) error {
	_, err := s.db.Exec(`INSERT INTO playlist_rule_items (playlist_id, item_id, pinned) VALUES (?, ?, 0)
		ON CONFLICT (playlist_id, item_id) DO UPDATE SET pinned = 0`, id, itemID)
	return err
}

// SyncSmartPlaylist rebuilds a smart playlist's items: what its rule finds
// as its owner sees the library, plus the pinned titles, less the excluded
// ones, in show and episode order. A plain playlist is left alone.
func (s *Store) SyncSmartPlaylist(id int64) error {
	sp, err := s.Smart(id)
	if err != nil || sp == nil {
		return err
	}
	var owner int64
	if err := s.db.QueryRow(`SELECT user_id FROM playlists WHERE id = ?`, id).Scan(&owner); err != nil {
		return err
	}
	matches, err := s.SmartMatches(owner, sp.Rule)
	if err != nil && !errors.Is(err, ErrBadRule) {
		return err
	}
	excluded := map[int64]bool{}
	for _, e := range sp.Excluded {
		excluded[e] = true
	}
	want := map[int64]bool{}
	for _, m := range matches {
		if !excluded[m.ItemID] {
			want[m.ItemID] = true
		}
	}
	for _, p := range sp.Pinned {
		want[p] = true
	}
	ids := make([]int64, 0, len(want))
	for k := range want {
		ids = append(ids, k)
	}
	sort.Slice(ids, func(a, b int) bool { return ids[a] < ids[b] })
	ij, _ := json.Marshal(ids)
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`DELETE FROM playlist_items WHERE playlist_id = ?`, id); err != nil {
		return err
	}
	if _, err := tx.Exec(`INSERT INTO playlist_items (playlist_id, item_id, position)
		SELECT ?, i.id, ROW_NUMBER() OVER (ORDER BY COALESCE(sh.sort_title, i.sort_title) COLLATE NOCASE, i.show_id,
			COALESCE(i.season_number, 0) = 0, i.season_number, i.episode_number, i.release_date, i.id) - 1
		FROM items i LEFT JOIN items sh ON sh.id = i.show_id
		WHERE i.id IN (SELECT value FROM json_each(?))`, id, string(ij)); err != nil {
		return err
	}
	return tx.Commit()
}

// SyncSmartPlaylists rebuilds the smart playlists that look at a library
// (every smart playlist for 0), after a scan found new titles in it.
func (s *Store) SyncSmartPlaylists(libraryID int64) (int, error) {
	rows, err := s.db.Query(`SELECT p.id FROM playlists p WHERE p.rule != '' AND (? = 0
		OR EXISTS (SELECT 1 FROM json_each(p.rule, '$.libraryIds') j WHERE j.value = ?))`, libraryID, libraryID)
	if err != nil {
		return 0, err
	}
	var ids []int64
	for rows.Next() {
		var id int64
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return 0, err
		}
		ids = append(ids, id)
	}
	rows.Close()
	for _, id := range ids {
		if err := s.SyncSmartPlaylist(id); err != nil {
			return 0, err
		}
	}
	return len(ids), nil
}

// MoviesNeedingKeywords are a library's movies matched on TMDB whose
// keywords haven't been fetched yet: id → TMDB id.
func (s *Store) MoviesNeedingKeywords(libraryID int64) (map[int64]int64, error) {
	rows, err := s.db.Query(`SELECT id, tmdb_id FROM items WHERE library_id = ? AND kind = 'movie' AND tmdb_id > 0 AND keywords = ''`, libraryID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[int64]int64{}
	for rows.Next() {
		var id, tmdb int64
		if err := rows.Scan(&id, &tmdb); err != nil {
			return nil, err
		}
		out[id] = tmdb
	}
	return out, rows.Err()
}

// SetKeywords saves a title's TMDB keywords.
func (s *Store) SetKeywords(id int64, keywords []string) error {
	b, _ := json.Marshal(nonNil(keywords))
	_, err := s.db.Exec(`UPDATE items SET keywords = ? WHERE id = ?`, string(b), id)
	return err
}

// SmartPreviewRow is a title a smart playlist would hold, for the builder:
// found by the rule (Word and Field say how), pinned by hand, or both.
type SmartPreviewRow struct {
	Item     *Item  `json:"item"`
	Word     string `json:"word,omitempty"`
	Field    string `json:"field,omitempty"`
	Pinned   bool   `json:"pinned,omitempty"`
	Excluded bool   `json:"excluded,omitempty"`
}

// smartPreviewMax keeps a rule with a very common word from sending the
// whole library to the browser.
const smartPreviewMax = 3000

// SmartPreview is everything the rule finds as uid sees it, plus pinned
// titles it doesn't, marked with the hand-made changes, in playlist order.
// more is set when the list was cut at smartPreviewMax.
func (s *Store) SmartPreview(uid int64, sp SmartPlaylist) (rows []SmartPreviewRow, more bool, err error) {
	matches, err := s.SmartMatches(uid, sp.Rule)
	if err != nil {
		return nil, false, err
	}
	if len(matches) > smartPreviewMax {
		matches, more = matches[:smartPreviewMax], true
	}
	pinned, excluded := map[int64]bool{}, map[int64]bool{}
	for _, p := range sp.Pinned {
		pinned[p] = true
	}
	for _, e := range sp.Excluded {
		excluded[e] = true
	}
	byID := map[int64]SmartPreviewRow{}
	ids := []int64{}
	for _, m := range matches {
		byID[m.ItemID] = SmartPreviewRow{Word: m.Word, Field: m.Field, Pinned: pinned[m.ItemID], Excluded: excluded[m.ItemID]}
		ids = append(ids, m.ItemID)
	}
	for _, p := range sp.Pinned {
		if _, ok := byID[p]; !ok && !excluded[p] {
			byID[p] = SmartPreviewRow{Pinned: true}
			ids = append(ids, p)
		}
	}
	ij, _ := json.Marshal(ids)
	items, err := s.queryItems(listSelect+` WHERE i.id IN (SELECT value FROM json_each(@ids)) AND `+visible+`
		ORDER BY COALESCE(sh.sort_title, i.sort_title) COLLATE NOCASE, i.show_id, COALESCE(i.season_number, 0) = 0,
			i.season_number, i.episode_number, i.release_date, i.id`, uidArg(uid), sql.Named("ids", string(ij)))
	if err != nil {
		return nil, false, err
	}
	rows = make([]SmartPreviewRow, 0, len(items))
	for _, it := range items {
		r := byID[it.ID]
		r.Item = it
		rows = append(rows, r)
	}
	return rows, more, nil
}
