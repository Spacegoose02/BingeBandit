package store

import (
	"path/filepath"
	"regexp"
	"strings"
)

// Release names mark copies recorded in a cinema: a camcorder (CAM, HDCAM),
// a telesync with the cinema's own audio (TS, HDTS, TELESYNC, PDVD) or a
// telecine (TC, HDTC, TELECINE). Radarr-style renames keep the quality
// ("Film (2026) TELESYNC"), release names have it after the year
// ("Film.2026.HDTS.x264"). Screeners are left alone: they're the studio's
// own copy and look fine.
var (
	reTheater     = regexp.MustCompile(`(?i)(?:^|[^a-z0-9])(cam|cam-?rip|hd-?cam|hq-?cam|new-?cam|ts|hd-?ts|telesync|tele-sync|pdvd|predvd(?:rip)?|tc|hd-?tc|telecine|tele-cine)(?:[^a-z0-9]|$)`)
	reTheaterYear = regexp.MustCompile(`(?:^|[^0-9])(?:19|20)\d{2}(?:[^0-9]|$)`)
)

// TheaterCopy reports whether a video file's name (or, when the name has no
// year, its folder's) says it's a theater copy. Only the part after the year
// counts, so a film called "Cam" or "TC" isn't flagged.
func TheaterCopy(path string) bool {
	name := filepath.Base(path)
	name = strings.TrimSuffix(name, filepath.Ext(name)) // ".ts" is a container, not a telesync
	if theaterTag(name) {
		return true
	}
	return theaterTag(filepath.Base(filepath.Dir(path)))
}

func theaterTag(name string) bool {
	locs := reTheaterYear.FindAllStringIndex(name, -1)
	if len(locs) == 0 {
		return false
	}
	// The last year: "2001 A Space Odyssey (1968)" has its year at the end.
	return reTheater.MatchString(name[locs[len(locs)-1][1]-1:])
}

// backfillTheater flags the files stored before media_files.theater existed.
func (s *Store) backfillTheater() error {
	rows, err := s.db.Query(`SELECT id, path FROM media_files`)
	if err != nil {
		return err
	}
	var ids []int64
	for rows.Next() {
		var id int64
		var path string
		if err := rows.Scan(&id, &path); err != nil {
			rows.Close()
			return err
		}
		if TheaterCopy(path) {
			ids = append(ids, id)
		}
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	for _, id := range ids {
		if _, err := s.db.Exec(`UPDATE media_files SET theater = 1 WHERE id = ?`, id); err != nil {
			return err
		}
	}
	return nil
}
