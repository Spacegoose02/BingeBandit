package api

import (
	"compress/gzip"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync"
)

// compressTypes are the response types worth gzipping: the web app's
// scripts and styles, JSON from the API, guides and subtitles. Video, audio,
// images and HLS playlists are left alone, and so is the Watch Together event
// stream, which must reach the player as soon as it's written.
var compressTypes = map[string]bool{
	"application/json":          true,
	"application/javascript":    true,
	"text/javascript":           true,
	"text/css":                  true,
	"text/html":                 true,
	"text/plain":                true,
	"text/xml":                  true,
	"application/xml":           true,
	"text/vtt":                  true,
	"image/svg+xml":             true,
	"application/manifest+json": true,
}

// compressMin is the smallest body worth compressing when its length is
// known up front; gzip's own header and footer are about 20 bytes.
const compressMin = 1024

var gzipPool = sync.Pool{New: func() any {
	w, _ := gzip.NewWriterLevel(io.Discard, gzip.DefaultCompression)
	return w
}}

// compress gzips text responses for clients that accept it. Range requests
// (video, downloads) and HEAD pass straight through, and so does anything
// whose type isn't in compressTypes, keeping sendfile for files.
func compress(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodHead || r.Header.Get("Range") != "" || !acceptsGzip(r) {
			next.ServeHTTP(w, r)
			return
		}
		cw := &gzipWriter{ResponseWriter: w}
		defer cw.close()
		next.ServeHTTP(cw, r)
	})
}

func acceptsGzip(r *http.Request) bool {
	for _, part := range strings.Split(r.Header.Get("Accept-Encoding"), ",") {
		enc, q, _ := strings.Cut(strings.TrimSpace(part), ";")
		if strings.EqualFold(strings.TrimSpace(enc), "gzip") {
			return strings.ReplaceAll(strings.TrimSpace(q), " ", "") != "q=0"
		}
	}
	return false
}

type gzipWriter struct {
	http.ResponseWriter
	gz          *gzip.Writer
	wroteHeader bool
	on          bool // compressing this response
}

func (g *gzipWriter) WriteHeader(code int) {
	if g.wroteHeader {
		g.ResponseWriter.WriteHeader(code)
		return
	}
	g.wroteHeader = true
	h := g.Header()
	h.Add("Vary", "Accept-Encoding")
	ct, _, _ := strings.Cut(h.Get("Content-Type"), ";")
	ct = strings.ToLower(strings.TrimSpace(ct))
	small := false
	if n, err := strconv.ParseInt(h.Get("Content-Length"), 10, 64); err == nil {
		small = n < compressMin
	}
	if compressTypes[ct] && h.Get("Content-Encoding") == "" && bodyAllowed(code) && !small {
		g.on = true
		h.Set("Content-Encoding", "gzip")
		h.Del("Content-Length")
		h.Del("Accept-Ranges")
		// A strong ETag names the uncompressed bytes.
		if et := h.Get("ETag"); et != "" && !strings.HasPrefix(et, "W/") {
			h.Set("ETag", "W/"+et)
		}
	}
	g.ResponseWriter.WriteHeader(code)
}

func bodyAllowed(code int) bool {
	return code >= 200 && code != http.StatusNoContent && code != http.StatusNotModified
}

func (g *gzipWriter) Write(p []byte) (int, error) {
	if !g.wroteHeader {
		if g.Header().Get("Content-Type") == "" {
			g.Header().Set("Content-Type", http.DetectContentType(p))
		}
		g.WriteHeader(http.StatusOK)
	}
	if !g.on {
		return g.ResponseWriter.Write(p)
	}
	if g.gz == nil {
		g.gz = gzipPool.Get().(*gzip.Writer)
		g.gz.Reset(g.ResponseWriter)
	}
	return g.gz.Write(p)
}

// ReadFrom keeps the server's sendfile path for responses that aren't
// compressed (files served with io.Copy).
func (g *gzipWriter) ReadFrom(src io.Reader) (int64, error) {
	if !g.wroteHeader {
		// Let Write decide from the first bytes, as net/http would.
		return io.Copy(writerOnly{g}, src)
	}
	if !g.on {
		if rf, ok := g.ResponseWriter.(io.ReaderFrom); ok {
			return rf.ReadFrom(src)
		}
	}
	return io.Copy(writerOnly{g}, src)
}

type writerOnly struct{ io.Writer }

func (g *gzipWriter) Flush() {
	if g.gz != nil {
		g.gz.Flush()
	}
	http.NewResponseController(g.ResponseWriter).Flush()
}

func (g *gzipWriter) Unwrap() http.ResponseWriter { return g.ResponseWriter }

func (g *gzipWriter) close() {
	if g.gz == nil {
		return
	}
	g.gz.Close()
	g.gz.Reset(io.Discard)
	gzipPool.Put(g.gz)
	g.gz = nil
}
