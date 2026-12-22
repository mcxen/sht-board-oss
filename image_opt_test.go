package main

import (
	"bytes"
	"compress/gzip"
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"image"
	"image/color"
	"image/gif"
	"image/jpeg"
	"image/png"
	"io"
	stdhttp "net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	tls_client "github.com/bogdanfinn/tls-client"
	"github.com/gen2brain/webp"
)

func setupTestEnv(t *testing.T) {
	t.Helper()
	origMedia := mediaDir
	origThumbs := thumbsDir
	origClient := client
	origImgClient := imgClient
	origHook := testBeforeEncode

	root := t.TempDir()
	mediaDir = filepath.Join(root, "media")
	thumbsDir = filepath.Join(root, "thumbs")
	if err := os.MkdirAll(mediaDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(thumbsDir, 0o755); err != nil {
		t.Fatal(err)
	}

	c, err := tls_client.NewHttpClient(tls_client.NewNoopLogger(), tls_client.WithTimeoutSeconds(10))
	if err != nil {
		t.Fatal(err)
	}
	client = c
	imgClient = c

	t.Cleanup(func() {
		mediaDir = origMedia
		thumbsDir = origThumbs
		client = origClient
		imgClient = origImgClient
		testBeforeEncode = origHook
	})
}

func makePatternNRGBA(w, h int, alpha byte, offset int) *image.NRGBA {
	img := image.NewNRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.SetNRGBA(x, y, color.NRGBA{
				R: uint8((x + offset) % 256),
				G: uint8((y * 2) % 256),
				B: uint8(((x ^ y) + offset) % 256),
				A: alpha,
			})
		}
	}
	return img
}

func makeTestPNG(t *testing.T, w, h int, alpha byte) []byte {
	t.Helper()
	var buf bytes.Buffer
	if err := png.Encode(&buf, makePatternNRGBA(w, h, alpha, 0)); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func makeTestJPEG(t *testing.T, w, h int) []byte {
	t.Helper()
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, makePatternNRGBA(w, h, 255, 17), &jpeg.Options{Quality: 95}); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func makeTestAnimatedGIF(t *testing.T, w, h int) []byte {
	t.Helper()
	pal := make(color.Palette, 0, 216)
	for r := 0; r < 6; r++ {
		for g := 0; g < 6; g++ {
			for b := 0; b < 6; b++ {
				pal = append(pal, color.RGBA{R: uint8(r * 51), G: uint8(g * 51), B: uint8(b * 51), A: 255})
			}
		}
	}
	anim := &gif.GIF{}
	for frame := 0; frame < 5; frame++ {
		pm := image.NewPaletted(image.Rect(0, 0, w, h), pal)
		for y := 0; y < h; y++ {
			for x := 0; x < w; x++ {
				idx := ((x+frame*17)*7 + (y+frame*11)*13 + ((x^y)&31)*3) % len(pal)
				pm.SetColorIndex(x, y, uint8(idx))
			}
		}
		anim.Image = append(anim.Image, pm)
		anim.Delay = append(anim.Delay, 8)
	}
	var buf bytes.Buffer
	if err := gif.EncodeAll(&buf, anim); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func makeTestStaticWebP(t *testing.T, w, h, q int) []byte {
	t.Helper()
	var buf bytes.Buffer
	if err := webp.Encode(&buf, makePatternNRGBA(w, h, 255, 31), webp.Options{Quality: q, Method: 4}); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func makeTestAnimatedWebP(t *testing.T, w, h int) []byte {
	t.Helper()
	anim := &webp.WEBP{
		Image: []image.Image{
			makePatternNRGBA(w, h, 255, 0),
			makePatternNRGBA(w, h, 255, 45),
			makePatternNRGBA(w, h, 255, 90),
		},
		Delay: []int{80, 80, 80},
	}
	var buf bytes.Buffer
	if err := webp.EncodeAll(&buf, anim, webp.Options{Quality: 85, Method: 4}); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestParseImgSpec(t *testing.T) {
	cases := []struct {
		name     string
		url      string
		accept   string
		wantErr  bool
		wantW    int
		wantFit  string
		wantQ    int
		wantFmt  string
		wantVary bool
	}{
		{name: "bad scheme", url: "/api/img?u=ftp://x/a.jpg", wantErr: true},
		{name: "orig mode", url: "/api/img?u=https://x.com/a.png", accept: "image/webp", wantW: 0, wantFit: "w"},
		{name: "bucket 96", url: "/api/img?u=https://x.com/a.png&w=50", accept: "image/webp,*/*", wantW: 96, wantFit: "w", wantQ: 55, wantFmt: "webp", wantVary: true},
		{name: "bucket 180 cover", url: "/api/img?u=https://x.com/a.png&w=120&fit=cover", accept: "image/webp", wantW: 180, wantFit: "cover", wantQ: 72, wantFmt: "webp", wantVary: true},
		{name: "bucket 480 jpeg fallback", url: "/api/img?u=https://x.com/a.png&w=300", accept: "image/png,image/jpeg", wantW: 480, wantFit: "w", wantQ: 76, wantFmt: "jpeg", wantVary: true},
		{name: "bucket 1280 clamped high q", url: "/api/img?u=https://x.com/a.png&w=2000&q=99", accept: "image/webp", wantW: 1280, wantFit: "w", wantQ: 90, wantFmt: "webp", wantVary: true},
		{name: "low q rounded", url: "/api/img?u=https://x.com/a.png&w=200&q=10", accept: "image/webp", wantW: 480, wantFit: "w", wantQ: 30, wantFmt: "webp", wantVary: true},
		{name: "explicit fmt=jpeg", url: "/api/img?u=https://x.com/a.png&w=180&fmt=jpeg", accept: "image/webp", wantW: 180, wantFit: "w", wantQ: 72, wantFmt: "jpeg", wantVary: false},
		{name: "explicit fmt=webp", url: "/api/img?u=https://x.com/a.png&w=180&fmt=webp", accept: "*/*", wantW: 180, wantFit: "w", wantQ: 72, wantFmt: "webp", wantVary: false},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(stdhttp.MethodGet, tc.url, nil)
			if tc.accept != "" {
				req.Header.Set("Accept", tc.accept)
			}
			got, err := parseImgSpec(req)
			if tc.wantErr {
				if err == nil {
					t.Fatalf("expected error, got %+v", got)
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if got.W != tc.wantW || got.Fit != tc.wantFit || got.Q != tc.wantQ || got.Fmt != tc.wantFmt || got.VaryAccept != tc.wantVary {
				t.Fatalf("got %+v, want W=%d Fit=%s Q=%d Fmt=%s Vary=%v", got, tc.wantW, tc.wantFit, tc.wantQ, tc.wantFmt, tc.wantVary)
			}
		})
	}
}

func TestThumbAllFormats(t *testing.T) {
	setupTestEnv(t)
	t.Logf("WebP backend: %s", webpBackendName())

	inputs := []struct {
		name string
		data []byte
	}{
		{"jpeg", makeTestJPEG(t, 800, 600)},
		{"png-alpha", makeTestPNG(t, 800, 600, 140)},
		{"gif-anim", makeTestAnimatedGIF(t, 480, 360)},
		{"webp-static", makeTestStaticWebP(t, 800, 600, 90)},
		{"webp-anim", makeTestAnimatedWebP(t, 400, 300)},
	}

	for _, in := range inputs {
		for _, fmtName := range []string{"webp", "jpeg"} {
			t.Run(in.name+"_"+fmtName, func(t *testing.T) {
				hash := "aa" + in.name + fmtName
				spec := imgSpec{Raw: "https://example.com/" + in.name, W: 180, Fit: "cover", Q: 72, Fmt: fmtName}
				out, ct, _, hit, err := getOrCreateThumb(hash, in.data, spec)
				if err != nil {
					t.Fatalf("getOrCreateThumb failed: %v", err)
				}
				if hit {
					t.Fatalf("expected initial miss")
				}
				if ct != formatContentType(fmtName) {
					t.Fatalf("content type = %s, want %s", ct, formatContentType(fmtName))
				}
				cfg, decFmt, err := image.DecodeConfig(bytes.NewReader(out))
				if err != nil {
					t.Fatalf("decode thumb config: %v", err)
				}
				if decFmt != fmtName {
					t.Fatalf("decoded format = %s, want %s", decFmt, fmtName)
				}
				if cfg.Width != 180 || cfg.Height != 180 {
					t.Fatalf("cover size = %dx%d, want 180x180", cfg.Width, cfg.Height)
				}
				if (in.name == "gif-anim" || in.name == "webp-anim") && len(out) >= len(in.data) {
					t.Fatalf("expected animated input (%d bytes) to shrink dramatically, got %d", len(in.data), len(out))
				}
				if in.name == "webp-anim" && fmtName == "webp" && isAnimatedWebP(out) {
					t.Fatalf("expected static webp thumb from animated webp input")
				}
			})
		}
	}

	t.Run("aspect_and_tall_cap", func(t *testing.T) {
		tallPNG := makeTestPNG(t, 600, 3600, 255)
		spec := imgSpec{Raw: "https://example.com/tall.png", W: 480, Fit: "w", Q: 76, Fmt: "webp"}
		out, _, _, _, err := getOrCreateThumb("bbtallpng", tallPNG, spec)
		if err != nil {
			t.Fatalf("tall png failed: %v", err)
		}
		cfg, _, err := image.DecodeConfig(bytes.NewReader(out))
		if err != nil {
			t.Fatal(err)
		}
		if cfg.Height > 480*3 {
			t.Fatalf("tall image height %d exceeds 3*W (%d)", cfg.Height, 480*3)
		}
		if cfg.Width != 240 || cfg.Height != 1440 {
			t.Fatalf("unexpected tall dimensions %dx%d, want 240x1440", cfg.Width, cfg.Height)
		}
	})

	t.Run("no_upscale_and_never_bloat", func(t *testing.T) {
		smallWebP := makeTestStaticWebP(t, 120, 90, 50)
		spec := imgSpec{Raw: "https://example.com/small.webp", W: 480, Fit: "w", Q: 90, Fmt: "webp"}
		out, _, _, _, err := getOrCreateThumb("ccsmallwebp", smallWebP, spec)
		if err != nil {
			t.Fatalf("small webp failed: %v", err)
		}
		cfg, _, err := image.DecodeConfig(bytes.NewReader(out))
		if err != nil {
			t.Fatal(err)
		}
		if cfg.Width != 120 || cfg.Height != 90 {
			t.Fatalf("image upscaled to %dx%d, want 120x90", cfg.Width, cfg.Height)
		}
		if len(out) > len(smallWebP) {
			t.Fatalf("never-bloat failed: out=%d > orig=%d", len(out), len(smallWebP))
		}
	})
}

func TestHandleImgHTTP(t *testing.T) {
	setupTestEnv(t)

	pngBytes := makeTestPNG(t, 640, 480, 255)
	var buf2 bytes.Buffer
	if err := png.Encode(&buf2, makePatternNRGBA(640, 480, 255, 110)); err != nil {
		t.Fatal(err)
	}
	pngBytes2 := buf2.Bytes()
	gifBytes := makeTestAnimatedGIF(t, 320, 240)
	badGIF := append([]byte("GIF89a"), bytes.Repeat([]byte("X"), 40)...)
	var pngHits atomic.Int64
	var dynamicV2 atomic.Bool

	srv := httptest.NewServer(stdhttp.HandlerFunc(func(w stdhttp.ResponseWriter, r *stdhttp.Request) {
		switch r.URL.Path {
		case "/a.png":
			pngHits.Add(1)
			w.Header().Set("Content-Type", "image/png")
			_, _ = w.Write(pngBytes)
		case "/dynamic.png":
			w.Header().Set("Content-Type", "image/png")
			if dynamicV2.Load() {
				_, _ = w.Write(pngBytes2)
			} else {
				_, _ = w.Write(pngBytes)
			}
		case "/anim.gif":
			w.Header().Set("Content-Type", "image/gif")
			_, _ = w.Write(gifBytes)
		case "/html.jpg":
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			_, _ = w.Write([]byte("<html><body>blocked</body></html>"))
		case "/corrupt.jpg":
			w.Header().Set("Content-Type", "image/jpeg")
			_, _ = w.Write([]byte("not-a-valid-image-payload-1234567890"))
		case "/badgif.gif":
			w.Header().Set("Content-Type", "image/gif")
			_, _ = w.Write(badGIF)
		default:
			w.WriteHeader(404)
		}
	}))
	defer srv.Close()

	// 1. Miss -> WebP
	req1 := httptest.NewRequest(stdhttp.MethodGet, "/api/img?u="+srv.URL+"/a.png?ver=1&w=180&fit=cover", nil)
	req1.Header.Set("Accept", "image/webp,*/*")
	rec1 := httptest.NewRecorder()
	handleImg(rec1, req1)
	if rec1.Code != 200 {
		t.Fatalf("status=%d body=%s", rec1.Code, rec1.Body.String())
	}
	if ct := rec1.Header().Get("Content-Type"); ct != "image/webp" {
		t.Fatalf("Content-Type=%q, want image/webp", ct)
	}
	if x := rec1.Header().Get("X-Img-Cache"); x != "miss" {
		t.Fatalf("X-Img-Cache=%q, want miss", x)
	}
	if v := rec1.Header().Get("Vary"); v != "Accept" {
		t.Fatalf("Vary=%q, want Accept", v)
	}
	if cc := rec1.Header().Get("Cache-Control"); !strings.Contains(cc, "immutable") {
		t.Fatalf("Cache-Control=%q, want immutable", cc)
	}
	etag := rec1.Header().Get("ETag")
	if etag == "" {
		t.Fatalf("expected non-empty ETag")
	}

	// 2. Hit
	req2 := httptest.NewRequest(stdhttp.MethodGet, "/api/img?u="+srv.URL+"/a.png?ver=1&w=180&fit=cover", nil)
	req2.Header.Set("Accept", "image/webp")
	rec2 := httptest.NewRecorder()
	handleImg(rec2, req2)
	if rec2.Code != 200 || rec2.Header().Get("X-Img-Cache") != "hit" {
		t.Fatalf("second req status=%d cache=%q", rec2.Code, rec2.Header().Get("X-Img-Cache"))
	}
	if !bytes.Equal(rec1.Body.Bytes(), rec2.Body.Bytes()) {
		t.Fatalf("cache hit bytes differ from miss")
	}
	if pngHits.Load() != 1 {
		t.Fatalf("upstream hits = %d, want 1", pngHits.Load())
	}

	// 3. 304 Not Modified
	req3 := httptest.NewRequest(stdhttp.MethodGet, "/api/img?u="+srv.URL+"/a.png?ver=1&w=180&fit=cover", nil)
	req3.Header.Set("Accept", "image/webp")
	req3.Header.Set("If-None-Match", etag)
	rec3 := httptest.NewRecorder()
	handleImg(rec3, req3)
	if rec3.Code != 304 || rec3.Body.Len() != 0 {
		t.Fatalf("304 check status=%d bodyLen=%d", rec3.Code, rec3.Body.Len())
	}

	// 4. JPEG negotiation without Accept: image/webp
	req4 := httptest.NewRequest(stdhttp.MethodGet, "/api/img?u="+srv.URL+"/anim.gif&w=180&fit=cover", nil)
	req4.Header.Set("Accept", "image/jpeg")
	rec4 := httptest.NewRecorder()
	handleImg(rec4, req4)
	if rec4.Code != 200 || rec4.Header().Get("Content-Type") != "image/jpeg" {
		t.Fatalf("jpeg fallback status=%d ct=%q", rec4.Code, rec4.Header().Get("Content-Type"))
	}

	// 5. HTML 200 upstream rejected with 502 and not cached
	htmlURL := srv.URL + "/html.jpg"
	req5 := httptest.NewRequest(stdhttp.MethodGet, "/api/img?u="+htmlURL+"&w=180", nil)
	rec5 := httptest.NewRecorder()
	handleImg(rec5, req5)
	if rec5.Code != 502 {
		t.Fatalf("html upstream status=%d, want 502", rec5.Code)
	}
	sum := sha1.Sum([]byte(htmlURL))
	if _, err := os.Stat(filepath.Join(mediaDir, hex.EncodeToString(sum[:10])+".jpg")); !os.IsNotExist(err) {
		t.Fatalf("html payload should not have been cached")
	}

	// 6. Non-image garbage bytes rejected with 502 and no-store
	req6 := httptest.NewRequest(stdhttp.MethodGet, "/api/img?u="+srv.URL+"/corrupt.jpg&w=180", nil)
	req6.Header.Set("Accept", "image/webp")
	rec6 := httptest.NewRecorder()
	handleImg(rec6, req6)
	if rec6.Code != 502 || rec6.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("corrupt reject status=%d cc=%q, want 502/no-store", rec6.Code, rec6.Header().Get("Cache-Control"))
	}

	// 6b. Truncated image header falls back to original bytes gracefully
	req6b := httptest.NewRequest(stdhttp.MethodGet, "/api/img?u="+srv.URL+"/badgif.gif&w=180", nil)
	req6b.Header.Set("Accept", "image/webp")
	rec6b := httptest.NewRecorder()
	handleImg(rec6b, req6b)
	if rec6b.Code != 200 || rec6b.Header().Get("X-Img-Cache") != "fallback" {
		t.Fatalf("corrupt fallback status=%d cache=%q", rec6b.Code, rec6b.Header().Get("X-Img-Cache"))
	}
	if !bytes.Equal(rec6b.Body.Bytes(), badGIF) {
		t.Fatalf("unexpected fallback body len=%d", rec6b.Body.Len())
	}

	// 7. Legacy media cache filename compatibility (<hash><ext> with short query suffix)
	legacyURL := srv.URL + "/legacy.png?v=1"
	legacySum := sha1.Sum([]byte(legacyURL))
	legacyName := hex.EncodeToString(legacySum[:10]) + ".png?v=1"
	if err := os.WriteFile(filepath.Join(mediaDir, legacyName), pngBytes, 0o644); err != nil {
		t.Fatal(err)
	}
	req7 := httptest.NewRequest(stdhttp.MethodGet, "/api/img?u="+legacyURL+"&w=180", nil)
	req7.Header.Set("Accept", "image/webp")
	rec7 := httptest.NewRecorder()
	handleImg(rec7, req7)
	if rec7.Code != 200 || rec7.Header().Get("Content-Type") != "image/webp" {
		t.Fatalf("legacy cache lookup failed: status=%d ct=%q", rec7.Code, rec7.Header().Get("Content-Type"))
	}

	// 8. refresh=1 purges stale origin and thumbnail cache
	dynURL := srv.URL + "/dynamic.png"
	req8a := httptest.NewRequest(stdhttp.MethodGet, "/api/img?u="+dynURL+"&w=180&fit=cover", nil)
	req8a.Header.Set("Accept", "image/webp")
	rec8a := httptest.NewRecorder()
	handleImg(rec8a, req8a)
	if rec8a.Code != 200 {
		t.Fatalf("dynamic v1 status=%d", rec8a.Code)
	}
	dynamicV2.Store(true)
	req8b := httptest.NewRequest(stdhttp.MethodGet, "/api/img?u="+dynURL+"&w=180&fit=cover&refresh=1", nil)
	req8b.Header.Set("Accept", "image/webp")
	rec8b := httptest.NewRecorder()
	handleImg(rec8b, req8b)
	if rec8b.Code != 200 || rec8b.Header().Get("X-Img-Cache") != "miss" {
		t.Fatalf("dynamic v2 refresh status=%d cache=%q", rec8b.Code, rec8b.Header().Get("X-Img-Cache"))
	}
	if bytes.Equal(rec8a.Body.Bytes(), rec8b.Body.Bytes()) {
		t.Fatalf("expected refreshed thumbnail to differ from v1")
	}
}

func TestConcurrentSingleflight(t *testing.T) {
	setupTestEnv(t)

	pngBytes := makeTestPNG(t, 640, 480, 255)
	var upstreamHits atomic.Int64
	var encodeCount atomic.Int64
	testBeforeEncode = func() {
		encodeCount.Add(1)
		time.Sleep(30 * time.Millisecond)
	}

	srv := httptest.NewServer(stdhttp.HandlerFunc(func(w stdhttp.ResponseWriter, r *stdhttp.Request) {
		upstreamHits.Add(1)
		time.Sleep(30 * time.Millisecond)
		w.Header().Set("Content-Type", "image/png")
		_, _ = w.Write(pngBytes)
	}))
	defer srv.Close()

	const workers = 16
	results := make([][]byte, workers)
	codes := make([]int, workers)
	var wg sync.WaitGroup
	start := make(chan struct{})

	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			<-start
			req := httptest.NewRequest(stdhttp.MethodGet, "/api/img?u="+srv.URL+"/burst.png&w=180&fit=cover", nil)
			req.Header.Set("Accept", "image/webp")
			rec := httptest.NewRecorder()
			handleImg(rec, req)
			codes[idx] = rec.Code
			results[idx] = rec.Body.Bytes()
		}(i)
	}
	close(start)
	wg.Wait()

	if upstreamHits.Load() != 1 {
		t.Fatalf("upstreamHits = %d, want 1", upstreamHits.Load())
	}
	if encodeCount.Load() != 1 {
		t.Fatalf("encodeCount = %d, want 1", encodeCount.Load())
	}
	for i := 0; i < workers; i++ {
		if codes[i] != 200 {
			t.Fatalf("worker %d status = %d", i, codes[i])
		}
		if len(results[i]) == 0 || !bytes.Equal(results[i], results[0]) {
			t.Fatalf("worker %d returned mismatched payload", i)
		}
	}
}

func TestGzipMiddleware(t *testing.T) {
	mux := stdhttp.NewServeMux()
	mux.HandleFunc("/api/threads", func(w stdhttp.ResponseWriter, r *stdhttp.Request) {
		writeJSON(w, map[string]any{"items": []string{strings.Repeat("a", 500)}}, 200)
	})
	mux.HandleFunc("/api/img", func(w stdhttp.ResponseWriter, r *stdhttp.Request) {
		w.Header().Set("Content-Type", "image/webp")
		_, _ = w.Write([]byte("RAWWEBP"))
	})
	mux.HandleFunc("/api/nocontent", func(w stdhttp.ResponseWriter, r *stdhttp.Request) {
		w.WriteHeader(stdhttp.StatusNoContent)
	})

	h := gzipMiddleware(mux)

	// 1. JSON gets gzipped
	req1 := httptest.NewRequest(stdhttp.MethodGet, "/api/threads", nil)
	req1.Header.Set("Accept-Encoding", "gzip, deflate")
	rec1 := httptest.NewRecorder()
	h.ServeHTTP(rec1, req1)
	if rec1.Code != 200 || rec1.Header().Get("Content-Encoding") != "gzip" {
		t.Fatalf("expected gzip response, code=%d ce=%q", rec1.Code, rec1.Header().Get("Content-Encoding"))
	}
	gr, err := gzip.NewReader(bytes.NewReader(rec1.Body.Bytes()))
	if err != nil {
		t.Fatalf("invalid gzip stream: %v", err)
	}
	decoded, err := io.ReadAll(gr)
	_ = gr.Close()
	if err != nil {
		t.Fatalf("gzip read err: %v", err)
	}
	var payload map[string]any
	if err := json.Unmarshal(decoded, &payload); err != nil {
		t.Fatalf("invalid json after gunzip: %v", err)
	}

	// 2. /api/img is NOT gzipped
	req2 := httptest.NewRequest(stdhttp.MethodGet, "/api/img", nil)
	req2.Header.Set("Accept-Encoding", "gzip")
	rec2 := httptest.NewRecorder()
	h.ServeHTTP(rec2, req2)
	if rec2.Header().Get("Content-Encoding") != "" || rec2.Body.String() != "RAWWEBP" {
		t.Fatalf("/api/img should not be gzipped: ce=%q body=%q", rec2.Header().Get("Content-Encoding"), rec2.Body.String())
	}

	// 3. 204 writes empty body and no gzip header
	req3 := httptest.NewRequest(stdhttp.MethodGet, "/api/nocontent", nil)
	req3.Header.Set("Accept-Encoding", "gzip")
	rec3 := httptest.NewRecorder()
	h.ServeHTTP(rec3, req3)
	if rec3.Code != 204 || rec3.Header().Get("Content-Encoding") != "" || rec3.Body.Len() != 0 {
		t.Fatalf("204 check failed: code=%d ce=%q len=%d", rec3.Code, rec3.Header().Get("Content-Encoding"), rec3.Body.Len())
	}
}

func TestRealMediaSample(t *testing.T) {
	realDir := os.Getenv("SHT_TEST_MEDIA")
	if realDir == "" {
		t.Skip("set SHT_TEST_MEDIA to test local samples")
	}
	entries, err := os.ReadDir(realDir)
	if err != nil {
		t.Skipf("real media dir unavailable (%v)", err)
	}

	setupTestEnv(t)

	pick := map[string]string{}
	for _, e := range entries {
		if e.IsDir() {
			continue
		}
		ext := strings.ToLower(filepath.Ext(e.Name()))
		switch ext {
		case ".gif", ".png", ".webp", ".jpg":
			if _, ok := pick[ext]; !ok {
				pick[ext] = filepath.Join(realDir, e.Name())
			}
		}
		if len(pick) == 4 {
			break
		}
	}
	if len(pick) == 0 {
		t.Skip("no sample media files found")
	}

	for _, ext := range []string{".gif", ".png", ".webp", ".jpg"} {
		p, ok := pick[ext]
		if !ok {
			continue
		}
		orig, err := os.ReadFile(p)
		if err != nil {
			t.Fatalf("read %s: %v", p, err)
		}
		for _, spec := range []imgSpec{
			{W: 180, Fit: "cover", Q: 72, Fmt: "webp"},
			{W: 480, Fit: "w", Q: 76, Fmt: "webp"},
		} {
			start := time.Now()
			out, _, _, _, err := getOrCreateThumb("real"+strings.TrimPrefix(ext, "."), orig, spec)
			elapsed := time.Since(start)
			if err != nil {
				t.Fatalf("real sample %s (w=%d) failed: %v", filepath.Base(p), spec.W, err)
			}
			ratio := float64(len(out)) / float64(len(orig)) * 100
			t.Logf("sample %-25s w=%-3d %-5s orig=%7.1fKB -> thumb=%6.1fKB (%.2f%%) in %v",
				filepath.Base(p), spec.W, spec.Fit, float64(len(orig))/1024, float64(len(out))/1024, ratio, elapsed.Round(time.Millisecond))
		}
	}
}
