package api

import (
	"context"
	"errors"
	"log"
	"net/http"
	"net/url"
	"path/filepath"
	"slices"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"

	"bingebandit/internal/media"
	"bingebandit/internal/overlay"
	"bingebandit/internal/store"
)

type homeRow struct {
	ID           string        `json:"id"`
	Title        string        `json:"title"`
	Items        []*store.Item `json:"items"`
	CollectionID int64         `json:"collectionId,omitempty"`
	LibraryID    int64         `json:"libraryId,omitempty"`
	SeeAll       string        `json:"seeAll,omitempty"` // see libRow
}

// quality is a title's best picture and sound, for the apps' "4K · Dolby
// Vision · Atmos" badges: resolution 4k|1080|720|sd, range dv|hdr10|hlg|hdr
// (SDR is left out), audio atmos|dtsx|truehd|dtshd|7.1|5.1.
type quality struct {
	Resolution string `json:"resolution,omitempty"`
	Range      string `json:"range,omitempty"`
	Audio      string `json:"audio,omitempty"`
}

func qualityOf(f overlay.Facts) *quality {
	q := quality{Resolution: f.Resolution, Range: f.Range, Audio: f.Audio}
	if q.Range == "sdr" {
		q.Range = ""
	}
	if q == (quality{}) {
		return nil
	}
	return &q
}

func (s *Server) home(w http.ResponseWriter, r *http.Request) {
	uid := currentUser(r).ID
	cw, err := s.continueWatching(uid, 20)
	if err != nil {
		writeStoreErr(w, err)
		return
	}
	rows := []homeRow{}
	add := func(id, title string, items []*store.Item, err error) {
		if err == nil && len(items) > 0 {
			rows = append(rows, homeRow{ID: id, Title: title, Items: items})
		}
	}
	if wl, err := s.Store.Watchlist(uid); err == nil {
		toWatch := []*store.Item{}
		for _, it := range wl {
			if (it.Kind == "movie" && !it.Watch.Watched) || (it.Kind == "show" && it.UnwatchedCount > 0) {
				toWatch = append(toWatch, it)
			}
		}
		add("watchlist", "On Your Watchlist", toWatch, nil)
	}
	// Favorites get a row once the person pins them, like the tab.
	if p, err := s.Store.UserPrefs(uid); err == nil && slices.Contains(p.PinnedTabs, "favorites") {
		favs, err := s.Store.Favorites(uid)
		if len(favs) > 40 {
			favs = favs[:40]
		}
		add("favorites", "Your Favorites", favs, err)
	}
	recommended, recommendedBy := s.recommendedRow(uid)
	add("recommended", "Recommended for You", recommended, nil)
	rows = append(rows, s.becauseRows(r.Context(), uid)...)
	rows = append(rows, s.mediaHomeRows(r, uid)...)
	libRows := s.homeLibraryRows(currentUser(r))
	for _, lr := range libRows {
		rows = append(rows, homeRow{ID: lr.ID, Title: lr.Title, Items: lr.Items, CollectionID: lr.CollectionID, LibraryID: lr.LibraryID, SeeAll: lr.SeeAll})
	}

	// Hero carousel: the newest titles that have artwork to show off.
	hero := []*store.Item{}
	disliked := s.Store.Disliked(uid)
	for _, lr := range libRows {
		if strings.HasSuffix(lr.ID, "-recent") {
			for _, it := range lr.Items {
				if it.Backdrop != "" && !disliked[it.ID] {
					hero = append(hero, it)
				}
			}
		}
	}
	sort.SliceStable(hero, func(i, j int) bool { return hero[i].AddedAt > hero[j].AddedAt })
	if len(hero) > 6 {
		hero = hero[:6]
	}

	writeJSON(w, http.StatusOK, map[string]any{"hero": hero, "continueWatching": cw, "rows": rows, "recommendedBy": recommendedBy})
}

// continueWatching merges in-progress items with the next episode of shows
// the user recently finished an episode of (Plex's "On Deck"). A show stays
// on the row after its last episode, so a rewatched show doesn't vanish.
func (s *Server) continueWatching(uid int64, limit int) ([]*store.Item, error) {
	inProgress, err := s.Store.InProgress(uid, limit*2) // room for the repeats dropped below
	if err != nil {
		return nil, err
	}
	activeShows := map[string]bool{}
	for _, it := range inProgress {
		if it.ShowID != 0 {
			activeShows[cwKey(it)] = true
		}
	}
	finished, err := s.Store.RecentlyFinishedShows(uid, limit)
	if err != nil {
		return nil, err
	}
	type entry struct {
		item *store.Item
		at   int64
	}
	var all []entry
	for _, it := range inProgress {
		all = append(all, entry{it, it.Watch.UpdatedAt})
	}
	for _, p := range finished {
		next, err := s.Store.UpNext(uid, p.ShowID, p.Season, p.Episode)
		// Nothing after it (the finale, or a kid picking episodes out of
		// order): keep the show with an episode they skipped, or else the
		// one they just finished, so it doesn't drop off the row.
		if errors.Is(err, store.ErrNotFound) {
			next, err = s.Store.FirstUnwatchedEpisode(uid, p.ShowID)
		}
		if errors.Is(err, store.ErrNotFound) {
			next, err = s.Store.Item(uid, p.ItemID)
		}
		if errors.Is(err, store.ErrNotFound) {
			continue
		}
		if err != nil {
			return nil, err
		}
		if activeShows[cwKey(next)] {
			continue
		}
		all = append(all, entry{next, p.UpdatedAt})
	}
	hidden, err := s.Store.ContinueHidden(uid)
	if err != nil {
		return nil, err
	}
	sort.SliceStable(all, func(i, j int) bool { return all[i].at > all[j].at })
	// One card per show: two started episodes, or the same show in two
	// libraries (Kids TV and TV, say), show only the latest.
	out := []*store.Item{}
	seen := map[string]bool{}
	for _, e := range all {
		if len(out) == limit {
			break
		}
		k := cwKey(e.item)
		if seen[k] {
			continue
		}
		seen[k] = true
		// Taken off the row, and not played since.
		if at, ok := hidden[k]; ok && e.at <= at {
			continue
		}
		out = append(out, e.item)
	}
	return out, nil
}

// cwKey is what Continue Watching shows one card for: an episode's show
// (by name, so copies in different libraries count once), or the title.
func cwKey(it *store.Item) string {
	if it.Kind == "episode" {
		return store.ContinueShowKey(it.ShowTitle, it.ShowID)
	}
	return store.ContinueItemKey(it.ID)
}

// hideFromContinue takes a movie or a show (by any of its episodes) off the
// user's Continue Watching row. Playing it again brings it back.
func (s *Server) hideFromContinue(w http.ResponseWriter, r *http.Request) {
	id, ok := idParam(r, "id")
	if !ok {
		writeErr(w, http.StatusBadRequest, "bad id")
		return
	}
	uid := currentUser(r).ID
	it, err := s.Store.Item(uid, id)
	if err != nil {
		writeStoreErr(w, err)
		return
	}
	var key string
	switch it.Kind {
	case "movie", "episode":
		key = cwKey(it)
	case "show":
		key = store.ContinueShowKey(it.Title, it.ID)
	default:
		writeErr(w, http.StatusBadRequest, "only movies and shows are on Continue Watching")
		return
	}
	if err := s.Store.HideFromContinue(uid, key); err != nil {
		writeStoreErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) libraries(w http.ResponseWriter, r *http.Request) {
	libs, err := s.Store.Libraries()
	if err != nil {
		writeStoreErr(w, err)
		return
	}
	u := currentUser(r)
	visible := libs[:0]
	for _, l := range libs {
		if !seesLibraryKind(r, l.Kind) {
			continue // music, audiobooks or photos, for an app that can't show them
		}
		if u.IsAdmin {
			visible = append(visible, l)
		} else if s.Store.CanSeeLibrary(u, l.ID) {
			l.Paths = nil
			visible = append(visible, l)
		}
	}
	libs = visible
	if err := s.Store.PinLibraries(u.ID, libs); err != nil {
		writeStoreErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, libs)
}

// pins says whether the user has picked what to pin yet, so apps can ask
// once after the first sign-in.
func (s *Server) pins(w http.ResponseWriter, r *http.Request) {
	chosen, err := s.Store.PinsChosen(currentUser(r).ID)
	if err != nil {
		writeStoreErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]bool{"chosen": chosen})
}

// setPins saves the user's sidebar: every library in order, pinned or not.
func (s *Server) setPins(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Libraries []store.LibraryPin `json:"libraries"`
	}
	if err := readJSON(r, &body); err != nil {
		writeErr(w, http.StatusBadRequest, "invalid body")
		return
	}
	u := currentUser(r)
	pins := body.Libraries[:0]
	for _, p := range body.Libraries {
		if s.Store.CanSeeLibrary(u, p.ID) {
			pins = append(pins, p)
		}
	}
	if err := s.Store.SetLibraryPins(u.ID, pins); err != nil {
		writeStoreErr(w, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) libraryItems(w http.ResponseWriter, r *http.Request) {
	id, ok := idParam(r, "id")
	if !ok {
		writeErr(w, http.StatusBadRequest, "bad id")
		return
	}
	lib, err := s.Store.Library(id)
	if err == nil && (!s.Store.CanSeeLibrary(currentUser(r), id) || !seesLibraryKind(r, lib.Kind)) {
		err = store.ErrNotFound
	}
	if err != nil {
		writeStoreErr(w, err)
		return
	}
	q := r.URL.Query()
	offset, _ := strconv.Atoi(q.Get("offset"))
	limit, _ := strconv.Atoi(q.Get("limit"))
	if limit <= 0 || limit > 500 {
		limit = 100
	}
	// The first page also carries the library's collections. Each follows its
	// own Collection Mode, or the library's: "show" lists the collection and
	// its titles, "hide" only the titles, "collapse" only the collection.
	mode := func(c *store.Collection) string {
		if c.Mode != "" {
			return c.Mode
		}
		return lib.CollectionMode
	}
	all, hide, err := s.Store.LibraryCollectionsHiding(id, func(c *store.Collection) bool { return mode(c) == "collapse" })
	if err != nil {
		writeStoreErr(w, err)
		return
	}
	cols := []*store.Collection{}
	for _, c := range all {
		if c.ItemCount > 0 && mode(c) != "hide" {
			cols = append(cols, c)
		}
	}
	// Filtered, it's titles only: a collection can't say which of its
	// titles match, so none are folded into one.
	filter := libraryFilter(q)
	filter.Kind = libraryViewKind(lib, q.Get("view"))
	if filter.Active() || !store.IsVideoLibrary(lib.Kind) {
		cols, hide = []*store.Collection{}, nil
	}
	items, total, err := s.Store.FilteredLibraryItems(currentUser(r).ID, id, q.Get("sort"), max(offset, 0), limit, hide, filter)
	if err != nil {
		writeStoreErr(w, err)
		return
	}
	lib.Paths = nil
	resp := map[string]any{"library": lib, "items": items, "total": total}
	if offset == 0 {
		resp["collections"] = cols
	}
	if offset == 0 && (q.Get("sort") == "" || q.Get("sort") == "title") {
		// Where each letter starts, for the A–Z jump bar.
		letters, err := s.Store.FilteredLibraryLetters(currentUser(r).ID, id, hide, filter)
		if err != nil {
			writeStoreErr(w, err)
			return
		}
		resp["letters"] = letters
	}
	writeJSON(w, http.StatusOK, resp)
}

func (s *Server) item(w http.ResponseWriter, r *http.Request) {
	id, ok := idParam(r, "id")
	if !ok {
		writeErr(w, http.StatusBadRequest, "bad id")
		return
	}
	u := currentUser(r)
	it, err := s.Store.Item(u.ID, id)
	if err != nil {
		writeStoreErr(w, err)
		return
	}
	// canDownload: the viewer may save files (the web's Download original
	// file, the phone app's offline downloads of a movie, episode or season).
	resp := map[string]any{"item": it, "canDownload": s.canDownload(u)}

	switch it.Kind {
	case "movie", "episode":
		files, err := s.Store.FilesForItem(it.ID)
		if err != nil {
			writeStoreErr(w, err)
			return
		}
		if it.Kind == "movie" {
			resp["trailers"] = localTrailers(it.ID, files)
		}
		s.fillFrameRate(r.Context(), files)
		if !u.IsAdmin {
			for _, f := range files {
				f.Path = filepath.Base(f.Path)
			}
		}
		resp["files"] = files
		if q := qualityOf(overlay.FactsFrom(&store.OverlayFacts{Item: it, Files: files})); q != nil {
			resp["quality"] = q
		}
		if ms, err := s.Store.Markers(it.ID); err == nil {
			resp["markers"] = ms
		}
	case "show", "season", "artist":
		children, err := s.Store.Children(u.ID, it.ID)
		if err != nil {
			writeStoreErr(w, err)
			return
		}
		resp["children"] = children
	case "album", "audiobook", "photoalbum", "track", "chapter", "photo":
		// A track, chapter or photo opens its album, book or photo album.
		parentID := it.ID
		if it.ParentID != 0 && (it.Kind == "track" || it.Kind == "chapter" || it.Kind == "photo") {
			parentID = it.ParentID
			if p, err := s.Store.Item(u.ID, parentID); err == nil {
				resp["parent"] = p
			}
		}
		tracks, err := s.Store.Tracks(u.ID, parentID)
		if err != nil {
			writeStoreErr(w, err)
			return
		}
		resp["tracks"] = tracks
		resp["canDownload"] = s.canDownload(u)
	}
	if (it.Kind == "album" || it.Kind == "track") && it.ShowID != 0 {
		if artist, err := s.Store.Item(u.ID, it.ShowID); err == nil {
			resp["artist"] = artist
		}
	}

	if it.Kind == "movie" || it.Kind == "show" {
		resp["myRating"] = s.Store.TitleRating(u.ID, it.ID)
		if er, err := s.Store.ExternalRatings(it.ID); err == nil {
			if !er.Empty() {
				resp["externalRatings"] = er
			}
		} else if it.TMDBID > 0 {
			s.fetchRatingsSoon(it)
		}
	}
	if it.Kind == "show" {
		// The best copy of any episode, as the poster badges count it.
		if facts, err := s.Store.OverlayFacts(u.ID, it.ID); err == nil {
			if q := qualityOf(overlay.FactsFrom(facts)); q != nil {
				resp["quality"] = q
			}
		}
		if id, order, err := s.Store.ShowTVDB(it.ID); err == nil && id > 0 {
			resp["tvdbId"], resp["tvdbOrder"] = id, order
		}
		if next, err := s.upNext(u.ID, it.ID); err == nil && next != nil {
			resp["upNext"] = next
		}
	}
	if it.Kind == "season" || it.Kind == "episode" {
		if show, err := s.Store.Item(u.ID, it.ShowID); err == nil {
			resp["show"] = show
		}
	}
	if it.Kind == "episode" {
		if season, err := s.Store.Item(u.ID, it.ParentID); err == nil {
			resp["season"] = season
		}
	}
	if it.Kind == "movie" || it.Kind == "show" {
		type shelf struct {
			Collection *store.Collection `json:"collection"`
			Items      []*store.Item     `json:"items"`
		}
		shelves := []shelf{}
		cols, _ := s.Store.ItemCollections(it.ID)
		for _, c := range cols {
			// A shelf is a row, so a big collection sends only its first titles.
			members, err := s.Store.CollectionPage(u.ID, c.ID, 0, rowSize)
			if err != nil {
				continue
			}
			// Collections live in one library, but the collection page also
			// shows same-named ones from the other libraries the viewer may
			// see ("The Boss Baby Collection" in Christmas, Kids Movies and
			// Kids TV Shows), so the title's shelf includes them too.
			members = s.withSameNamedMembers(u, c.ID, members)
			if len(members) > 1 {
				shelves = append(shelves, shelf{c, members})
			}
		}
		resp["collections"] = shelves
		if u.IsAdmin {
			resp["collectionNames"], _ = s.Store.ItemCollectionNames(it.ID)
		}
	}
	writeJSON(w, http.StatusOK, resp)
}

// upNext picks the episode the Play button on a show should start: one in
// progress, else the one after the last watched, else the first.
func (s *Server) upNext(uid, showID int64) (*store.Item, error) {
	eps, err := s.Store.ShowEpisodes(uid, showID)
	if err != nil || len(eps) == 0 {
		return nil, err
	}
	var latest *store.Item
	for _, e := range eps {
		if e.Watch.Position > 15 && !e.Watch.Watched {
			return e, nil
		}
		if e.Watch.Watched && (latest == nil || e.Watch.UpdatedAt > latest.Watch.UpdatedAt) {
			latest = e
		}
	}
	if latest != nil {
		for i, e := range eps {
			if e.ID == latest.ID {
				for _, n := range eps[i+1:] {
					if !n.Watch.Watched {
						return n, nil
					}
				}
			}
		}
	}
	for _, e := range eps {
		if !e.Watch.Watched && e.SeasonNumber != nil && *e.SeasonNumber > 0 {
			return e, nil
		}
	}
	return eps[0], nil
}

func (s *Server) nextEpisode(w http.ResponseWriter, r *http.Request) {
	id, ok := idParam(r, "id")
	if !ok {
		writeErr(w, http.StatusBadRequest, "bad id")
		return
	}
	uid := currentUser(r).ID
	it, err := s.Store.Item(uid, id)
	if err != nil {
		writeStoreErr(w, err)
		return
	}
	if it.Kind != "episode" || it.SeasonNumber == nil || it.EpisodeNumber == nil {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	next, err := s.Store.NextEpisode(uid, it.ShowID, *it.SeasonNumber, *it.EpisodeNumber)
	if errors.Is(err, store.ErrNotFound) {
		w.WriteHeader(http.StatusNoContent)
		return
	}
	if err != nil {
		writeStoreErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, next)
}

func (s *Server) setWatched(watched bool) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, ok := idParam(r, "id")
		if !ok {
			writeErr(w, http.StatusBadRequest, "bad id")
			return
		}
		if _, err := s.Store.Item(currentUser(r).ID, id); err != nil {
			writeStoreErr(w, err)
			return
		}
		ids, err := s.Store.LeafIDs(id)
		if err != nil {
			writeStoreErr(w, err)
			return
		}
		if err := s.Store.SetWatched(currentUser(r).ID, ids, watched); err != nil {
			writeStoreErr(w, err)
			return
		}
		w.WriteHeader(http.StatusNoContent)
	}
}

// libraryFilter reads a library page's filters: genre, yearFrom, yearTo,
// unwatched=1 and minRating (out of 10).
func libraryFilter(q url.Values) store.LibraryFilter {
	f := store.LibraryFilter{Genre: strings.TrimSpace(q.Get("genre")), Unwatched: q.Get("unwatched") == "1" || q.Get("unwatched") == "true"}
	f.YearFrom, _ = strconv.Atoi(q.Get("yearFrom"))
	f.YearTo, _ = strconv.Atoi(q.Get("yearTo"))
	f.MinRating, _ = strconv.ParseFloat(q.Get("minRating"), 64)
	f.YearFrom, f.YearTo, f.MinRating = max(f.YearFrom, 0), max(f.YearTo, 0), max(f.MinRating, 0)
	return f
}

// libraryFilters lists the genres and decades a library's filter bar offers.
func (s *Server) libraryFilters(w http.ResponseWriter, r *http.Request) {
	id, ok := idParam(r, "id")
	if !ok {
		writeErr(w, http.StatusBadRequest, "bad id")
		return
	}
	_, err := s.Store.Library(id)
	if err == nil && !s.Store.CanSeeLibrary(currentUser(r), id) {
		err = store.ErrNotFound
	}
	if err != nil {
		writeStoreErr(w, err)
		return
	}
	opts, err := s.Store.LibraryFilterOptions(id)
	if err != nil {
		writeStoreErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, opts)
}

// person is a cast or crew member's page: the titles the user can see that
// credit them by name.
func (s *Server) person(w http.ResponseWriter, r *http.Request) {
	name := strings.TrimSpace(r.URL.Query().Get("name"))
	if name == "" {
		writeErr(w, http.StatusBadRequest, "name required")
		return
	}
	p, err := s.Store.PersonByName(currentUser(r).ID, name)
	if err != nil {
		writeStoreErr(w, err)
		return
	}
	writeJSON(w, http.StatusOK, p)
}

func (s *Server) search(w http.ResponseWriter, r *http.Request) {
	q := strings.TrimSpace(r.URL.Query().Get("q"))
	if q == "" {
		writeJSON(w, http.StatusOK, []any{})
		return
	}
	items, err := s.Store.Search(currentUser(r).ID, q, 60)
	if err != nil {
		writeStoreErr(w, err)
		return
	}
	if kinds := mediaSearchKinds(r); len(kinds) > 0 {
		more, err := s.Store.SearchKinds(currentUser(r).ID, q, kinds, 60)
		if err != nil {
			writeStoreErr(w, err)
			return
		}
		items = append(items, more...)
		// Each search is already ranked; keep the best matches first overall.
		slices.SortStableFunc(items, func(a, b *store.Item) int {
			if d := store.SearchRank(a, q) - store.SearchRank(b, q); d != 0 {
				return d
			}
			return len(a.Title) - len(b.Title)
		})
	}
	writeJSON(w, http.StatusOK, items)
}

func (s *Server) tmdbImage(w http.ResponseWriter, r *http.Request) {
	path, err := s.Images.TMDB(r.Context(), r.URL.Query().Get("w"), chi.URLParam(r, "file"))
	if err != nil {
		http.NotFound(w, r)
		return
	}
	w.Header().Set("Cache-Control", "private, max-age=2592000")
	http.ServeFile(w, r, path)
}

// fetchRatingsSoon looks up a title's external scores in the background the
// first time someone opens it, so they show up without waiting for the task.
func (s *Server) fetchRatingsSoon(it *store.Item) {
	if s.Metadata == nil || !s.Metadata.RatingsEnabled() {
		return
	}
	if _, busy := s.ratingFetches.LoadOrStore(it.ID, true); busy {
		return
	}
	go func() {
		defer s.ratingFetches.Delete(it.ID)
		ctx, cancel := context.WithTimeout(s.ctx, 30*time.Second)
		defer cancel()
		if err := s.Metadata.RefreshRatings(ctx, store.RatingTarget{ID: it.ID, Kind: it.Kind, TMDBID: it.TMDBID}); err != nil {
			log.Printf("ratings: %q: %v", it.Title, err)
		}
	}()
}

// fillFrameRate adds the frame rate to the video stream of a file probed
// before frame rates were kept, so the TV apps can match the screen to it.
// It's one quick ffprobe the first time a title is opened.
func (s *Server) fillFrameRate(ctx context.Context, files []*store.MediaFile) {
	if len(files) == 0 || s.FFprobe == "" {
		return
	}
	f := files[0]
	for i := range f.Streams {
		v := &f.Streams[i]
		if v.Type != "video" || v.FrameRate > 0 {
			continue
		}
		ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
		defer cancel()
		fps, err := media.VideoFrameRate(ctx, s.FFprobe, f.Path)
		if err != nil || fps <= 0 {
			return
		}
		v.FrameRate = fps
		if err := s.Store.UpdateStreams(f.ID, f.Streams); err != nil {
			log.Printf("frame rate %d: %v", f.ID, err)
		}
		return
	}
}
