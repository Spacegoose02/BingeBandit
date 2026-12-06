package livetv

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"time"

	"bingebandit/internal/media"
)

// YTDLP is the yt-dlp program that finds a YouTube live stream's HLS
// address; the Docker image has it on the PATH (with Deno, which it needs
// to solve YouTube's JavaScript challenge).
var YTDLP = "yt-dlp"

// youtubeClient reads YouTube's pages; tests replace it.
var youtubeClient = upstreamClient

func isYouTube(raw string) bool {
	u, err := url.Parse(raw)
	if err != nil {
		return false
	}
	h := strings.TrimPrefix(strings.ToLower(u.Hostname()), "www.")
	return h == "youtube.com" || h == "m.youtube.com" || h == "youtu.be"
}

// resolveYouTube finds the HLS playlist of a live stream (a /watch link or
// a channel's /live page). yt-dlp is asked first; when it can't (it needs a
// JavaScript runtime for YouTube, and YouTube changes often), the page's own
// hlsManifestUrl is used, or else YouTube's player API is asked as its apps
// ask it, which still hands live streams out as HLS. The address expires
// after some hours, so it's looked up each time the stream is opened.
func resolveYouTube(ctx context.Context, link string) (ytStream, error) {
	yt, ytErr := ytdlpHLS(ctx, link)
	if ytErr == nil {
		return yt, nil
	}
	hls, pageErr := pageHLS(ctx, link)
	if pageErr == nil {
		return pickVariant(ctx, hls), nil
	}
	return ytStream{}, fmt.Errorf("%v; reading the page: %v", ytErr, pageErr)
}

// ytStream is what the relay opens for a YouTube live stream: a media
// playlist, and with Audio set, the playlist of its sound. YouTube keeps a
// live stream's sound in a separate rendition, so the picture's playlist
// alone plays silent. The two are opened side by side rather than as the
// master playlist: ffmpeg reads every variant of a master before it sends
// anything, which for YouTube's eight takes longer than the stall timeout.
type ytStream struct {
	URL   string
	Audio string
}

// pickVariant chooses what to open from an HLS address: a media playlist
// as it is, or a master's best variant with its sound.
func pickVariant(ctx context.Context, hls string) ytStream {
	playlist, err := youtubeGet(ctx, hls)
	if err != nil {
		return ytStream{URL: hls}
	}
	v, audio := bestVariantOf(hls, playlist)
	if v == "" {
		return ytStream{URL: hls}
	}
	return ytStream{URL: v, Audio: audio}
}

// ytdlpInfo is the part of yt-dlp's JSON that holds the streams.
type ytdlpInfo struct {
	ID      string        `json:"id"`
	Formats []ytdlpFormat `json:"formats"`
}

type ytdlpFormat struct {
	URL         string  `json:"url"`
	ManifestURL string  `json:"manifest_url"`
	Protocol    string  `json:"protocol"`
	Ext         string  `json:"ext"`
	VCodec      string  `json:"vcodec"`
	ACodec      string  `json:"acodec"`
	Height      int     `json:"height"`
	TBR         float64 `json:"tbr"`
	ABR         float64 `json:"abr"`
}

// ytdlpHLS asks yt-dlp for a live stream's HLS: one with sound and picture
// together, or else the best picture and the best sound, as YouTube now
// serves live streams, or else the master playlist to choose from.
func ytdlpHLS(ctx context.Context, link string) (ytStream, error) {
	info, stderr, err := ytdlpJSON(ctx, link)
	if err != nil {
		return ytStream{}, err
	}
	if hls := pickHLS(info.Formats); hls != "" {
		return ytStream{URL: hls}, nil
	}
	if v, a := pickSplitHLS(info.Formats); v != "" && a != "" {
		return ytStream{URL: v, Audio: a}, nil
	}
	for _, f := range info.Formats {
		if f.ManifestURL != "" && isHLSManifest(f.ManifestURL) {
			return pickVariant(ctx, f.ManifestURL), nil
		}
	}
	msg := "found no stream with sound and picture; the channel may not be live"
	if w := ytdlpMessage(stderr, nil); w != "" {
		msg += " (" + w + ")"
	}
	return ytStream{}, errors.New("yt-dlp " + msg)
}

// ytdlpJSON runs yt-dlp on a link and reads its JSON. The stderr it returns
// holds yt-dlp's warnings, which say why formats are missing.
func ytdlpJSON(ctx context.Context, link string) (ytdlpInfo, string, error) {
	path, err := exec.LookPath(YTDLP)
	if err != nil {
		return ytdlpInfo{}, "", errors.New("yt-dlp isn't installed (the Docker image has it)")
	}
	ctx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	// The JSON is read rather than asking for a format with -f: when
	// YouTube holds some formats back, yt-dlp fails the whole request even
	// though an HLS playlist is there. Warnings are kept: they say why
	// formats are missing (no JavaScript runtime, a token YouTube wants).
	cmd := exec.CommandContext(ctx, path, "--no-playlist", "--ignore-no-formats-error", "-J", link)
	media.HideWindow(cmd)
	var out, stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &stderr
	runErr := cmd.Run()
	var info ytdlpInfo
	if runErr == nil {
		runErr = json.Unmarshal(out.Bytes(), &info)
	}
	if runErr != nil {
		return ytdlpInfo{}, "", fmt.Errorf("yt-dlp: %s", ytdlpMessage(stderr.String(), runErr))
	}
	return info, stderr.String(), nil
}

// pickHLS takes the tallest HLS format up to 1080p that has sound and
// picture together, as live streams come.
func pickHLS(formats []ytdlpFormat) string {
	var best *ytdlpFormat
	for i := range formats {
		f := &formats[i]
		if !strings.HasPrefix(f.Protocol, "m3u8") || f.URL == "" || f.VCodec == "none" || f.ACodec == "none" || f.Height > maxVariantHeight {
			continue
		}
		if best == nil || f.Height > best.Height || (f.Height == best.Height && f.TBR > best.TBR) {
			best = f
		}
	}
	if best == nil {
		return ""
	}
	return best.URL
}

// pickSplitHLS takes the tallest picture-only HLS format up to 1080p and
// the best sound-only one, which is how YouTube serves live streams now.
func pickSplitHLS(formats []ytdlpFormat) (video, audio string) {
	var v, a *ytdlpFormat
	for i := range formats {
		f := &formats[i]
		if !strings.HasPrefix(f.Protocol, "m3u8") || f.URL == "" {
			continue
		}
		switch {
		case f.VCodec != "none" && f.ACodec == "none" && f.Height > 0 && f.Height <= maxVariantHeight:
			if v == nil || f.Height > v.Height || (f.Height == v.Height && f.TBR > v.TBR) {
				v = f
			}
		case f.VCodec == "none" && f.ACodec != "none":
			// YouTube lists its sound from low to high and often without
			// a bitrate, so a tie goes to the later one.
			if a == nil || max(f.ABR, f.TBR) >= max(a.ABR, a.TBR) {
				a = f
			}
		}
	}
	if v == nil || a == nil {
		return "", ""
	}
	return v.URL, a.URL
}

func isHLSManifest(u string) bool {
	return strings.Contains(u, "/hls_") || strings.Contains(u, ".m3u8")
}

// ytdlpMessage is the last ERROR from yt-dlp, or else its last WARNING
// (which says why formats are missing, e.g. no JavaScript runtime).
func ytdlpMessage(stderr string, runErr error) string {
	var errMsg, warn string
	for _, line := range strings.Split(stderr, "\n") {
		line = strings.TrimSpace(line)
		if i := strings.Index(line, "ERROR:"); i >= 0 {
			errMsg = strings.TrimSpace(line[i+len("ERROR:"):])
		} else if i := strings.Index(line, "WARNING:"); i >= 0 {
			warn = strings.TrimSpace(line[i+len("WARNING:"):])
		}
	}
	switch {
	case errMsg != "" && warn != "":
		return errMsg + " (" + warn + ")"
	case errMsg != "":
		return errMsg
	case warn != "":
		return warn
	case runErr != nil:
		return runErr.Error()
	}
	return ""
}

var (
	reResolution = regexp.MustCompile(`RESOLUTION=\d+x(\d+)`)
	reBandwidth  = regexp.MustCompile(`(?:^|,)BANDWIDTH=(\d+)`)
)

var (
	reHLSManifest = regexp.MustCompile(`"hlsManifestUrl"\s*:\s*"(https?:[^"]+)"`)
	reNChallenge  = regexp.MustCompile(`/n/[^/]+/`)
	reVideoID     = regexp.MustCompile(`(?:<link rel="canonical" href="https://www\.youtube\.com/watch\?v=|"videoDetails"\s*:\s*\{\s*"videoId"\s*:\s*")([A-Za-z0-9_-]{11})`)
)

// pageHLS reads the live page's hlsManifestUrl (a master playlist) and picks
// its best variant, as streamlink does. YouTube's web page often leaves it
// out now, so then the player API is asked for the page's video.
func pageHLS(ctx context.Context, link string) (string, error) {
	body, err := youtubeGet(ctx, link)
	if err != nil {
		return "", err
	}
	var master string
	if m := reHLSManifest.FindStringSubmatch(body); m != nil {
		master = unescapeJSONURL(m[1])
	} else {
		id := videoID(link)
		if m := reVideoID.FindStringSubmatch(body); id == "" && m != nil {
			id = m[1]
		}
		if id == "" {
			return "", errors.New("no live stream on the page")
		}
		if master, err = playerHLS(ctx, link, id); err != nil {
			return "", err
		}
	}
	return master, nil // pickVariant chooses the variant
}

func unescapeJSONURL(s string) string {
	return strings.NewReplacer(`\u0026`, "&", `\/`, "/").Replace(s)
}

// videoID reads the id from a /watch, /live/<id> or youtu.be link.
func videoID(link string) string {
	u, err := url.Parse(link)
	if err != nil {
		return ""
	}
	if v := u.Query().Get("v"); len(v) == 11 {
		return v
	}
	parts := strings.Split(strings.Trim(u.Path, "/"), "/")
	last := parts[len(parts)-1]
	if len(last) == 11 && (strings.EqualFold(u.Hostname(), "youtu.be") || (len(parts) == 2 && parts[0] == "live")) {
		return last
	}
	return ""
}

// innertubeClient is one of YouTube's apps, as its player API knows it.
type innertubeClient struct {
	id        string // X-YouTube-Client-Name
	userAgent string
	context   map[string]any
}

// youtubeApps are the apps whose live HLS YouTube still hands out without
// signing in. visionOS needs nothing more; iOS wants a proof-of-origin token
// after a while, so it comes second; the TV app's playlists carry a
// JavaScript challenge, so they're only used when they don't.
var youtubeApps = []innertubeClient{
	{"101", "Mozilla/5.0 (Macintosh; Intel Mac OS X 15_7_3) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15", map[string]any{
		"clientName": "VISIONOS", "clientVersion": "1.02", "deviceMake": "Apple", "deviceModel": "RealityDevice17,1",
		"osName": "visionOS", "osVersion": "26.5.23O471", "hl": "en", "gl": "US"}},
	{"5", "com.google.ios.youtube/21.26.4 (iPhone16,2; U; CPU iOS 18_3_2 like Mac OS X;)", map[string]any{
		"clientName": "IOS", "clientVersion": "21.26.4", "deviceMake": "Apple", "deviceModel": "iPhone16,2",
		"osName": "iPhone", "osVersion": "18.3.2.22D82", "hl": "en", "gl": "US"}},
	{"7", "Mozilla/5.0 (SMART-TV; Linux; Tizen 2.4.0) AppleWebKit/538.1 (KHTML, like Gecko) Version/2.4.0 TV Safari/538.1", map[string]any{
		"clientName": "TVHTML5", "clientVersion": "5.20260707", "deviceMake": "Samsung", "deviceModel": "UKS9800",
		"osName": "Tizen", "osVersion": "2.4.0", "hl": "en", "gl": "US"}},
}

// playerHLS asks YouTube's player API, as its apps do, for a live video's
// HLS master playlist.
func playerHLS(ctx context.Context, link, id string) (string, error) {
	api := "https://www.youtube.com/youtubei/v1/player?prettyPrint=false"
	if u, err := url.Parse(link); err == nil && !strings.EqualFold(u.Hostname(), "youtu.be") {
		api = u.Scheme + "://" + u.Host + "/youtubei/v1/player?prettyPrint=false"
	}
	reason := "no live stream on the page"
	for _, c := range youtubeApps {
		hls, why, err := askPlayer(ctx, api, id, c)
		if err != nil {
			return "", err
		}
		if hls != "" {
			return hls, nil
		}
		if why != "" {
			reason = why
		}
	}
	return "", errors.New(reason)
}

func askPlayer(ctx context.Context, api, id string, c innertubeClient) (hls, reason string, err error) {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	body, _ := json.Marshal(map[string]any{
		"videoId": id, "contentCheckOk": true, "racyCheckOk": true,
		"context": map[string]any{"client": c.context},
	})
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, api, bytes.NewReader(body))
	if err != nil {
		return "", "", err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", c.userAgent)
	req.Header.Set("X-YouTube-Client-Name", c.id)
	req.Header.Set("X-YouTube-Client-Version", fmt.Sprint(c.context["clientVersion"]))
	req.Header.Set("Origin", "https://www.youtube.com")
	resp, err := youtubeClient.Do(req)
	if err != nil {
		return "", "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Sprintf("YouTube's player answered %s", resp.Status), nil
	}
	var r struct {
		PlayabilityStatus struct {
			Status string `json:"status"`
			Reason string `json:"reason"`
		} `json:"playabilityStatus"`
		StreamingData struct {
			HLSManifestURL string `json:"hlsManifestUrl"`
		} `json:"streamingData"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 8<<20)).Decode(&r); err != nil {
		return "", "YouTube's player sent something unreadable", nil
	}
	if hls := r.StreamingData.HLSManifestURL; hls != "" && !reNChallenge.MatchString(hls) {
		return hls, "", nil
	}
	if r.PlayabilityStatus.Reason != "" {
		return "", "YouTube says: " + r.PlayabilityStatus.Reason, nil
	}
	return "", "", nil
}

func youtubeGet(ctx context.Context, link string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, 20*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, link, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36")
	req.Header.Set("Accept-Language", "en-US,en;q=0.8")
	// Past the EU cookie consent page.
	req.AddCookie(&http.Cookie{Name: "SOCS", Value: "CAI"})
	req.AddCookie(&http.Cookie{Name: "CONSENT", Value: "YES+1"})
	resp, err := youtubeClient.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return "", fmt.Errorf("YouTube answered %s", resp.Status)
	}
	b, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	return string(b), err
}

// maxVariantHeight keeps the relay from pulling 4K it would only pass on.
const maxVariantHeight = 1080

// bestVariantOf picks the tallest variant up to 1080p (then the highest
// bandwidth) from a master playlist, and the playlist of its sound when the
// sound is a separate rendition (AUDIO=). The variant is "" when the
// playlist isn't a master.
func bestVariantOf(master, playlist string) (variant, audio string) {
	base, err := url.Parse(master)
	if err != nil {
		return "", ""
	}
	bestH, bestBW := -1, -1
	var group string
	audioOf := map[string]string{} // group: its default rendition, else its last
	sc := bufio.NewScanner(strings.NewReader(playlist))
	sc.Buffer(make([]byte, 64<<10), 1<<20)
	var h, bw int
	var g string
	inf := false
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		switch {
		case strings.HasPrefix(line, "#EXT-X-MEDIA:"):
			attrs := line[len("#EXT-X-MEDIA:"):]
			if hlsAttr(attrs, "TYPE") != "AUDIO" {
				continue
			}
			id, uri := hlsAttr(attrs, "GROUP-ID"), hlsAttr(attrs, "URI")
			if uri == "" {
				continue
			}
			if _, ok := audioOf[id]; !ok || hlsAttr(attrs, "DEFAULT") == "YES" {
				if u, err := base.Parse(uri); err == nil {
					audioOf[id] = u.String()
				}
			}
		case strings.HasPrefix(line, "#EXT-X-STREAM-INF:"):
			inf, h, bw = true, 0, 0
			attrs := line[len("#EXT-X-STREAM-INF:"):]
			if m := reResolution.FindStringSubmatch(attrs); m != nil {
				h, _ = strconv.Atoi(m[1])
			}
			if m := reBandwidth.FindStringSubmatch(attrs); m != nil {
				bw, _ = strconv.Atoi(m[1])
			}
			g = hlsAttr(attrs, "AUDIO")
		case inf && line != "" && !strings.HasPrefix(line, "#"):
			inf = false
			if h > maxVariantHeight {
				continue
			}
			if h > bestH || (h == bestH && bw > bestBW) {
				if u, err := base.Parse(line); err == nil {
					variant, group, bestH, bestBW = u.String(), g, h, bw
				}
			}
		}
	}
	if group != "" {
		audio = audioOf[group]
	}
	return variant, audio
}

var reHLSAttr = regexp.MustCompile(`([A-Z0-9-]+)=("[^"]*"|[^,]*)`)

// hlsAttr reads one attribute of an HLS tag, without its quotes.
func hlsAttr(attrs, name string) string {
	for _, m := range reHLSAttr.FindAllStringSubmatch(attrs, -1) {
		if m[1] == name {
			return strings.Trim(m[2], `"`)
		}
	}
	return ""
}
