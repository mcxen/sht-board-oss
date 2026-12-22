package main

import (
	"bytes"
	"compress/gzip"
	"crypto/sha1"
	"encoding/hex"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/draw"
	_ "image/gif"
	"image/jpeg"
	_ "image/png"
	"io"
	"log"
	"math"
	stdhttp "net/http"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/gen2brain/webp"
	xdraw "golang.org/x/image/draw"
	"golang.org/x/sync/singleflight"
)

const (
	maxDecodePixels int64 = 40_000_000
	webpMethod            = 4
)

var (
	thumbsDir        string
	originSF         singleflight.Group
	thumbSF          singleflight.Group
	encodeSem        = make(chan struct{}, max(2, min(runtime.NumCPU(), 6)))
	downloadSem      = make(chan struct{}, 8)
	testBeforeEncode func()

	gzipWriterPool = sync.Pool{
		New: func() any {
			w, _ := gzip.NewWriterLevel(io.Discard, gzip.BestSpeed)
			return w
		},
	}

	thumbDarkBG = color.RGBA{R: 20, G: 20, B: 24, A: 255}
)

type imgSpec struct {
	Raw        string
	W          int
	Fit        string // "w" or "cover"
	Q          int
	Fmt        string // "webp" or "jpeg"
	VaryAccept bool
	Refresh    bool
}

func webpBackendName() string {
	if webp.Dynamic() == nil {
		return "libwebp (dynamic)"
	}
	return "libwebp (embedded wasm)"
}

func parseImgSpec(r *stdhttp.Request) (imgSpec, error) {
	q := r.URL.Query()
	raw := strings.TrimSpace(q.Get("u"))
	if !strings.HasPrefix(raw, "http://") && !strings.HasPrefix(raw, "https://") {
		return imgSpec{}, errors.New("bad url")
	}
	spec := imgSpec{
		Raw:     raw,
		Fit:     "w",
		Refresh: q.Get("refresh") == "1",
	}

	w, _ := strconv.Atoi(q.Get("w"))
	if w <= 0 {
		return spec, nil
	}

	var defaultQ int
	switch {
	case w <= 96:
		spec.W = 96
		defaultQ = 55
	case w <= 180:
		spec.W = 180
		defaultQ = 72
	case w <= 480:
		spec.W = 480
		defaultQ = 76
	default:
		spec.W = 1280
		defaultQ = 82
	}

	if strings.EqualFold(strings.TrimSpace(q.Get("fit")), "cover") {
		spec.Fit = "cover"
	}

	if reqQ, _ := strconv.Atoi(q.Get("q")); reqQ > 0 {
		reqQ = min(max(reqQ, 30), 92)
		spec.Q = ((reqQ + 2) / 5) * 5
	} else {
		spec.Q = defaultQ
	}

	reqFmt := strings.ToLower(strings.TrimSpace(q.Get("fmt")))
	switch reqFmt {
	case "webp":
		spec.Fmt = "webp"
	case "jpeg", "jpg":
		spec.Fmt = "jpeg"
	default:
		spec.VaryAccept = true
		if strings.Contains(strings.ToLower(r.Header.Get("Accept")), "image/webp") {
			spec.Fmt = "webp"
		} else {
			spec.Fmt = "jpeg"
		}
	}

	return spec, nil
}

func urlHashHex(raw string) string {
	sum := sha1.Sum([]byte(raw))
	return hex.EncodeToString(sum[:10])
}

func urlLegacyExt(raw string) string {
	ext := filepath.Ext(raw)
	if len(ext) > 8 || ext == "" {
		return ".jpg"
	}
	return ext
}

func purgeThumbsForHash(hashHex string) {
	if thumbsDir == "" || len(hashHex) < 2 {
		return
	}
	dir := filepath.Join(thumbsDir, hashHex[:2])
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	prefix := hashHex + "_"
	for _, e := range entries {
		if !e.IsDir() && strings.HasPrefix(e.Name(), prefix) {
			_ = os.Remove(filepath.Join(dir, e.Name()))
		}
	}
}

func purgeThumbsForURL(raw string) {
	purgeThumbsForHash(urlHashHex(raw))
}

func writeFileAtomic(dst string, data []byte) error {
	dir := filepath.Dir(dst)
	tmp, err := os.CreateTemp(dir, ".tmp-*")
	if err != nil {
		return err
	}
	tmpName := tmp.Name()
	cleanup := true
	defer func() {
		if cleanup {
			_ = tmp.Close()
			_ = os.Remove(tmpName)
		}
	}()

	if _, err := tmp.Write(data); err != nil {
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Chmod(tmpName, 0o644); err != nil {
		return err
	}
	if err := os.Rename(tmpName, dst); err != nil {
		return err
	}
	cleanup = false
	return nil
}

func readCachedOrigin(cleanPath, hashHex, cleanExt, legacyExt string) ([]byte, string, bool) {
	if b, err := os.ReadFile(cleanPath); err == nil {
		if ct, ok := detectImageType(b); ok {
			return b, ct, true
		}
		_ = os.Remove(cleanPath)
		purgeThumbsForHash(hashHex)
	}
	if legacyExt != cleanExt {
		lp := filepath.Join(mediaDir, hashHex+legacyExt)
		if b, err := os.ReadFile(lp); err == nil {
			if ct, ok := detectImageType(b); ok {
				return b, ct, true
			}
			_ = os.Remove(lp)
			purgeThumbsForHash(hashHex)
		}
	}
	return nil, "", false
}

type originResult struct {
	data []byte
	ct   string
}

func fetchOriginImage(raw string, refresh bool) (hashHex string, ct string, data []byte, err error) {
	hashHex = urlHashHex(raw)
	cleanPath, cleanExt := mediaCachePath(raw)
	legacyExt := urlLegacyExt(raw)

	if !refresh {
		if b, foundCT, ok := readCachedOrigin(cleanPath, hashHex, cleanExt, legacyExt); ok {
			return hashHex, foundCT, b, nil
		}
	}

	sfKey := hashHex
	if refresh {
		sfKey = hashHex + ":refresh"
	}

	v, err, _ := originSF.Do(sfKey, func() (any, error) {
		if !refresh {
			if b, foundCT, ok := readCachedOrigin(cleanPath, hashHex, cleanExt, legacyExt); ok {
				return originResult{data: b, ct: foundCT}, nil
			}
		}

		cands := imageCandidates(raw)
		for i, cand := range cands {
			attempts := 1
			if i == 0 {
				attempts = 2
			}
			for a := 0; a < attempts; a++ {
				downloadSem <- struct{}{}
				b, foundCT, err := downloadImage(cand)
				<-downloadSem
				if err == nil {
					if wErr := writeFileAtomic(cleanPath, b); wErr != nil {
						log.Printf("write origin cache %s: %v", cleanPath, wErr)
					}
					if refresh {
						purgeThumbsForHash(hashHex)
					}
					return originResult{data: b, ct: foundCT}, nil
				}
				if a+1 < attempts {
					time.Sleep(250 * time.Millisecond)
				}
			}
		}
		return nil, errors.New("img fail")
	})
	if err != nil {
		return hashHex, "", nil, err
	}
	res := v.(originResult)
	return hashHex, res.ct, res.data, nil
}

func isAnimatedWebP(b []byte) bool {
	if len(b) < 21 || string(b[:4]) != "RIFF" || string(b[8:12]) != "WEBP" {
		return false
	}
	if string(b[12:16]) == "VP8X" && (b[20]&0x02) != 0 {
		return true
	}
	head := b[:min(len(b), 128)]
	return bytes.Contains(head, []byte("ANIM"))
}

func resizeImage(src image.Image, targetW int, fit string) (image.Image, bool) {
	b := src.Bounds()
	srcW, srcH := b.Dx(), b.Dy()
	if srcW <= 0 || srcH <= 0 {
		return src, false
	}

	if fit == "cover" {
		side := min(srcW, srcH)
		x0 := b.Min.X + (srcW-side)/2
		y0 := b.Min.Y + (srcH-side)/2
		cropRect := image.Rect(x0, y0, x0+side, y0+side)
		dstSide := min(side, targetW)
		if dstSide == srcW && dstSide == srcH && b.Min == (image.Point{}) {
			return src, false
		}
		dst := image.NewNRGBA(image.Rect(0, 0, dstSide, dstSide))
		xdraw.CatmullRom.Scale(dst, dst.Bounds(), src, cropRect, xdraw.Src, nil)
		return dst, dstSide != srcW || dstSide != srcH
	}

	dstW, dstH := srcW, srcH
	if dstW > targetW {
		dstW = targetW
		dstH = max(1, int(math.Round(float64(srcH)*float64(targetW)/float64(srcW))))
	}
	maxH := targetW * 3
	if dstH > maxH {
		origDstH := dstH
		dstH = maxH
		dstW = max(1, int(math.Round(float64(dstW)*float64(maxH)/float64(origDstH))))
	}
	if dstW == srcW && dstH == srcH {
		if b.Min == (image.Point{}) {
			return src, false
		}
		dst := image.NewNRGBA(image.Rect(0, 0, dstW, dstH))
		draw.Draw(dst, dst.Bounds(), src, b.Min, draw.Src)
		return dst, false
	}

	dst := image.NewNRGBA(image.Rect(0, 0, dstW, dstH))
	xdraw.CatmullRom.Scale(dst, dst.Bounds(), src, b, xdraw.Src, nil)
	return dst, true
}

func toOpaqueRGBA(src image.Image) image.Image {
	b := src.Bounds()
	dst := image.NewRGBA(image.Rect(0, 0, b.Dx(), b.Dy()))
	draw.Draw(dst, dst.Bounds(), image.NewUniform(thumbDarkBG), image.Point{}, draw.Src)
	draw.Draw(dst, dst.Bounds(), src, b.Min, draw.Over)
	return dst
}

func formatContentType(fmtName string) string {
	if fmtName == "webp" {
		return "image/webp"
	}
	return "image/jpeg"
}

type thumbResult struct {
	data     []byte
	ct       string
	cacheKey string
}

func getOrCreateThumb(hashHex string, origBytes []byte, spec imgSpec) (data []byte, ct string, cacheKey string, hit bool, err error) {
	if len(origBytes) == 0 {
		return nil, "", "", false, errors.New("empty origin bytes")
	}

	cacheKey = fmt.Sprintf("%s_w%d_%s_q%d.%s", hashHex, spec.W, spec.Fit, spec.Q, spec.Fmt)
	thumbPath := filepath.Join(thumbsDir, hashHex[:2], cacheKey)
	ct = formatContentType(spec.Fmt)

	if b, err := os.ReadFile(thumbPath); err == nil && len(b) > 0 {
		return b, ct, cacheKey, true, nil
	}

	v, err, _ := thumbSF.Do(cacheKey, func() (any, error) {
		if b, err := os.ReadFile(thumbPath); err == nil && len(b) > 0 {
			return thumbResult{data: b, ct: ct, cacheKey: cacheKey}, nil
		}

		encodeSem <- struct{}{}
		defer func() { <-encodeSem }()
		if testBeforeEncode != nil {
			testBeforeEncode()
		}

		cfg, origFormat, err := image.DecodeConfig(bytes.NewReader(origBytes))
		if err != nil {
			return nil, fmt.Errorf("decode config: %w", err)
		}
		if cfg.Width <= 0 || cfg.Height <= 0 || int64(cfg.Width)*int64(cfg.Height) > maxDecodePixels {
			return nil, fmt.Errorf("invalid or oversized dimensions %dx%d", cfg.Width, cfg.Height)
		}

		src, _, err := image.Decode(bytes.NewReader(origBytes))
		if err != nil {
			return nil, fmt.Errorf("decode image: %w", err)
		}

		dst, resized := resizeImage(src, spec.W, spec.Fit)
		var buf bytes.Buffer
		switch spec.Fmt {
		case "webp":
			if err := webp.Encode(&buf, dst, webp.Options{Quality: spec.Q, Method: webpMethod}); err != nil {
				return nil, fmt.Errorf("encode webp: %w", err)
			}
		case "jpeg":
			encSrc := dst
			if origFormat != "jpeg" {
				encSrc = toOpaqueRGBA(dst)
			}
			if err := jpeg.Encode(&buf, encSrc, &jpeg.Options{Quality: spec.Q}); err != nil {
				return nil, fmt.Errorf("encode jpeg: %w", err)
			}
		default:
			return nil, fmt.Errorf("unsupported format %s", spec.Fmt)
		}

		out := buf.Bytes()
		isAnim := origFormat == "gif" || (origFormat == "webp" && isAnimatedWebP(origBytes))
		if !isAnim && origFormat == spec.Fmt && !resized && len(out) >= len(origBytes) {
			out = origBytes
		}

		if err := os.MkdirAll(filepath.Dir(thumbPath), 0o755); err == nil {
			if wErr := writeFileAtomic(thumbPath, out); wErr != nil {
				log.Printf("write thumb cache %s: %v", thumbPath, wErr)
			}
		}

		return thumbResult{data: out, ct: ct, cacheKey: cacheKey}, nil
	})
	if err != nil {
		return nil, "", cacheKey, false, err
	}
	res := v.(thumbResult)
	return res.data, res.ct, res.cacheKey, false, nil
}

func handleImg(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	spec, err := parseImgSpec(r)
	if err != nil {
		stdhttp.Error(w, "bad url", 400)
		return
	}

	hashHex, origCT, origBytes, err := fetchOriginImage(spec.Raw, spec.Refresh)
	if err != nil {
		w.Header().Set("Cache-Control", "no-store")
		stdhttp.Error(w, "img fail", 502)
		return
	}

	if spec.W == 0 {
		etag := fmt.Sprintf("\"%s-orig-%d\"", hashHex, len(origBytes))
		w.Header().Set("X-Img-Cache", "orig")
		serveImgBytes(w, r, origCT, etag, "public, max-age=604800, immutable", false, origBytes)
		return
	}

	out, ct, cacheKey, hit, err := getOrCreateThumb(hashHex, origBytes, spec)
	if err != nil {
		log.Printf("thumb fallback %s: %v", hashHex, err)
		etag := fmt.Sprintf("\"%s-fb-%d\"", hashHex, len(origBytes))
		w.Header().Set("X-Img-Cache", "fallback")
		serveImgBytes(w, r, origCT, etag, "public, max-age=3600", spec.VaryAccept, origBytes)
		return
	}

	etag := fmt.Sprintf("\"%s-%d\"", cacheKey, len(out))
	if hit {
		w.Header().Set("X-Img-Cache", "hit")
	} else {
		w.Header().Set("X-Img-Cache", "miss")
	}
	w.Header().Set("X-Img-Orig-Size", strconv.Itoa(len(origBytes)))
	serveImgBytes(w, r, ct, etag, "public, max-age=604800, immutable", spec.VaryAccept, out)
}

func serveImgBytes(w stdhttp.ResponseWriter, r *stdhttp.Request, ct, etag, cacheCtrl string, varyAccept bool, b []byte) {
	if varyAccept {
		w.Header().Add("Vary", "Accept")
	}
	w.Header().Set("ETag", etag)
	w.Header().Set("Cache-Control", cacheCtrl)

	if strings.TrimSpace(r.Header.Get("If-None-Match")) == etag {
		w.WriteHeader(stdhttp.StatusNotModified)
		return
	}

	w.Header().Set("Content-Type", ct)
	w.Header().Set("Content-Length", strconv.Itoa(len(b)))
	w.WriteHeader(stdhttp.StatusOK)
	_, _ = w.Write(b)
}

type gzipResponseWriter struct {
	stdhttp.ResponseWriter
	gz          *gzip.Writer
	wroteHeader bool
	skipGzip    bool
}

func (g *gzipResponseWriter) WriteHeader(code int) {
	if g.wroteHeader {
		return
	}
	g.wroteHeader = true
	if code == stdhttp.StatusNoContent || code == stdhttp.StatusNotModified {
		g.skipGzip = true
		g.ResponseWriter.WriteHeader(code)
		return
	}
	h := g.Header()
	h.Del("Content-Length")
	h.Set("Content-Encoding", "gzip")
	h.Add("Vary", "Accept-Encoding")
	gz := gzipWriterPool.Get().(*gzip.Writer)
	gz.Reset(g.ResponseWriter)
	g.gz = gz
	g.ResponseWriter.WriteHeader(code)
}

func (g *gzipResponseWriter) Write(p []byte) (int, error) {
	if !g.wroteHeader {
		g.WriteHeader(stdhttp.StatusOK)
	}
	if g.skipGzip || g.gz == nil {
		return g.ResponseWriter.Write(p)
	}
	return g.gz.Write(p)
}

func (g *gzipResponseWriter) Close() {
	if g.gz != nil {
		_ = g.gz.Close()
		g.gz.Reset(io.Discard)
		gzipWriterPool.Put(g.gz)
		g.gz = nil
	}
}

func (g *gzipResponseWriter) Unwrap() stdhttp.ResponseWriter {
	return g.ResponseWriter
}

func gzipMiddleware(next stdhttp.Handler) stdhttp.Handler {
	return stdhttp.HandlerFunc(func(w stdhttp.ResponseWriter, r *stdhttp.Request) {
		if r.URL.Path == "/api/img" ||
			(r.Method != stdhttp.MethodGet && r.Method != stdhttp.MethodPost) ||
			!strings.Contains(r.Header.Get("Accept-Encoding"), "gzip") {
			next.ServeHTTP(w, r)
			return
		}
		gw := &gzipResponseWriter{ResponseWriter: w}
		defer gw.Close()
		next.ServeHTTP(gw, r)
	})
}
