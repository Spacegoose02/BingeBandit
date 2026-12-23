package livetv

import (
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

// fakeYTLive serves a live playlist of three segments that moves on by
// step segments each time it's read, as YouTube's low-latency ones do.
type fakeYTLive struct {
	mu      sync.Mutex
	seq     int64
	step    int64
	reads   int
	listed  map[int64]bool // segments that have been in a playlist
	refuse  bool           // answer the playlist with 403
	stopAt  int64          // end the stream once seq passes this (0: never)
	missing map[int64]bool // segments that answer 404
}

func (f *fakeYTLive) handler(t *testing.T) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		f.mu.Lock()
		defer f.mu.Unlock()
		if r.URL.Path == "/playlist.m3u8" {
			if f.refuse {
				http.Error(w, "gone", http.StatusForbidden)
				return
			}
			if f.reads > 0 {
				f.seq += f.step
			}
			f.reads++
			var b strings.Builder
			fmt.Fprintf(&b, "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:0.2\n#EXT-X-MEDIA-SEQUENCE:%d\n", f.seq)
			for n := f.seq; n < f.seq+3; n++ {
				f.listed[n] = true
				fmt.Fprintf(&b, "#EXTINF:0.2,\n/videoplayback/id/abc/sq/%d/file/seg.ts\n", n)
			}
			if f.stopAt > 0 && f.seq >= f.stopAt {
				b.WriteString("#EXT-X-ENDLIST\n")
			}
			w.Write([]byte(b.String()))
			return
		}
		var n int64
		if _, err := fmt.Sscanf(r.URL.Path, "/videoplayback/id/abc/sq/%d/file/seg.ts", &n); err != nil {
			http.NotFound(w, r)
			return
		}
		if f.missing[n] {
			http.NotFound(w, r)
			return
		}
		fmt.Fprintf(w, "[%d]", n)
	}
}

func followFake(t *testing.T, f *fakeYTLive) (*ytFollower, func()) {
	t.Helper()
	srv := httptest.NewServer(f.handler(t))
	fl, err := followYouTube(t.Context(), srv.URL+"/playlist.m3u8", "test")
	if err != nil {
		srv.Close()
		t.Fatal(err)
	}
	return fl, func() { fl.Close(); srv.Close() }
}

func TestYTFollowerInOrder(t *testing.T) {
	f := &fakeYTLive{seq: 100, step: 1, listed: map[int64]bool{}, stopAt: 106}
	fl, done := followFake(t, f)
	defer done()
	if fl.hlsTarget() != 200*time.Millisecond {
		t.Errorf("target %v", fl.hlsTarget())
	}
	b, err := io.ReadAll(fl)
	if err != nil {
		t.Fatal(err)
	}
	if want := "[100][101][102][103][104][105][106][107][108]"; string(b) != want {
		t.Fatalf("got %s, want %s", b, want)
	}
}

// When the playlist moves on further than one look, the segments that
// left it are asked for by number instead of skipped.
func TestYTFollowerFetchesExpiredSegments(t *testing.T) {
	f := &fakeYTLive{seq: 100, step: 5, listed: map[int64]bool{}, stopAt: 110}
	fl, done := followFake(t, f)
	defer done()
	b, err := io.ReadAll(fl)
	if err != nil {
		t.Fatal(err)
	}
	var want strings.Builder
	for n := 100; n <= 112; n++ {
		fmt.Fprintf(&want, "[%d]", n)
	}
	if string(b) != want.String() {
		t.Fatalf("got %s, want %s", b, want.String())
	}
	if f.listed[103] || f.listed[104] {
		t.Fatal("test doesn't exercise segments that were never listed")
	}
}

func TestYTFollowerSkipsMissingSegment(t *testing.T) {
	f := &fakeYTLive{seq: 100, step: 1, listed: map[int64]bool{}, stopAt: 101, missing: map[int64]bool{101: true}}
	fl, done := followFake(t, f)
	defer done()
	b, _ := io.ReadAll(fl)
	if string(b) != "[100][102][103]" {
		t.Fatalf("got %s", b)
	}
}

// A refused playlist (its address expired) ends the stream with an error,
// so the relay looks the stream up again.
func TestYTFollowerPlaylistRefused(t *testing.T) {
	f := &fakeYTLive{seq: 100, step: 1, listed: map[int64]bool{}}
	fl, done := followFake(t, f)
	defer done()
	buf := make([]byte, 64)
	if _, err := fl.Read(buf); err != nil {
		t.Fatal(err)
	}
	f.mu.Lock()
	f.refuse = true
	f.mu.Unlock()
	_, err := io.ReadAll(fl)
	var st statusError
	if !errors.As(err, &st) || st.code != http.StatusForbidden {
		t.Fatalf("err %v", err)
	}
}

func TestYTFollowerLeavesMastersToFFmpeg(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1920x1080\n/v.m3u8\n"))
	}))
	defer srv.Close()
	if _, err := followYouTube(t.Context(), srv.URL+"/master.m3u8", "test"); !errors.Is(err, errNotTSPlaylist) {
		t.Fatalf("err %v", err)
	}
}

func TestSegmentByNumber(t *testing.T) {
	if got := segmentByNumber("https://rr1.googlevideo.com/videoplayback/id/x/sq/17553/goap/y/file/seg.ts", 17550); got != "https://rr1.googlevideo.com/videoplayback/id/x/sq/17550/goap/y/file/seg.ts" {
		t.Fatalf("got %q", got)
	}
	if got := segmentByNumber("https://cdn.example.com/seg17553.ts", 1); got != "" {
		t.Fatalf("got %q", got)
	}
}

func TestIsGoogleVideo(t *testing.T) {
	for u, want := range map[string]bool{
		"https://manifest.googlevideo.com/api/manifest/hls_playlist/x/index.m3u8": true,
		"https://www.youtube.com/api/manifest/hls_variant/x":                      true,
		"http://provider.example.com/live/1.m3u8":                                 false,
		"https://evilgooglevideo.com/x.m3u8":                                      false,
	} {
		if isGoogleVideo(u) != want {
			t.Errorf("%s: %v", u, !want)
		}
	}
}
