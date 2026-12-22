package main

import (
	"bytes"
	"crypto/sha1"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"regexp"
	"runtime"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"

	"github.com/PuerkitoBio/goquery"
	fhttp "github.com/bogdanfinn/fhttp"
	tls_client "github.com/bogdanfinn/tls-client"
	"github.com/bogdanfinn/tls-client/profiles"
	stdhttp "net/http"
)

const (
	port      = "6970"
	pollEvery = 3 * time.Minute
)

var (
	skipImg = regexp.MustCompile(`(?i)none\.gif|static/image/(smiley|common|hrline|filetype)|/hrline/|/smiley/|/filetype/`)
	ed2kRe  = regexp.MustCompile(`ed2k://\|file\|[^\s<>"']+`)
	magRe   = regexp.MustCompile(`magnet:\?[A-Za-z0-9\-._~:/?#\[\]@!$&'()*+,;=%]+`)
	tagRe   = regexp.MustCompile(`<[^>]+>`)
	cfRe    = regexp.MustCompile(`(?i)<a[^>]*class="[^"]*__cf_email__[^"]*"[^>]*data-cfemail="([^"]+)"[^>]*>[\s\S]*?</a>`)
)

type Link struct {
	Type     string `json:"type"`
	URL      string `json:"url"`
	Password string `json:"password,omitempty"`
	Code     string `json:"code,omitempty"`
}

type SaleBox struct {
	Price   int    `json:"price"`
	Buyers  int    `json:"buyers,omitempty"`
	Summary string `json:"summary"`
	BuyURL  string `json:"buyUrl,omitempty"`
	Locked  bool   `json:"locked"`
}

type Post struct {
	PID    string   `json:"pid"`
	Floor  string   `json:"floor"`
	Author string   `json:"author"`
	Time   string   `json:"time,omitempty"`
	Text   string   `json:"text"`
	Images []string `json:"images,omitempty"`
	Links  []Link   `json:"links,omitempty"`
	Sale   *SaleBox `json:"sale,omitempty"`
	Latest bool     `json:"latest,omitempty"`
	Best   bool     `json:"best,omitempty"`
}

type Thread struct {
	TID        string   `json:"tid"`
	Title      string   `json:"title"`
	Type       string   `json:"type"`
	Href       string   `json:"href"`
	Author     string   `json:"author"`
	Images     []string `json:"images"`
	Links      []Link   `json:"links"`
	Posts      []Post   `json:"posts,omitempty"`
	PostTime   string   `json:"postTime,omitempty"`
	FetchedAt  int64    `json:"fetchedAt"`
	ListPage   int      `json:"listPage"`
	HasPan     bool     `json:"hasPan,omitempty"`
	HasBest    bool     `json:"hasBest,omitempty"`
	HasAnswer  bool     `json:"hasAnswer,omitempty"`
	SalePrice  int      `json:"salePrice,omitempty"`
	SaleLocked bool     `json:"saleLocked,omitempty"`
}

type Store struct {
	mu          sync.RWMutex
	Threads     map[string]*Thread `json:"threads"`
	Order       []string           `json:"order"`
	CrawledPage int                `json:"crawledPage"`
	LastSync    int64              `json:"lastSync"`
	Status      string             `json:"status"`
}

type Session struct {
	UA      string `json:"ua"`
	Cookies []struct {
		Name  string `json:"name"`
		Value string `json:"value"`
	} `json:"cookies"`
}

var (
	rootDir     = "."
	dataDir     string
	mediaDir    string
	dbPath      string
	store       = &Store{Threads: map[string]*Thread{}, Status: "启动中"}
	client      tls_client.HttpClient
	imgClient   tls_client.HttpClient
	activeProxy string
	ua          = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36"
	queue       []string
	qmu         sync.Mutex
	shtPumping  atomic.Bool
	shtRetry    = map[string]int{}
	shtStatus   = "启动中"
	shtLast     int64
	spStatus    = "启动中"
	spLast      int64
	refetchMu   sync.Mutex
	refetchWait = map[string]chan struct{}{}
	refetchAt   = map[string]time.Time{}
)

func resolveProxyURL() string {
	if raw := strings.TrimSpace(os.Getenv("SHT_PROXY")); raw != "" {
		low := strings.ToLower(raw)
		if low == "direct" || low == "none" || low == "off" {
			return ""
		}
		if !strings.Contains(raw, "://") {
			return "http://" + raw
		}
		return raw
	}
	for _, key := range []string{"HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"} {
		if raw := strings.TrimSpace(os.Getenv(key)); raw != "" {
			if !strings.Contains(raw, "://") {
				return "http://" + raw
			}
			return raw
		}
	}
	if runtime.GOOS == "darwin" {
		if out, err := exec.Command("scutil", "--proxy").Output(); err == nil {
			kv := map[string]string{}
			for _, line := range strings.Split(string(out), "\n") {
				parts := strings.SplitN(line, ":", 2)
				if len(parts) != 2 {
					continue
				}
				kv[strings.TrimSpace(parts[0])] = strings.TrimSpace(parts[1])
			}
			cands := []struct {
				enable, hostKey, portKey, scheme string
			}{
				{"HTTPEnable", "HTTPProxy", "HTTPPort", "http"},
				{"HTTPSEnable", "HTTPSProxy", "HTTPSPort", "http"},
				{"SOCKSEnable", "SOCKSProxy", "SOCKSPort", "socks5"},
			}
			for _, c := range cands {
				if kv[c.enable] == "1" && kv[c.hostKey] != "" && kv[c.portKey] != "" {
					hp := net.JoinHostPort(kv[c.hostKey], kv[c.portKey])
					if conn, err := net.DialTimeout("tcp", hp, 500*time.Millisecond); err == nil {
						_ = conn.Close()
						return c.scheme + "://" + hp
					}
				}
			}
		}
	}
	return ""
}

func newTLSClient(jar tls_client.CookieJar, timeout int, followRedirects bool, proxyURL string) (tls_client.HttpClient, error) {
	opts := []tls_client.HttpClientOption{
		tls_client.WithTimeoutSeconds(timeout),
		tls_client.WithClientProfile(profiles.Chrome_152),
		tls_client.WithCookieJar(jar),
	}
	if !followRedirects {
		opts = append(opts, tls_client.WithNotFollowRedirects())
	}
	if proxyURL != "" {
		opts = append(opts, tls_client.WithProxyUrl(proxyURL))
	}
	return tls_client.NewHttpClient(tls_client.NewNoopLogger(), opts...)
}

func main() {
	if err := runBoard(); err != nil {
		log.Fatal(err)
	}
}

func runBoard() error {
	if err := configureSources(); err != nil {
		return err
	}
	if d, err := os.Getwd(); err == nil {
		rootDir = d
	}
	dataDir = filepath.Join(rootDir, "data")
	mediaDir = filepath.Join(dataDir, "media")
	thumbsDir = filepath.Join(dataDir, "thumbs")
	dbPath = filepath.Join(dataDir, "threads.json")
	os.MkdirAll(mediaDir, 0o755)
	os.MkdirAll(thumbsDir, 0o755)
	openDB()
	loadThreadsFromDB()
	if len(store.Order) == 0 {
		loadDB()
	}
	var core *clashCore
	var stopped <-chan struct{}
	if binary := strings.TrimSpace(os.Getenv("SHT_CLASH_BIN")); binary != "" {
		var err error
		core, err = startClash(binary, filepath.Join(dataDir, "clash"))
		if err != nil {
			return err
		}
		defer core.close()
		stopped = core.done
		activeProxy = core.proxyURL
	} else {
		activeProxy = resolveProxyURL()
	}
	jar := tls_client.NewCookieJar()
	c, err := newTLSClient(jar, 30, false, activeProxy)
	if err != nil {
		return err
	}
	ic, err := newTLSClient(jar, 25, true, activeProxy)
	if err != nil {
		return err
	}
	client = c
	imgClient = ic
	loadSession()
	initSiteB(activeProxy)
	startSync := func() {
		if host != "" {
			go crawlLoop()
			go pollLoop()
		}
		if spReady {
			go spCrawlLoop()
			go spPollLoop()
		}
	}
	if host == "" {
		shtStatus = "未配置站点 A，当前仅浏览离线数据"
	}
	if !spReady {
		spStatus = "未配置站点 B 或缺少会话"
	}
	if core != nil && core.profile.Selected == "REJECT" {
		if host != "" {
			shtStatus = "请在设置中选择 Clash 出口"
		}
		if spReady {
			spStatus = "请在设置中选择 Clash 出口"
		}
		core.startSync = startSync
	} else {
		startSync()
	}

	mux := stdhttp.NewServeMux()
	mux.HandleFunc("/api/status", handleStatus)
	mux.HandleFunc("/api/threads", handleThreads)
	mux.HandleFunc("/api/thread", handleThread)
	mux.HandleFunc("/api/sync", handleSync)
	mux.HandleFunc("/api/sync-log", handleSyncLog)
	mux.HandleFunc("/api/img", handleImg)
	mux.HandleFunc("/api/history", handleHistory)
	mux.HandleFunc("/api/favorites", handleFavorites)
	mux.HandleFunc("/api/buy", handleBuy)
	mux.HandleFunc("/api/prefs", handlePrefs)
	mux.HandleFunc("/api/clash", core.serve)
	dist := filepath.Join(rootDir, "dist")
	if st, err := os.Stat(dist); err == nil && st.IsDir() {
		mux.Handle("/", stdhttp.FileServer(stdhttp.Dir(dist)))
	}

	addr := strings.TrimSpace(os.Getenv("SHT_LISTEN"))
	if addr == "" {
		addr = "127.0.0.1:" + port
	}
	if core != nil {
		fmt.Println("sht-board proxy: GoClashCore (Mihomo)")
	} else if activeProxy != "" {
		fmt.Println("sht-board proxy:", proxyLabel())
	} else {
		fmt.Println("sht-board proxy: direct")
	}
	fmt.Printf("sht-board http://%s (webp: %s)\n", addr, webpBackendName())
	server := &stdhttp.Server{Addr: addr, Handler: cors(gzipMiddleware(mux))}
	defer server.Close()
	signals := make(chan os.Signal, 1)
	signal.Notify(signals, os.Interrupt, syscall.SIGTERM)
	defer signal.Stop(signals)
	served := make(chan error, 1)
	go func() { served <- server.ListenAndServe() }()
	select {
	case err := <-served:
		return err
	case <-stopped:
		return fmt.Errorf("Mihomo 意外退出，已停止看板以避免绕过代理")
	case <-signals:
		return nil
	}
}

func proxyLabel() string {
	if os.Getenv("SHT_CLASH_BIN") != "" {
		return "GoClashCore (Mihomo)"
	}
	if addr, err := url.Parse(activeProxy); err == nil && addr.Host != "" {
		return addr.Scheme + "://" + addr.Host
	}
	return ""
}

func cors(next stdhttp.Handler) stdhttp.Handler {
	return stdhttp.HandlerFunc(func(w stdhttp.ResponseWriter, r *stdhttp.Request) {
		if r.URL.Path == "/api/clash" {
			next.ServeHTTP(w, r)
			return
		}
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		if r.Method == stdhttp.MethodOptions {
			w.WriteHeader(204)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func loadSession() {
	if host == "" {
		return
	}
	b, err := os.ReadFile(filepath.Join(dataDir, "session.json"))
	if err != nil {
		return
	}
	var s Session
	if json.Unmarshal(b, &s) != nil {
		return
	}
	if s.UA != "" {
		ua = s.UA
	}
	u, _ := url.Parse(host)
	var cs []*fhttp.Cookie
	for _, c := range s.Cookies {
		cs = append(cs, &fhttp.Cookie{Name: c.Name, Value: c.Value, Domain: u.Hostname(), Path: "/"})
	}
	client.SetCookies(u, cs)
}

func loadDB() {
	b, err := os.ReadFile(dbPath)
	if err != nil {
		return
	}
	_ = json.Unmarshal(b, store)
	if store.Threads == nil {
		store.Threads = map[string]*Thread{}
	}
}

func saveDB() {
	store.mu.RLock()
	b, _ := json.MarshalIndent(store, "", "  ")
	store.mu.RUnlock()
	_ = os.WriteFile(dbPath, b, 0o644)
}

func setStatus(s string) {
	setForumStatus("", s)
}

func setForumStatus(forum, s string) {
	now := time.Now().UnixMilli()
	store.mu.Lock()
	defer store.mu.Unlock()
	store.Status = s
	store.LastSync = now
	if forum == "sp" {
		spStatus = s
		spLast = now
		return
	}
	if forum == "sht" {
		shtStatus = s
		shtLast = now
	}
}

func enqueueSht(tid string) {
	if tid == "" || isSPTid(tid) {
		return
	}
	qmu.Lock()
	defer qmu.Unlock()
	for _, id := range queue {
		if id == tid {
			return
		}
	}
	queue = append(queue, tid)
}

func requeueMissingSht() int {
	var ids []string
	store.mu.RLock()
	for _, id := range store.Order {
		if isSPTid(id) {
			continue
		}
		t := store.Threads[id]
		if t != nil && len(t.Images) == 0 {
			ids = append(ids, id)
		}
	}
	store.mu.RUnlock()
	for _, id := range ids {
		enqueueSht(id)
	}
	return len(ids)
}

func ensureShtPump() {
	if !shtPumping.CompareAndSwap(false, true) {
		return
	}
	go func() {
		defer func() {
			shtPumping.Store(false)
			qmu.Lock()
			left := len(queue)
			qmu.Unlock()
			if left > 0 {
				ensureShtPump()
			}
		}()
		pumpDetails()
	}()
}

func fetchHTML(rawURL string) (string, error) {
	return fetchHTMLDepth(rawURL, 0)
}

func fetchHTMLDepth(rawURL string, depth int) (string, error) {
	if depth > 5 {
		return "", fmt.Errorf("too many redirects")
	}
	req, err := fhttp.NewRequest(fhttp.MethodGet, rawURL, nil)
	if err != nil {
		return "", err
	}
	req.Header = fhttp.Header{
		"accept":          {"text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8"},
		"accept-language": {"zh-CN,zh;q=0.9,en;q=0.8"},
		"user-agent":      {ua},
		"referer":         {host},
		fhttp.HeaderOrderKey: {
			"accept", "accept-language", "cookie", "referer", "user-agent",
		},
	}
	res, err := client.Do(req)
	if err != nil {
		return "", err
	}
	if res.StatusCode == 301 || res.StatusCode == 302 || res.StatusCode == 303 || res.StatusCode == 307 || res.StatusCode == 308 {
		loc := res.Header.Get("Location")
		_ = res.Body.Close()
		if loc != "" {
			if base, err := url.Parse(rawURL); err == nil {
				if u, err := url.Parse(loc); err == nil {
					return fetchHTMLDepth(base.ResolveReference(u).String(), depth+1)
				}
			}
		}
		return "", fmt.Errorf("http %d", res.StatusCode)
	}
	b, err := io.ReadAll(res.Body)
	_ = res.Body.Close()
	if err != nil {
		return "", err
	}
	html := string(b)
	if res.StatusCode >= 400 {
		return html, fmt.Errorf("http %d", res.StatusCode)
	}
	if strings.Contains(html, "Just a moment") {
		return html, fmt.Errorf("cloudflare challenge")
	}
	if strings.Contains(html, "满18") && !strings.Contains(html, "threadlisttableid") {
		doc, _ := goquery.NewDocumentFromReader(strings.NewReader(html))
		href := ""
		doc.Find("a").Each(func(_ int, s *goquery.Selection) {
			t := strings.ReplaceAll(s.Text(), " ", "")
			if strings.Contains(t, "满18") || strings.Contains(t, "请点此进入") || strings.Contains(strings.ToLower(t), "over18") {
				href, _ = s.Attr("href")
			}
		})
		if href != "" {
			return fetchHTMLDepth(absURL(href), depth+1)
		}
	}
	return html, nil
}

func absURL(h string) string {
	u, err := url.Parse(h)
	if err != nil {
		return h
	}
	base, _ := url.Parse(host)
	return base.ResolveReference(u).String()
}

func decodeCF(hexs string) string {
	if len(hexs) < 2 {
		return ""
	}
	key, err := strconv.ParseInt(hexs[:2], 16, 64)
	if err != nil {
		return ""
	}
	var b strings.Builder
	for i := 2; i+1 < len(hexs); i += 2 {
		v, err := strconv.ParseInt(hexs[i:i+2], 16, 64)
		if err != nil {
			break
		}
		b.WriteByte(byte(v ^ key))
	}
	return b.String()
}

func decodeHTML(s string) string {
	return cfRe.ReplaceAllStringFunc(s, func(m string) string {
		sub := cfRe.FindStringSubmatch(m)
		if len(sub) > 1 {
			return decodeCF(sub[1])
		}
		return m
	})
}

func parseList(html string, page int) []*Thread {
	doc, err := goquery.NewDocumentFromReader(strings.NewReader(html))
	if err != nil {
		return nil
	}
	var out []*Thread
	doc.Find("#threadlisttableid tbody[id^=normalthread_]").Each(func(_ int, tb *goquery.Selection) {
		id, _ := tb.Attr("id")
		tid := strings.TrimPrefix(id, "normalthread_")
		a := tb.Find("a.s.xst, a.xst").First()
		typ := strings.TrimSpace(tb.Find("th em a").First().Text())
		title := strings.TrimSpace(a.Text())
		href, _ := a.Attr("href")
		author := strings.TrimSpace(tb.Find("td.by cite a").First().Text())
		postTime := ""
		if sp := tb.Find("td.by em span").First(); sp.Length() > 0 {
			postTime, _ = sp.Attr("title")
		}
		if strings.TrimSpace(postTime) == "" {
			postTime = strings.TrimSpace(tb.Find("td.by em").First().Text())
		}
		postTime = strings.TrimSpace(postTime)
		if tid == "" || title == "" || href == "" || strings.Contains(typ, "版务") {
			return
		}
		out = append(out, &Thread{
			TID: tid, Title: title, Type: typ, Href: absURL(href), Author: author, PostTime: postTime, ListPage: page,
			Images: []string{}, Links: []Link{}, FetchedAt: time.Now().UnixMilli(),
		})
	})
	return out
}

func parseThread(html, pageURL string) (images []string, links []Link, postTime string) {
	html = decodeHTML(html)
	doc, err := goquery.NewDocumentFromReader(strings.NewReader(html))
	if err != nil {
		return
	}
	if sp := doc.Find(".authi em[id^=authorposton] span").First(); sp.Length() > 0 {
		postTime, _ = sp.Attr("title")
	}
	if strings.TrimSpace(postTime) == "" {
		postTime = doc.Find(".authi em[id^=authorposton]").First().Text()
	}
	postTime = strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(postTime), "发表于"))
	seen := map[string]bool{}
	root := doc.Find("td[id^=postmessage_]").First()
	if root.Length() == 0 {
		root = doc.Find("div[id^=postmessage_]").First()
	}
	root.Find("img").Each(func(_ int, img *goquery.Selection) {
		raw := ""
		for _, attr := range []string{"zoomfile", "file", "data-src", "src"} {
			if v, ok := img.Attr(attr); ok {
				v = strings.TrimSpace(v)
				if v != "" && v != "undefined" && !strings.HasPrefix(strings.ToLower(v), "data:") {
					raw = v
					break
				}
			}
		}
		if raw == "" {
			return
		}
		u := absURL(raw)
		if !strings.HasPrefix(u, "http") || skipImg.MatchString(u) || seen[u] {
			return
		}
		seen[u] = true
		images = append(images, u)
	})
	if len(images) > 80 {
		images = images[:80]
	}
	text := decodeHTML(tagRe.ReplaceAllString(html, " "))
	seenLink := map[string]bool{}
	for _, m := range ed2kRe.FindAllString(text, -1) {
		u := cleanLinkURL("ed2k", m)
		if u != "" && !seenLink[u] {
			seenLink[u] = true
			links = append(links, Link{Type: "ed2k", URL: u})
		}
	}
	for _, m := range magRe.FindAllString(text, -1) {
		u := cleanLinkURL("magnet", m)
		if u != "" && !seenLink[u] {
			seenLink[u] = true
			links = append(links, Link{Type: "magnet", URL: u})
		}
	}
	_ = pageURL
	return
}

func cleanLinkURL(typ, raw string) string {
	u := strings.TrimSpace(raw)
	if u == "" {
		return ""
	}
	if typ == "ed2k" || strings.HasPrefix(u, "ed2k://") {
		if idx := strings.LastIndex(u, "|/"); idx >= 0 {
			u = u[:idx+2]
		} else if idx := strings.Index(u, "复制代码"); idx >= 0 {
			u = u[:idx]
		}
		return strings.TrimSpace(u)
	}
	if typ == "magnet" || strings.HasPrefix(u, "magnet:?") {
		if m := magRe.FindString(u); m != "" {
			return m
		}
		return ""
	}
	return u
}

func sanitizeLinks(in []Link) ([]Link, bool) {
	if len(in) == 0 {
		return in, false
	}
	out := make([]Link, 0, len(in))
	seen := map[string]bool{}
	changed := false
	for _, l := range in {
		cleaned := cleanLinkURL(l.Type, l.URL)
		if cleaned != l.URL {
			changed = true
		}
		if cleaned == "" || seen[cleaned] {
			if cleaned == "" || seen[cleaned] {
				changed = true
			}
			continue
		}
		seen[cleaned] = true
		out = append(out, Link{Type: l.Type, URL: cleaned})
	}
	return out, changed
}

func upsert(t *Thread) {
	store.mu.Lock()
	defer store.mu.Unlock()
	old, ok := store.Threads[t.TID]
	if ok {
		if len(old.Images) > 0 && len(t.Images) == 0 {
			t.Images = old.Images
			t.Links = old.Links
		}
		if old.FetchedAt > 0 {
			t.FetchedAt = old.FetchedAt
		}
		if old.PostTime != "" && (t.PostTime == "" || (len(old.PostTime) > len(t.PostTime) && len(t.PostTime) <= 10)) {
			t.PostTime = old.PostTime
		}
	}
	if !ok {
		store.Order = append([]string{t.TID}, store.Order...)
	}
	store.Threads[t.TID] = t
	persistThread(t)
	if len(t.Images) == 0 {
		qmu.Lock()
		queue = append(queue, t.TID)
		qmu.Unlock()
	}
}

func crawlPage(page int) error {
	setForumStatus("sht", fmt.Sprintf("站点 A 拉取列表第 %d 页", page))
	logSync("sht", "list", "站点 A", fmt.Sprintf("第 %d 页", page))
	u := host + "forum-" + fid + "-" + strconv.Itoa(page) + ".html"
	if page > 1 {
		u = fmt.Sprintf("%sforum.php?mod=forumdisplay&fid=%s&orderby=lastpost&page=%d", host, fid, page)
	}
	html, err := fetchHTML(u)
	if err != nil {
		setForumStatus("sht", "站点 A 拉取失败: "+err.Error())
		return err
	}
	items := parseList(html, page)
	for _, t := range items {
		upsert(t)
	}
	store.mu.Lock()
	if page > store.CrawledPage {
		store.CrawledPage = page
	}
	n := len(store.Order)
	store.mu.Unlock()
	saveDB()
	setForumStatus("sht", fmt.Sprintf("站点 A 已收录 %d 帖 · 第 %d 页", countForum("sht"), page))
	_ = n
	return nil
}

func pumpDetails() {
	for {
		qmu.Lock()
		if len(queue) == 0 {
			qmu.Unlock()
			return
		}
		tid := queue[0]
		queue = queue[1:]
		qmu.Unlock()
		store.mu.RLock()
		t := store.Threads[tid]
		store.mu.RUnlock()
		if t == nil || len(t.Images) > 0 {
			continue
		}
		setForumStatus("sht", "站点 A 读取 "+clip(t.Title, 24))
		html, err := fetchHTML(t.Href)
		if err != nil {
			qmu.Lock()
			tries := shtRetry[tid] + 1
			shtRetry[tid] = tries
			qmu.Unlock()
			if tries < 8 {
				enqueueSht(tid)
			}
			time.Sleep(800 * time.Millisecond)
			continue
		}
		qmu.Lock()
		delete(shtRetry, tid)
		qmu.Unlock()
		imgs, links, pt := parseThread(html, t.Href)
		store.mu.Lock()
		t.Images = imgs
		t.Links = links
		if pt != "" {
			t.PostTime = pt
		}
		t.FetchedAt = time.Now().UnixMilli()
		store.mu.Unlock()
		persistThread(t)
		saveDB()
		time.Sleep(250 * time.Millisecond)
	}
}

func crawlLoop() {
	_ = crawlPage(1)
	ensureShtPump()
	for page := 2; page <= 40; page++ {
		if err := crawlPage(page); err != nil {
			time.Sleep(2 * time.Second)
			continue
		}
		ensureShtPump()
		time.Sleep(350 * time.Millisecond)
	}
	n := requeueMissingSht()
	ensureShtPump()
	setForumStatus("sht", fmt.Sprintf("站点 A 待命轮询 · 待补图 %d", n))
}

func pollLoop() {
	for {
		time.Sleep(pollEvery)
		for page := 1; page <= 5; page++ {
			_ = crawlPage(page)
			time.Sleep(250 * time.Millisecond)
		}
		n := requeueMissingSht()
		ensureShtPump()
		if n > 0 {
			setForumStatus("sht", fmt.Sprintf("站点 A 轮询补图 %d 帖", n))
		} else {
			setForumStatus("sht", fmt.Sprintf("站点 A 轮询完成 · %d 帖", countForum("sht")))
		}
	}
}

func clip(s string, n int) string {
	r := []rune(s)
	if len(r) <= n {
		return s
	}
	return string(r[:n])
}

func writeJSON(w stdhttp.ResponseWriter, v any, code int) {
	w.Header().Set("content-type", "application/json; charset=utf-8")
	w.WriteHeader(code)
	enc := json.NewEncoder(w)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(v)
}

func requestForum(r *stdhttp.Request) string {
	return forumFromQuery(r.URL.Query().Get("forum"))
}

func handleStatus(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	forum := requestForum(r)
	store.mu.RLock()
	crawled := store.CrawledPage
	st := store.Status
	last := store.LastSync
	if forum == "sp" {
		if spStatus != "" {
			st = spStatus
		}
		if spLast > 0 {
			last = spLast
		}
	} else {
		if shtStatus != "" {
			st = shtStatus
		}
		if shtLast > 0 {
			last = shtLast
		}
	}
	store.mu.RUnlock()
	qn := 0
	if forum == "sp" {
		spQMu.Lock()
		qn = len(spQ)
		spQMu.Unlock()
	} else {
		qmu.Lock()
		qn = len(queue)
		qmu.Unlock()
	}
	writeJSON(w, map[string]any{
		"forum": forum, "status": st, "lastSync": last, "count": countForum(forum),
		"queued": qn, "crawledPage": crawled, "proxy": proxyLabel(),
		"webpBackend": webpBackendName(), "siteB": spReady,
	}, 200)
}

func parseWhitelist(raw string) []string {
	if strings.TrimSpace(raw) == "" {
		return nil
	}
	parts := strings.FieldsFunc(raw, func(r rune) bool {
		return r == '\n' || r == '\r' || r == ',' || r == '，'
	})
	var out []string
	seen := map[string]bool{}
	for _, p := range parts {
		k := strings.ToLower(strings.TrimSpace(p))
		if k != "" && !seen[k] {
			seen[k] = true
			out = append(out, k)
		}
	}
	return out
}

func matchesWhitelist(t *Thread, keywords []string) bool {
	if len(keywords) == 0 {
		return true
	}
	hay := strings.ToLower(t.Type + " " + t.Title + " " + t.Author)
	for _, kw := range keywords {
		if strings.Contains(hay, kw) {
			return true
		}
	}
	return false
}

func parsePostTimeMs(raw string, refMs int64) int64 {
	s := strings.TrimSpace(raw)
	if s == "" {
		return 0
	}
	s = strings.TrimSpace(strings.TrimPrefix(s, "发表于"))
	for _, layout := range []string{
		"2006-01-02 15:04:05",
		"2006-1-2 15:04:05",
		"2006-01-02 15:04",
		"2006-1-2 15:04",
		"2006-01-02",
		"2006-1-2",
		"2006/01/02 15:04:05",
		"2006/01/02 15:04",
		"2006/01/02",
	} {
		if t, err := time.ParseInLocation(layout, s, time.Local); err == nil {
			return t.UnixMilli()
		}
	}
	ref := time.Now()
	if refMs > 0 {
		ref = time.UnixMilli(refMs)
	}
	if strings.Contains(s, "刚刚") {
		return ref.UnixMilli()
	}
	if strings.Contains(s, "半小时前") {
		return ref.Add(-30 * time.Minute).UnixMilli()
	}
	if strings.HasPrefix(s, "昨天") || strings.HasPrefix(s, "前天") {
		days := 1
		if strings.HasPrefix(s, "前天") {
			days = 2
		}
		base := ref.AddDate(0, 0, -days)
		rest := strings.TrimSpace(strings.TrimPrefix(strings.TrimPrefix(s, "昨天"), "前天"))
		if hm, err := time.ParseInLocation("15:04", rest, time.Local); err == nil {
			return time.Date(base.Year(), base.Month(), base.Day(), hm.Hour(), hm.Minute(), 0, 0, time.Local).UnixMilli()
		}
		return time.Date(base.Year(), base.Month(), base.Day(), 12, 0, 0, 0, time.Local).UnixMilli()
	}
	var num int
	for _, r := range s {
		if r >= '0' && r <= '9' {
			num = num*10 + int(r-'0')
		} else if num > 0 {
			break
		}
	}
	if num > 0 {
		switch {
		case strings.Contains(s, "秒前"):
			return ref.Add(-time.Duration(num) * time.Second).UnixMilli()
		case strings.Contains(s, "分钟前"):
			return ref.Add(-time.Duration(num) * time.Minute).UnixMilli()
		case strings.Contains(s, "小时前"):
			return ref.Add(-time.Duration(num) * time.Hour).UnixMilli()
		case strings.Contains(s, "天前"):
			return ref.AddDate(0, 0, -num).UnixMilli()
		}
	}
	return 0
}

func numericTID(tid string) int64 {
	raw := strings.TrimPrefix(tid, "sp:")
	n, _ := strconv.ParseInt(raw, 10, 64)
	return n
}

func handleThreads(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	q := strings.ToLower(strings.TrimSpace(r.URL.Query().Get("q")))
	readFilter := strings.TrimSpace(r.URL.Query().Get("read"))
	typeFilter := strings.TrimSpace(r.URL.Query().Get("type"))
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	if limit <= 0 || limit > 200 {
		limit = 80
	}
	offset, _ := strconv.Atoi(r.URL.Query().Get("offset"))
	if offset < 0 {
		offset = 0
	}
	forum := requestForum(r)

	var whitelist []string
	if forum != "sp" && metaGet("pref_whitelistEnabled") == "1" {
		whitelist = parseWhitelist(metaGet("pref_whitelist"))
	}
	var viewed map[string]int64
	var favs map[string]int64
	if readFilter == "unread" || readFilter == "read" {
		viewed = listViewedTids()
	}
	if readFilter == "fav" {
		favs = listFavoriteTids()
	}

	store.mu.RLock()
	defer store.mu.RUnlock()
	var items []*Thread
	for _, id := range store.Order {
		t := store.Threads[id]
		if t == nil {
			continue
		}
		if forum == "sp" && !isSPTid(id) {
			continue
		}
		if forum != "sp" && isSPTid(id) {
			continue
		}
		if len(whitelist) > 0 && !matchesWhitelist(t, whitelist) {
			continue
		}
		if readFilter == "fav" {
			if favs[id] == 0 {
				continue
			}
		} else {
			if readFilter == "unread" && viewed[id] > 0 {
				continue
			}
			if readFilter == "read" && viewed[id] == 0 {
				continue
			}
		}
		if typeFilter != "" {
			typ := strings.TrimSpace(t.Type)
			if typ == "" {
				typ = "未分类"
			}
			if typ != typeFilter {
				continue
			}
		}
		if q != "" && !strings.Contains(strings.ToLower(t.Type+" "+t.Title+" "+t.Author), q) {
			continue
		}
		c := *t
		fillThreadFlags(&c)
		tag := strings.TrimSpace(r.URL.Query().Get("tag"))
		if tag == "answer" && !c.HasAnswer {
			continue
		}
		if tag == "pan" && !c.HasPan {
			continue
		}
		if tag == "best" && !c.HasBest {
			continue
		}
		items = append(items, &c)
	}
	sort.SliceStable(items, func(i, j int) bool {
		pi := parsePostTimeMs(items[i].PostTime, items[i].FetchedAt)
		pj := parsePostTimeMs(items[j].PostTime, items[j].FetchedAt)
		if (pi > 0) != (pj > 0) {
			return pi > 0
		}
		if pi != pj {
			return pi > pj
		}
		return numericTID(items[i].TID) > numericTID(items[j].TID)
	})
	total := len(items)
	if offset > len(items) {
		offset = len(items)
	}
	end := offset + limit
	if end > len(items) {
		end = len(items)
	}
	writeJSON(w, map[string]any{
		"total":   total,
		"hasMore": end < total,
		"items":   items[offset:end],
	}, 200)
}

func fillThreadFlags(t *Thread) {
	if t == nil {
		return
	}
	t.HasPan, t.HasBest, t.SaleLocked, t.SalePrice = false, false, false, 0
	markLink := func(ls []Link) {
		for _, l := range ls {
			if l.Type == "pan" || l.Type == "ed2k" || l.Type == "magnet" {
				t.HasPan = true
			}
		}
	}
	markLink(t.Links)
	for _, p := range t.Posts {
		if p.Best || strings.Contains(p.Text, "最佳答案") {
			t.HasBest = true
		}
		markLink(p.Links)
		if p.Sale != nil && p.Sale.Locked && p.Sale.BuyURL != "" {
			t.SaleLocked = true
			if t.SalePrice == 0 {
				t.SalePrice = p.Sale.Price
			}
		}
	}
	t.HasAnswer = t.HasPan || t.HasBest
}

func cloneThread(t *Thread) *Thread {
	if t == nil {
		return nil
	}
	c := *t
	c.Images = append([]string(nil), t.Images...)
	c.Links = append([]Link(nil), t.Links...)
	if t.Posts != nil {
		c.Posts = append([]Post(nil), t.Posts...)
		for i := range c.Posts {
			c.Posts[i].Images = append([]string(nil), t.Posts[i].Images...)
			c.Posts[i].Links = append([]Link(nil), t.Posts[i].Links...)
			if t.Posts[i].Sale != nil {
				sale := *t.Posts[i].Sale
				c.Posts[i].Sale = &sale
			}
		}
	}
	return &c
}

func handleThread(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	tid := r.URL.Query().Get("tid")
	force := r.URL.Query().Get("force") == "1"
	manual := r.URL.Query().Get("manual") == "1"
	if requestForum(r) == "sp" && tid != "" && !isSPTid(tid) {
		tid = spKey(tid)
	}

	store.mu.RLock()
	t := store.Threads[tid]
	snap := cloneThread(t)
	store.mu.RUnlock()
	if snap == nil {
		if isSPTid(tid) && spReady {
			raw := spRawTid(tid)
			stub := &Thread{
				TID:    tid,
				Title:  "帖子 " + raw,
				Type:   "站点 B",
				Href:   spReadURL(tid, false),
				Author: "",
				Images: []string{},
				Links:  []Link{},
			}
			spUpsert(stub)
			snap = cloneThread(stub)
		} else {
			writeJSON(w, map[string]string{"error": "not found"}, 404)
			return
		}
	}
	fillThreadFlags(snap)
	if !force && len(snap.Images) > 0 && (!isSPTid(tid) || len(snap.Posts) > 0) {
		writeJSON(w, snap, 200)
		return
	}

	refetchMu.Lock()
	if ch, busy := refetchWait[tid]; busy {
		refetchMu.Unlock()
		<-ch
		store.mu.RLock()
		updated := cloneThread(store.Threads[tid])
		store.mu.RUnlock()
		writeJSON(w, updated, 200)
		return
	}
	cooldown := 20 * time.Second
	if manual {
		cooldown = 3 * time.Second
	}
	if force && !refetchAt[tid].IsZero() && time.Since(refetchAt[tid]) < cooldown {
		refetchMu.Unlock()
		writeJSON(w, snap, 200)
		return
	}
	ch := make(chan struct{})
	refetchWait[tid] = ch
	refetchAt[tid] = time.Now()
	refetchMu.Unlock()

	defer func() {
		refetchMu.Lock()
		delete(refetchWait, tid)
		close(ch)
		refetchMu.Unlock()
	}()

	var newImgs []string
	var newLinks []Link
	var newPostTime string
	var err error
	if isSPTid(tid) {
		if spReady {
			hydrateSPThread(snap)
			store.mu.RLock()
			snap = cloneThread(store.Threads[tid])
			store.mu.RUnlock()
		} else {
			err = fmt.Errorf("site B session missing")
		}
	} else if host != "" {
		var html string
		html, err = fetchHTML(snap.Href)
		if err == nil {
			newImgs, newLinks, newPostTime = parseThread(html, snap.Href)
		}
	} else {
		err = fmt.Errorf("未配置站点 A")
	}
	if err != nil {
		if force {
			writeJSON(w, map[string]string{"error": err.Error()}, 502)
			return
		}
		writeJSON(w, snap, 200)
		return
	}
	if isSPTid(tid) {
		if snap != nil {
			writeJSON(w, snap, 200)
		} else {
			writeJSON(w, map[string]string{"error": "not found"}, 404)
		}
		return
	}

	store.mu.Lock()
	if cur := store.Threads[tid]; cur != nil {
		if len(newImgs) > 0 {
			cur.Images = newImgs
		}
		if len(newLinks) > 0 {
			cur.Links = newLinks
		}
		if newPostTime != "" {
			cur.PostTime = newPostTime
		}
		if cur.FetchedAt == 0 {
			cur.FetchedAt = time.Now().UnixMilli()
		}
		snap = cloneThread(cur)
	}
	store.mu.Unlock()

	if snap != nil {
		for _, u := range snap.Images {
			p, _ := mediaCachePath(u)
			if b, err := os.ReadFile(p); err == nil {
				if _, ok := detectImageType(b); !ok {
					_ = os.Remove(p)
					purgeThumbsForURL(u)
				}
			}
		}
		persistThread(snap)
		saveDB()
	}
	writeJSON(w, snap, 200)
}

func handleSync(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	forum := requestForum(r)
	if (forum == "sp" && !spReady) || (forum == "sht" && host == "") {
		writeJSON(w, map[string]string{"error": "未配置站点或缺少会话"}, 409)
		return
	}
	logSync(forum, "sync", "手动同步", "已触发")
	if forum == "sp" {
		spSyncNow()
		writeJSON(w, map[string]any{"ok": true, "forum": "sp"}, 200)
		return
	}
	go func() {
		_ = crawlPage(1)
		_ = crawlPage(2)
		requeueMissingSht()
		ensureShtPump()
	}()
	writeJSON(w, map[string]any{"ok": true, "forum": "sht"}, 200)
}

func handleSyncLog(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	forum := requestForum(r)
	store.mu.RLock()
	st, last := shtStatus, shtLast
	if forum == "sp" {
		st, last = spStatus, spLast
	}
	store.mu.RUnlock()
	qn := 0
	if forum == "sp" {
		spQMu.Lock()
		qn = len(spQ)
		spQMu.Unlock()
	} else {
		qmu.Lock()
		qn = len(queue)
		qmu.Unlock()
	}
	writeJSON(w, map[string]any{
		"forum":    forum,
		"status":   st,
		"lastSync": last,
		"queued":   qn,
		"count":    countForum(forum),
		"queue":    forumQueuePreview(forum, 12),
		"history":  listSyncLog(forum, 80),
	}, 200)
}

func mediaCachePath(raw string) (string, string) {
	sum := sha1.Sum([]byte(raw))
	ext := ""
	if u, err := url.Parse(raw); err == nil {
		ext = strings.ToLower(filepath.Ext(u.Path))
	} else {
		ext = strings.ToLower(filepath.Ext(raw))
	}
	switch ext {
	case ".jpg", ".jpeg", ".png", ".gif", ".webp", ".avif", ".bmp":
	default:
		ext = ".jpg"
	}
	name := hex.EncodeToString(sum[:10]) + ext
	return filepath.Join(mediaDir, name), ext
}

func detectImageType(b []byte) (string, bool) {
	if len(b) < 32 {
		return "", false
	}
	if bytes.HasPrefix(b, []byte{0xff, 0xd8, 0xff}) {
		return "image/jpeg", true
	}
	if bytes.HasPrefix(b, []byte{0x89, 'P', 'N', 'G', '\r', '\n', 0x1a, '\n'}) {
		return "image/png", true
	}
	if bytes.HasPrefix(b, []byte("GIF87a")) || bytes.HasPrefix(b, []byte("GIF89a")) {
		return "image/gif", true
	}
	if len(b) >= 12 && bytes.Equal(b[:4], []byte("RIFF")) && bytes.Equal(b[8:12], []byte("WEBP")) {
		return "image/webp", true
	}
	if len(b) >= 12 && bytes.Equal(b[4:8], []byte("ftyp")) && (bytes.Equal(b[8:12], []byte("avif")) || bytes.Equal(b[8:12], []byte("avis"))) {
		return "image/avif", true
	}
	if bytes.HasPrefix(b, []byte("BM")) {
		return "image/bmp", true
	}
	n := len(b)
	if n > 256 {
		n = 256
	}
	low := strings.ToLower(string(bytes.TrimSpace(b[:n])))
	if strings.HasPrefix(low, "<!doctype") || strings.HasPrefix(low, "<html") || strings.HasPrefix(low, "<script") || strings.HasPrefix(low, "<?xml") || strings.HasPrefix(low, "{") {
		return "", false
	}
	ct := stdhttp.DetectContentType(b)
	if strings.HasPrefix(ct, "image/") {
		return ct, true
	}
	return "", false
}

func imageCandidates(raw string) []string {
	out := []string{raw}
	if u, err := url.Parse(raw); err == nil {
		if imageMirror != "" && strings.HasPrefix(u.Path, "/tupian/forum/") && !sameOrigin(u, imageMirror) {
			out = append(out, strings.TrimSuffix(imageMirror, "/")+u.RequestURI())
		}
	}
	return out
}

func imageReferer(target string) string {
	u, err := url.Parse(target)
	if err != nil {
		return host
	}
	if sameOrigin(u, host) || sameOrigin(u, imageMirror) {
		return host
	}
	if sameOrigin(u, spHost) {
		return spHost
	}
	return ""
}

func downloadImage(target string) ([]byte, string, error) {
	req, err := fhttp.NewRequest(fhttp.MethodGet, target, nil)
	if err != nil {
		return nil, "", err
	}
	ref := imageReferer(target)
	hdr := fhttp.Header{
		"accept":          {"image/avif,image/webp,image/apng,image/*,*/*;q=0.8"},
		"accept-language": {"zh-CN,zh;q=0.9,en;q=0.8"},
		"user-agent":      {ua},
		fhttp.HeaderOrderKey: {
			"accept", "accept-language", "cookie", "referer", "user-agent",
		},
	}
	if ref != "" {
		hdr["referer"] = []string{ref}
	}
	req.Header = hdr
	c := imgClient
	if u, err2 := url.Parse(target); err2 == nil && sameOrigin(u, spHost) && spImgClient != nil {
		c = spImgClient
	}
	res, err := c.Do(req)
	if err != nil {
		return nil, "", err
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return nil, "", fmt.Errorf("http %d", res.StatusCode)
	}
	b, err := io.ReadAll(io.LimitReader(res.Body, 50<<20))
	if err != nil {
		return nil, "", err
	}
	ct, ok := detectImageType(b)
	if !ok {
		return nil, "", fmt.Errorf("not an image")
	}
	return b, ct, nil
}

func handleHistory(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	if r.Method == stdhttp.MethodDelete {
		clearHistory()
		writeJSON(w, map[string]any{"ok": true}, 200)
		return
	}
	if r.Method == stdhttp.MethodPost {
		var body struct {
			TID string `json:"tid"`
			Idx int    `json:"idx"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		saveHistory(body.TID, body.Idx)
		writeJSON(w, map[string]any{"ok": true}, 200)
		return
	}
	forum := requestForum(r)
	items := listHistory(40)
	viewed := listViewedTids()
	if forum == "sp" {
		filtered := items[:0]
		for _, it := range items {
			if isSPTid(it.TID) {
				filtered = append(filtered, it)
			}
		}
		items = filtered
		for k := range viewed {
			if !isSPTid(k) {
				delete(viewed, k)
			}
		}
	} else {
		filtered := items[:0]
		for _, it := range items {
			if !isSPTid(it.TID) {
				filtered = append(filtered, it)
			}
		}
		items = filtered
		for k := range viewed {
			if isSPTid(k) {
				delete(viewed, k)
			}
		}
	}
	writeJSON(w, map[string]any{
		"items":      items,
		"viewedTids": viewed,
	}, 200)
}

func handleBuy(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	if r.Method != stdhttp.MethodPost {
		writeJSON(w, map[string]string{"error": "method"}, 405)
		return
	}
	if requestForum(r) != "sp" || !spReady {
		writeJSON(w, map[string]string{"error": "站点 B 未就绪"}, 400)
		return
	}
	var body struct {
		TID    string `json:"tid"`
		BuyURL string `json:"buyUrl"`
	}
	_ = json.NewDecoder(r.Body).Decode(&body)
	tid := body.TID
	if tid != "" && !isSPTid(tid) {
		tid = spKey(tid)
	}
	store.mu.RLock()
	t := store.Threads[tid]
	store.mu.RUnlock()
	if t == nil {
		writeJSON(w, map[string]string{"error": "not found"}, 404)
		return
	}
	buyURL := strings.TrimSpace(body.BuyURL)
	if buyURL == "" {
		if sale := firstSPSale(t.Posts); sale != nil {
			buyURL = sale.BuyURL
		}
	}
	u := spAbs(buyURL)
	parsed, err := url.Parse(u)
	if err != nil || parsed.Path != "/job.php" || parsed.Query().Get("action") != "buytopic" {
		writeJSON(w, map[string]string{"error": "购买链接无效"}, 400)
		return
	}
	ok, msg := buySPTopic(buyURL)
	if ok {
		logSync("sp", "buy", t.Title, msg)
		hydrateSPThread(t)
		store.mu.RLock()
		snap := cloneThread(store.Threads[tid])
		store.mu.RUnlock()
		fillThreadFlags(snap)
		writeJSON(w, map[string]any{"ok": true, "message": msg, "thread": snap}, 200)
		return
	}
	writeJSON(w, map[string]any{"ok": false, "error": msg}, 200)
}

func handleFavorites(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	if r.Method == stdhttp.MethodPost {
		var body struct {
			TID string `json:"tid"`
			Idx int    `json:"idx"`
			On  *bool  `json:"on"`
		}
		_ = json.NewDecoder(r.Body).Decode(&body)
		if body.TID == "" {
			writeJSON(w, map[string]string{"error": "missing tid"}, 400)
			return
		}
		on := true
		if body.On != nil {
			on = *body.On
		} else if listFavoriteTids()[body.TID] > 0 {
			on = false
		}
		if on {
			saveFavorite(body.TID, body.Idx)
		} else {
			removeFavorite(body.TID)
		}
		writeJSON(w, map[string]any{"ok": true, "saved": on, "tid": body.TID}, 200)
		return
	}
	if r.Method == stdhttp.MethodDelete {
		tid := r.URL.Query().Get("tid")
		if tid == "" {
			writeJSON(w, map[string]string{"error": "missing tid"}, 400)
			return
		}
		removeFavorite(tid)
		writeJSON(w, map[string]any{"ok": true}, 200)
		return
	}
	forum := requestForum(r)
	items := filterForumItems(listFavorites(200), forum)
	saved := filterForumMap(listFavoriteTids(), forum)
	writeJSON(w, map[string]any{"items": items, "savedTids": saved}, 200)
}

func handlePrefs(w stdhttp.ResponseWriter, r *stdhttp.Request) {
	if r.Method == stdhttp.MethodPost {
		var body map[string]string
		_ = json.NewDecoder(r.Body).Decode(&body)
		for k, v := range body {
			metaSet("pref_"+k, v)
		}
		writeJSON(w, map[string]any{"ok": true}, 200)
		return
	}
	writeJSON(w, map[string]any{
		"view":             metaGet("pref_view"),
		"lastTid":          metaGet("pref_lastTid"),
		"lastIdx":          metaGet("pref_lastIdx"),
		"blur":             metaGet("pref_blur"),
		"whitelist":        metaGet("pref_whitelist"),
		"whitelistEnabled": metaGet("pref_whitelistEnabled"),
		"forum":            metaGet("pref_forum"),
		"theme":            metaGet("pref_theme"),
		"readFilter":       metaGet("pref_readFilter"),
		"activeType":       metaGet("pref_activeType"),
		"histOpen":         metaGet("pref_histOpen"),
		"favOpen":          metaGet("pref_favOpen"),
		"titleVisible":     metaGet("pref_titleVisible"),
		"linksOpen":        metaGet("pref_linksOpen"),
		"floorsOpen":       metaGet("pref_floorsOpen"),
		"galleryMode":      metaGet("pref_galleryMode"),
	}, 200)
}
