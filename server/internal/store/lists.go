package store

import (
	"database/sql"
	"encoding/json"
	"errors"
	"strconv"
	"strings"
)

func (s *Store) AddToWatchlist(uid, itemID int64) error {
	_, err := s.db.Exec(`INSERT OR IGNORE INTO watchlist (user_id, item_id, added_at) VALUES (?, ?, ?)`, uid, itemID, now())
	return err
}

func (s *Store) RemoveFromWatchlist(uid, itemID int64) error {
	_, err := s.db.Exec(`DELETE FROM watchlist WHERE user_id = ? AND item_id = ?`, uid, itemID)
	return err
}

// Watchlist lists the user's watchlist, newest additions first.
func (s *Store) Watchlist(uid int64) ([]*Item, error) {
	return s.queryItems(itemSelect+` JOIN watchlist wl2 ON wl2.item_id = i.id AND wl2.user_id = @uid
		WHERE `+visible+` ORDER BY wl2.added_at DESC`, uidArg(uid))
}

func (s *Store) AddFavorite(uid, itemID int64) error {
	_, err := s.db.Exec(`INSERT OR IGNORE INTO favorites (user_id, item_id, added_at) VALUES (?, ?, ?)`, uid, itemID, now())
	return err
}

func (s *Store) RemoveFavorite(uid, itemID int64) error {
	_, err := s.db.Exec(`DELETE FROM favorites WHERE user_id = ? AND item_id = ?`, uid, itemID)
	return err
}

// Favorites lists the user's favorite movies, shows and episodes, newest
// additions first.
func (s *Store) Favorites(uid int64) ([]*Item, error) {
	return s.queryItems(itemSelect+` JOIN favorites fv2 ON fv2.item_id = i.id AND fv2.user_id = @uid
		WHERE `+visible+` ORDER BY fv2.added_at DESC`, uidArg(uid))
}

type Playlist struct {
	ID        int64   `json:"id"`
	UserID    int64   `json:"userId"`
	Name      string  `json:"name"`
	ItemCount int     `json:"itemCount"`
	Duration  float64 `json:"duration"` // seconds
	Poster    string  `json:"poster,omitempty"`
	CreatedAt int64   `json:"createdAt"`
	UpdatedAt int64   `json:"updatedAt"`
	// Owner names who made a playlist shared with the viewer; empty for their own.
	Owner string `json:"owner,omitempty"`
	// Shares is how many people the owner shared it with.
	Shares int `json:"shares"`
	// Smart is set for a smart playlist, which fills itself from a rule.
	Smart bool `json:"smart,omitempty"`
}

const playlistSelect = `SELECT p.id, p.user_id, p.name, p.created_at, p.updated_at, p.rule != '',
	(SELECT COUNT(*) FROM playlist_items pi WHERE pi.playlist_id = p.id),
	(SELECT COALESCE(SUM((SELECT MAX(f.duration) FROM media_files f WHERE f.item_id = pi.item_id)), 0)
		FROM playlist_items pi WHERE pi.playlist_id = p.id),
	COALESCE((SELECT COALESCE(NULLIF(sh.poster, ''), it.poster) FROM playlist_items pi
		JOIN items it ON it.id = pi.item_id LEFT JOIN items sh ON sh.id = it.show_id
		WHERE pi.playlist_id = p.id ORDER BY pi.position LIMIT 1), ''),
	(SELECT COUNT(*) FROM playlist_shares ps WHERE ps.playlist_id = p.id),
	COALESCE((SELECT CASE WHEN o.profile_name != '' THEN o.profile_name ELSE o.username END FROM users o WHERE o.id = p.user_id), '')
FROM playlists p`

func scanPlaylist(r interface{ Scan(...any) error }) (*Playlist, error) {
	var p Playlist
	err := r.Scan(&p.ID, &p.UserID, &p.Name, &p.CreatedAt, &p.UpdatedAt, &p.Smart, &p.ItemCount, &p.Duration, &p.Poster, &p.Shares, &p.Owner)
	if errors.Is(err, sql.ErrNoRows) {
		return nil, ErrNotFound
	}
	p.Poster = ImageURL(p.Poster)
	return &p, err
}

func (s *Store) Playlists(uid int64) ([]*Playlist, error) {
	lists, err := s.queryPlaylists(playlistSelect+` WHERE p.user_id = ? ORDER BY p.updated_at DESC`, uid)
	for _, p := range lists {
		p.Owner = ""
	}
	return lists, err
}

// SharedPlaylists lists other people's playlists shared with uid.
func (s *Store) SharedPlaylists(uid int64) ([]*Playlist, error) {
	return s.queryPlaylists(playlistSelect+` JOIN playlist_shares ps2 ON ps2.playlist_id = p.id AND ps2.user_id = ?
		ORDER BY p.updated_at DESC`, uid)
}

func (s *Store) queryPlaylists(q string, args ...any) ([]*Playlist, error) {
	rows, err := s.db.Query(q, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []*Playlist{}
	for rows.Next() {
		p, err := scanPlaylist(rows)
		if err != nil {
			return nil, err
		}
		out = append(out, p)
	}
	return out, rows.Err()
}

// Playlist returns a playlist only if uid owns it.
func (s *Store) Playlist(uid, id int64) (*Playlist, error) {
	p, err := scanPlaylist(s.db.QueryRow(playlistSelect+` WHERE p.id = ? AND p.user_id = ?`, id, uid))
	if err == nil {
		p.Owner = ""
	}
	return p, err
}

// ViewPlaylist returns a playlist uid owns or that was shared with them.
func (s *Store) ViewPlaylist(uid, id int64) (*Playlist, error) {
	p, err := scanPlaylist(s.db.QueryRow(playlistSelect+` WHERE p.id = ? AND (p.user_id = ?
		OR EXISTS (SELECT 1 FROM playlist_shares ps2 WHERE ps2.playlist_id = p.id AND ps2.user_id = ?))`, id, uid, uid))
	if err == nil && p.UserID == uid {
		p.Owner = ""
	}
	return p, err
}

// PlaylistShares lists who a playlist is shared with.
func (s *Store) PlaylistShares(id int64) ([]int64, error) {
	rows, err := s.db.Query(`SELECT user_id FROM playlist_shares WHERE playlist_id = ? ORDER BY user_id`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []int64{}
	for rows.Next() {
		var n int64
		if err := rows.Scan(&n); err != nil {
			return nil, err
		}
		out = append(out, n)
	}
	return out, rows.Err()
}

// SetPlaylistShares replaces who a playlist is shared with.
func (s *Store) SetPlaylistShares(id int64, userIDs []int64) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`DELETE FROM playlist_shares WHERE playlist_id = ?`, id); err != nil {
		return err
	}
	for _, u := range userIDs {
		if _, err := tx.Exec(`INSERT OR IGNORE INTO playlist_shares (playlist_id, user_id) VALUES (?, ?)`, id, u); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func (s *Store) CreatePlaylist(uid int64, name string) (*Playlist, error) {
	t := now()
	res, err := s.db.Exec(`INSERT INTO playlists (user_id, name, created_at, updated_at) VALUES (?, ?, ?, ?)`, uid, name, t, t)
	if err != nil {
		return nil, err
	}
	id, _ := res.LastInsertId()
	return s.Playlist(uid, id)
}

func (s *Store) RenamePlaylist(id int64, name string) error {
	_, err := s.db.Exec(`UPDATE playlists SET name = ?, updated_at = ? WHERE id = ?`, name, now(), id)
	return err
}

func (s *Store) DeletePlaylist(id int64) error {
	_, err := s.db.Exec(`DELETE FROM playlists WHERE id = ?`, id)
	return err
}

func (s *Store) PlaylistItems(uid, id int64) ([]*Item, error) {
	return s.queryItems(itemSelect+` JOIN playlist_items pi ON pi.item_id = i.id AND pi.playlist_id = @p
		WHERE `+visible+` ORDER BY pi.position`, uidArg(uid), sql.Named("p", id))
}

// AddToPlaylist appends items, skipping ones already in the playlist.
func (s *Store) AddToPlaylist(id int64, itemIDs []int64) (int, error) {
	tx, err := s.db.Begin()
	if err != nil {
		return 0, err
	}
	defer tx.Rollback()
	var pos int
	tx.QueryRow(`SELECT COALESCE(MAX(position), -1) + 1 FROM playlist_items WHERE playlist_id = ?`, id).Scan(&pos)
	added := 0
	for _, item := range itemIDs {
		res, err := tx.Exec(`INSERT OR IGNORE INTO playlist_items (playlist_id, item_id, position) VALUES (?, ?, ?)`, id, item, pos)
		if err != nil {
			return 0, err
		}
		if n, _ := res.RowsAffected(); n > 0 {
			added++
			pos++
		}
	}
	if _, err := tx.Exec(`UPDATE playlists SET updated_at = ? WHERE id = ?`, now(), id); err != nil {
		return 0, err
	}
	return added, tx.Commit()
}

func (s *Store) RemoveFromPlaylist(id, itemID int64) error {
	_, err := s.db.Exec(`DELETE FROM playlist_items WHERE playlist_id = ? AND item_id = ?`, id, itemID)
	return err
}

// ReorderPlaylist sets positions from the given order; items not listed keep
// their relative order after the listed ones.
func (s *Store) ReorderPlaylist(id int64, itemIDs []int64) error {
	tx, err := s.db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if _, err := tx.Exec(`UPDATE playlist_items SET position = position + 1000000 WHERE playlist_id = ?`, id); err != nil {
		return err
	}
	for i, item := range itemIDs {
		if _, err := tx.Exec(`UPDATE playlist_items SET position = ? WHERE playlist_id = ? AND item_id = ?`, i, id, item); err != nil {
			return err
		}
	}
	if _, err := tx.Exec(`UPDATE playlists SET updated_at = ? WHERE id = ?`, now(), id); err != nil {
		return err
	}
	return tx.Commit()
}

// PlaylistNext is the item after itemID in the playlist, for continuous play.
func (s *Store) PlaylistNext(uid, id, itemID int64) (*Item, error) {
	return scanItem(s.db.QueryRow(itemSelect+` JOIN playlist_items pi ON pi.item_id = i.id AND pi.playlist_id = @p
		WHERE `+visible+` AND pi.position > (SELECT position FROM playlist_items WHERE playlist_id = @p AND item_id = @cur)
		ORDER BY pi.position LIMIT 1`, uidArg(uid), sql.Named("p", id), sql.Named("cur", itemID)))
}

// HideFromContinue takes a title off the user's Continue Watching row until
// they play it again. key is the row's key for it (api.cwKey).
func (s *Store) HideFromContinue(uid int64, key string) error {
	_, err := s.db.Exec(`INSERT INTO continue_hidden (user_id, key, hidden_at) VALUES (?, ?, ?)
		ON CONFLICT (user_id, key) DO UPDATE SET hidden_at = excluded.hidden_at`, uid, key, now())
	return err
}

// ContinueItemKey is Continue Watching's key for a movie (or any title that
// isn't an episode): the item itself.
func ContinueItemKey(id int64) string { return "item:" + strconv.FormatInt(id, 10) }

// ContinueShowKey is Continue Watching's key for a show: its name, so copies
// in different libraries (Kids TV and TV) count once, or its id when unnamed.
func ContinueShowKey(title string, showID int64) string {
	if t := strings.ToLower(strings.TrimSpace(title)); t != "" {
		return "show:" + t
	}
	return "show:" + strconv.FormatInt(showID, 10)
}

// continueHiddenIDs are the movies and shows in libs the user took off
// Continue Watching, as JSON [[id, hidden_at], ...] for json_each, so a
// library's Continue Watching row leaves out the same titles Home does.
func (s *Store) continueHiddenIDs(uid int64, libs string) (string, error) {
	hidden, err := s.ContinueHidden(uid)
	if err != nil {
		return "", err
	}
	out := [][2]int64{}
	shows := false
	for k, at := range hidden {
		if id, ok := strings.CutPrefix(k, "item:"); ok {
			if n, err := strconv.ParseInt(id, 10, 64); err == nil {
				out = append(out, [2]int64{n, at})
			}
		} else if strings.HasPrefix(k, "show:") {
			shows = true
		}
	}
	if shows {
		rows, err := s.db.Query(`SELECT id, title FROM items WHERE kind = 'show' AND library_id IN (SELECT value FROM json_each(?))`, libs)
		if err != nil {
			return "", err
		}
		defer rows.Close()
		for rows.Next() {
			var id int64
			var title string
			if err := rows.Scan(&id, &title); err != nil {
				return "", err
			}
			if at, ok := hidden[ContinueShowKey(title, id)]; ok {
				out = append(out, [2]int64{id, at})
			}
		}
		if err := rows.Err(); err != nil {
			return "", err
		}
	}
	b, err := json.Marshal(out)
	return string(b), err
}

// ContinueHidden is when the user took each title off Continue Watching.
func (s *Store) ContinueHidden(uid int64) (map[string]int64, error) {
	rows, err := s.db.Query(`SELECT key, hidden_at FROM continue_hidden WHERE user_id = ?`, uid)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]int64{}
	for rows.Next() {
		var k string
		var at int64
		if err := rows.Scan(&k, &at); err != nil {
			return nil, err
		}
		out[k] = at
	}
	return out, rows.Err()
}
