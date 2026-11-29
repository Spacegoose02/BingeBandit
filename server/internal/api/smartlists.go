package api

import (
	"errors"
	"net/http"

	"bingebandit/internal/store"
)

// checkSmartRule cleans a smart playlist's rule and makes sure its owner
// may see every library it looks in (movie and TV libraries only).
func (s *Server) checkSmartRule(w http.ResponseWriter, u *store.User, r *store.SmartRule) bool {
	if err := r.Clean(); err != nil {
		writeErr(w, http.StatusBadRequest, err.Error())
		return false
	}
	for _, id := range r.LibraryIDs {
		lib, err := s.Store.Library(id)
		if err != nil || !store.IsVideoLibrary(lib.Kind) || !s.Store.CanSeeLibrary(u, id) {
			writeErr(w, http.StatusBadRequest, "pick movie or TV libraries you can see")
			return false
		}
	}
	return true
}

// checkSmartItems keeps only pinned and excluded titles the user can see,
// with shows and seasons turned into their episodes.
func (s *Server) checkSmartItems(uid int64, sp *store.SmartPlaylist) error {
	var err error
	if sp.Pinned, err = s.playableIDs(uid, sp.Pinned); err != nil {
		return err
	}
	if sp.Excluded, err = s.playableIDs(uid, sp.Excluded); err != nil {
		return err
	}
	if sp.Pinned == nil {
		sp.Pinned = []int64{}
	}
	if sp.Excluded == nil {
		sp.Excluded = []int64{}
	}
	return nil
}

// smartPreview runs a rule without saving it, for the builder:
// POST /api/playlists/smart/preview {rule, pinned, excluded}.
func (s *Server) smartPreview(w http.ResponseWriter, r *http.Request) {
	var sp store.SmartPlaylist
	if err := readJSON(r, &sp); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid body")
		return
	}
	u := currentUser(r)
	if !s.checkSmartRule(w, u, &sp.Rule) {
		return
	}
	rows, more, err := s.Store.SmartPreview(u.ID, sp)
	if err != nil {
		writeStoreErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"rows": rows, "more": more})
}

// smartPlaylist is a smart playlist's rule, pins and exclusions, for editing.
func (s *Server) smartPlaylist(w http.ResponseWriter, r *http.Request) {
	p := s.ownPlaylist(w, r)
	if p == nil {
		return
	}
	sp, err := s.Store.Smart(p.ID)
	if err != nil {
		writeStoreErr(w, err)
		return
	}
	if sp == nil {
		writeErr(w, http.StatusNotFound, "not a smart playlist")
		return
	}
	writeJSON(w, http.StatusOK, sp)
}

// saveSmartPlaylist sets a playlist's rule, pins and exclusions and refills
// it: PUT /api/playlists/{id}/smart. A plain playlist's titles become its pins.
func (s *Server) saveSmartPlaylist(w http.ResponseWriter, r *http.Request) {
	p := s.ownPlaylist(w, r)
	if p == nil {
		return
	}
	var sp store.SmartPlaylist
	if err := readJSON(r, &sp); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid body")
		return
	}
	u := currentUser(r)
	if !s.checkSmartRule(w, u, &sp.Rule) {
		return
	}
	if err := s.checkSmartItems(u.ID, &sp); err != nil {
		writeStoreErr(w, err)
		return
	}
	if err := s.Store.SetSmart(p.ID, sp); err != nil {
		if errors.Is(err, store.ErrBadRule) {
			writeErr(w, http.StatusBadRequest, err.Error())
			return
		}
		writeStoreErr(w, err)
		return
	}
	p, _ = s.Store.Playlist(u.ID, p.ID)
	writeJSON(w, http.StatusOK, p)
}
