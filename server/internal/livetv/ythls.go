package livetv

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// YouTube's live streams come as an HLS playlist that keeps only the last
// few seconds: for a low-latency stream, three 1 s segments. ffmpeg's HLS
// reader looks at the playlist again only once per segment length and gives
// a segment one slow connect of up to its full timeout, so a single hiccup
// reaching YouTube's video servers put it past the window. It then skipped
// ahead ("expired from playlists") and the picture jumped. The YouTube app
// buffers ahead and never shows this.
//
// ytFollower reads such a playlist itself instead: it looks again twice per
// segment, fetches each new segment at once with short timeouts and quick
// retries, and asks for a segment that has just left the playlist by its
// number, which YouTube still serves for a while. The segments are MPEG-TS,
// passed on whole, in order, with no ffmpeg in between.
type ytFollower struct {
	pr     *io.PipeReader
	cancel context.CancelFunc
	target time.Duration
}

func (f *ytFollower) Read(b []byte) (int, error) { return f.pr.Read(b) }

func (f *ytFollower) Close() error {
	f.cancel()
	return f.pr.Close()
}

// hlsTarget is the segment length, as the relay's watchdog wants it.
func (f *ytFollower) hlsTarget() time.Duration { return f.target }

// ytSegmentClient reaches YouTube's video servers. It gives up on a
// connection much sooner than upstreamClient: with a window of three
// seconds, a ten-second connect is a skip, while a fresh connect after
// three usually lands at once.
var ytSegmentClient = &http.Client{Transport: &http.Transport{
	Proxy:                 providerProxy,
	DialContext:           (&net.Dialer{Timeout: 3 * time.Second}).DialContext,
	TLSHandshakeTimeout:   3 * time.Second,
	ResponseHeaderTimeout: 4 * time.Second,
	MaxIdleConnsPerHost:   4,
	IdleConnTimeout:       90 * time.Second,
}}

// errNotTSPlaylist is a playlist ytFollower can't pass on (a master, or
// fMP4 segments); ffmpeg reads those instead.
var errNotTSPlaylist = errors.New("not a media playlist of MPEG-TS segments")

// ytPlaylist is what ytFollower needs from a live media playlist.
type ytPlaylist struct {
	target time.Duration
	seq    int64    // the first segment's number
	segs   []string // absolute segment addresses, in order
	ended  bool
}

func parseYTPlaylist(base *url.URL, body string) (ytPlaylist, error) {
	p := ytPlaylist{target: time.Second}
	sc := bufio.NewScanner(strings.NewReader(body))
	sc.Buffer(make([]byte, 64<<10), 1<<20)
	extm3u := false
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		switch {
		case line == "":
		case line == "#EXTM3U":
			extm3u = true
		case strings.HasPrefix(line, "#EXT-X-STREAM-INF"), strings.HasPrefix(line, "#EXT-X-MAP"):
			return p, errNotTSPlaylist
		case strings.HasPrefix(line, "#EXT-X-TARGETDURATION:"):
			if n, err := strconv.ParseFloat(strings.TrimSpace(line[len("#EXT-X-TARGETDURATION:"):]), 64); err == nil && n > 0 {
				p.target = time.Duration(n * float64(time.Second))
			}
		case strings.HasPrefix(line, "#EXT-X-MEDIA-SEQUENCE:"):
			p.seq, _ = strconv.ParseInt(strings.TrimSpace(line[len("#EXT-X-MEDIA-SEQUENCE:"):]), 10, 64)
		case line == "#EXT-X-ENDLIST":
			p.ended = true
		case strings.HasPrefix(line, "#"):
		default:
			u, err := base.Parse(line)
			if err != nil {
				return p, err
			}
			p.segs = append(p.segs, u.String())
		}
	}
	if !extm3u {
		return p, errors.New("not an HLS playlist")
	}
	return p, nil
}

// reSegmentNumber is the segment number in a YouTube segment address.
var reSegmentNumber = regexp.MustCompile(`/sq/\d+/`)

// segmentByNumber is the address of segment n, made from the address of
// another segment of the same playlist, or "" when the address doesn't
// carry its number.
func segmentByNumber(like string, n int64) string {
	if len(reSegmentNumber.FindAllStringIndex(like, -1)) != 1 {
		return ""
	}
	return reSegmentNumber.ReplaceAllString(like, fmt.Sprintf("/sq/%d/", n))
}

// followYouTube starts following a YouTube live media playlist. It returns
// errNotTSPlaylist for a playlist that ffmpeg should read instead.
func followYouTube(ctx context.Context, playlist, userAgent string) (*ytFollower, error) {
	base, err := url.Parse(playlist)
	if err != nil {
		return nil, err
	}
	first, err := fetchYTPlaylist(ctx, base, userAgent)
	if err != nil {
		return nil, err
	}
	if len(first.segs) == 0 && first.ended {
		return nil, errors.New("the live stream has ended")
	}
	ctx, cancel := context.WithCancel(ctx)
	pr, pw := io.Pipe()
	f := &ytFollower{pr: pr, cancel: cancel, target: first.target}
	go func() {
		pw.CloseWithError(followSegments(ctx, base, userAgent, first, pw))
	}()
	return f, nil
}

// ytParallel is how many segments are downloaded at once. One at a time
// on one connection pulled less than real time from YouTube on a test
// stream (99 s of video in 120 s), so the follower slipped behind; ffmpeg
// fetches the next segment while it reads one too.
const ytParallel = 3

// followSegments writes the playlist's segments to w as they appear, until
// the stream ends, YouTube refuses the playlist, or ctx is done.
func followSegments(ctx context.Context, base *url.URL, userAgent string, p ytPlaylist, w io.Writer) error {
	// Start three segments back from the newest, as ffmpeg does, so players
	// have a few in hand; YouTube's shortest playlists hold only three.
	next := p.seq + int64(max(len(p.segs)-3, 0))
	var playlistFails int
	for {
		// What's to fetch: any that left the playlist while we were busy,
		// asked for by number, then the new ones.
		var batch []ytSegment
		for ; next < p.seq && len(p.segs) > 0; next++ {
			u := segmentByNumber(p.segs[0], next)
			if u == "" {
				log.Printf("live tv: YouTube: skipped %d segments that left the playlist", p.seq-next)
				next = p.seq
				break
			}
			batch = append(batch, ytSegment{n: next, url: u, expired: true})
		}
		if len(batch) > 0 {
			// Worth knowing: a follower that keeps landing here isn't
			// keeping up with the stream.
			log.Printf("live tv: YouTube: fetching %d segments that already left the playlist", len(batch))
		}
		for ; next < p.seq+int64(len(p.segs)); next++ {
			batch = append(batch, ytSegment{n: next, url: p.segs[next-p.seq]})
		}
		if err := fetchInOrder(ctx, batch, userAgent, p.target, w); err != nil {
			return err
		}
		if p.ended {
			return io.EOF
		}
		// Look again twice per segment, so a new one is fetched within
		// half a segment of appearing.
		wait := min(max(p.target/2, 250*time.Millisecond), 3*time.Second)
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(wait):
		}
		np, err := fetchYTPlaylist(ctx, base, userAgent)
		switch {
		case err == nil:
			p, playlistFails = np, 0
		case ctx.Err() != nil:
			return ctx.Err()
		default:
			var st statusError
			if errors.As(err, &st) && st.code >= 400 && st.code < 500 {
				// The address expired or the stream ended: the relay
				// looks the stream up again.
				return err
			}
			if playlistFails++; playlistFails >= 10 {
				return err
			}
		}
	}
}

type ytSegment struct {
	n       int64
	url     string
	expired bool // asked for by number after it left the playlist
}

// fetchInOrder downloads segments ytParallel at a time and writes them to w
// in order. One that won't come is skipped rather than holding up the rest;
// the playlist moves on regardless.
func fetchInOrder(ctx context.Context, segs []ytSegment, userAgent string, target time.Duration, w io.Writer) error {
	if len(segs) == 0 {
		return nil
	}
	ctx, cancel := context.WithCancel(ctx)
	defer cancel()
	type result struct {
		b   []byte
		err error
	}
	results := make([]chan result, len(segs))
	for i := range results {
		results[i] = make(chan result, 1)
	}
	sem := make(chan struct{}, ytParallel)
	go func() {
		for i, s := range segs {
			select {
			case sem <- struct{}{}:
			case <-ctx.Done():
				return
			}
			go func() {
				defer func() { <-sem }()
				b, err := fetchYTSegment(ctx, s.url, userAgent, target)
				results[i] <- result{b, err}
			}()
		}
	}()
	for i, s := range segs {
		var r result
		select {
		case r = <-results[i]:
		case <-ctx.Done():
			return ctx.Err()
		}
		if r.err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			if s.expired {
				log.Printf("live tv: YouTube: segment %d left the playlist and couldn't be fetched (%v); skipping it", s.n, r.err)
			} else {
				log.Printf("live tv: YouTube: segment %d: %v; skipping it", s.n, r.err)
			}
			continue
		}
		if _, err := w.Write(r.b); err != nil {
			return err
		}
	}
	return nil
}

type statusError struct {
	code   int
	status string
}

func (e statusError) Error() string { return "YouTube answered " + e.status }

func fetchYTPlaylist(ctx context.Context, base *url.URL, userAgent string) (ytPlaylist, error) {
	ctx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	b, err := ytGet(ctx, base.String(), userAgent, 1<<20)
	if err != nil {
		return ytPlaylist{}, err
	}
	return parseYTPlaylist(base, string(b))
}

// fetchYTSegment downloads one segment whole, trying three times with
// fresh short timeouts: a slow connect is cut off and tried again rather
// than waited out.
func fetchYTSegment(ctx context.Context, u, userAgent string, target time.Duration) ([]byte, error) {
	limit := max(4*time.Second, 2*target)
	var err error
	for attempt := 0; attempt < 3; attempt++ {
		actx, cancel := context.WithTimeout(ctx, limit)
		var b []byte
		b, err = ytGet(actx, u, userAgent, 64<<20)
		cancel()
		if err == nil {
			return b, nil
		}
		var st statusError
		if ctx.Err() != nil || errors.As(err, &st) && st.code >= 400 && st.code < 500 {
			return nil, err
		}
	}
	return nil, err
}

func ytGet(ctx context.Context, u, userAgent string, limit int64) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("User-Agent", userAgent)
	resp, err := ytSegmentClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, statusError{resp.StatusCode, resp.Status}
	}
	return io.ReadAll(io.LimitReader(resp.Body, limit))
}

// isGoogleVideo is whether a resolved stream address is one of YouTube's
// own (its manifests and video servers), the playlists ytFollower is for.
func isGoogleVideo(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil {
		return false
	}
	h := strings.ToLower(u.Hostname())
	return h == "googlevideo.com" || strings.HasSuffix(h, ".googlevideo.com") || h == "youtube.com" || strings.HasSuffix(h, ".youtube.com")
}
