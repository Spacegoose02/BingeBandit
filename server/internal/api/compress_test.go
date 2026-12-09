package api

import (
	"compress/gzip"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestCompress(t *testing.T) {
	big := strings.Repeat(`{"title":"Looney Tunes"},`, 200)
	h := compress(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/json":
			writeJSON(w, http.StatusOK, map[string]string{"x": big})
		case "/video":
			w.Header().Set("Content-Type", "video/mp4")
			w.Write([]byte(big))
		case "/empty":
			w.WriteHeader(http.StatusNoContent)
		case "/small":
			w.Header().Set("Content-Type", "text/css")
			w.Header().Set("Content-Length", "2")
			w.Write([]byte("{}"))
		case "/events":
			w.Header().Set("Content-Type", "text/event-stream")
			w.Write([]byte("data: 1\n\n"))
		}
	}))
	get := func(path string, hdr map[string]string) *httptest.ResponseRecorder {
		req := httptest.NewRequest("GET", path, nil)
		req.Header.Set("Accept-Encoding", "gzip, deflate, br")
		for k, v := range hdr {
			req.Header.Set(k, v)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec
	}

	rec := get("/json", nil)
	if rec.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("json not compressed: %v", rec.Header())
	}
	zr, err := gzip.NewReader(rec.Body)
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(zr)
	if !strings.Contains(string(body), "Looney Tunes") {
		t.Fatalf("bad body %q", body[:40])
	}

	for _, c := range []struct {
		path string
		hdr  map[string]string
	}{
		{"/video", nil},
		{"/empty", nil},
		{"/small", nil},
		{"/events", nil},
		{"/json", map[string]string{"Range": "bytes=0-10"}},
		{"/json", map[string]string{"Accept-Encoding": "identity"}},
		{"/json", map[string]string{"Accept-Encoding": "gzip;q=0"}},
	} {
		rec := get(c.path, c.hdr)
		if rec.Header().Get("Content-Encoding") != "" {
			t.Errorf("%s %v: compressed", c.path, c.hdr)
		}
		if c.path == "/empty" && rec.Body.Len() != 0 {
			t.Errorf("204 got a body")
		}
	}
}
