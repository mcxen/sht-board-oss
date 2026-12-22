package main

import (
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/PuerkitoBio/goquery"
	fhttp "github.com/bogdanfinn/fhttp"
	tls_client "github.com/bogdanfinn/tls-client"
)

const (
	spTidPrefix = "sp:"
	spPages     = 12
	spPollPages = 2
)

type spBoard struct {
	FID  string
	Name string
}

var (
	spClient    tls_client.HttpClient
	spImgClient tls_client.HttpClient
	spReady     bool
	spQ         []string
	spQMu       sync.Mutex
	spSkipImg   = regexp.MustCompile(`(?i)none\.gif|images/post/smile|images/colorImagination|/smiley/|face\d+\.(jpg|gif|png)|static/image/(smiley|common|hrline|filetype)`)
	spBuyRe     = regexp.MustCompile(`(?i)location\.href\s*=\s*['"]([^'"]*job\.php\?action=buytopic[^'"]+)['"]`)
	spPriceRe   = regexp.MustCompile(`售价\s*(\d+)\s*SP币`)
	spBuyersRe  = regexp.MustCompile(`已有\s*(\d+)\s*人购买`)
	spHTTPRe    = regexp.MustCompile(`https?://[^\s"'<>]+`)
	spPanHost   = regexp.MustCompile(`(?i)(pan\.baidu\.com|baidu\.com/s/|gofile\.io|mega\.nz|pixeldrain\.com|mediafire\.com|workupload\.com|google\.com/file|drive\.google|transfer\.it|terabox|aliyundrive|alipan\.com|115\.com|lanzou)`)
	spTidRe     = regexp.MustCompile(`(?i)(?:read\.php\?tid-|[?&]tid=)([1-9]\d{2,})`)
)

func isSPTid(tid string) bool {
	return strings.HasPrefix(tid, spTidPrefix)
}

func spRawTid(tid string) string {
	return strings.TrimPrefix(tid, spTidPrefix)
}

func spKey(tid string) string {
	if isSPTid(tid) {
		return tid
	}
	return spTidPrefix + tid
}

func forumFromQuery(raw string) string {
	f := strings.ToLower(strings.TrimSpace(raw))
	if f == "sp" {
		return "sp"
	}
	return "sht"
}

func initSiteB(proxyURL string) {
	if spHost == "" {
		return
	}
	jar := tls_client.NewCookieJar()
	c, err := newTLSClient(jar, 30, false, proxyURL)
	if err != nil {
		log.Printf("site B client: %v", err)
		return
	}
	ic, err := newTLSClient(jar, 25, true, proxyURL)
	if err != nil {
		log.Printf("site B img client: %v", err)
		return
	}
	spClient = c
	spImgClient = ic
	if !loadSPSession() {
		log.Println("site B: no session, skip crawl")
		return
	}
	spReady = true
}

func spSessionPath() string {
	base, _ := url.Parse(spHost)
	return filepath.Join(dataDir, "sessions", base.Hostname()+".json")
}

func loadSPSession() bool {
	b, err := os.ReadFile(spSessionPath())
	if err != nil {
		return false
	}
	var s struct {
		Origin  string `json:"origin"`
		UA      string `json:"ua"`
		Cookies []struct {
			Name     string  `json:"name"`
			Value    string  `json:"value"`
			Domain   string  `json:"domain"`
			Path     string  `json:"path"`
			Expires  float64 `json:"expires"`
			HTTPOnly bool    `json:"httpOnly"`
			Secure   bool    `json:"secure"`
		} `json:"cookies"`
	}
	if json.Unmarshal(b, &s) != nil || len(s.Cookies) == 0 {
		return false
	}
	if s.UA != "" {
		ua = s.UA
	}
	u, _ := url.Parse(spHost)
	var cs []*fhttp.Cookie
	hasUser := false
	for _, c := range s.Cookies {
		if strings.Contains(strings.ToLower(c.Name), "winduser") {
			hasUser = true
		}
		domain := strings.TrimPrefix(c.Domain, ".")
		if domain == "" {
			domain = u.Hostname()
		}
		path := c.Path
		if path == "" {
			path = "/"
		}
		ck := &fhttp.Cookie{Name: c.Name, Value: c.Value, Domain: domain, Path: path, HttpOnly: c.HTTPOnly, Secure: c.Secure}
		if c.Expires > 0 {
			ck.Expires = time.Unix(int64(c.Expires), 0)
		}
		cs = append(cs, ck)
	}
	if !hasUser {
		log.Println("site B: session missing winduser")
		return false
	}
	spClient.SetCookies(u, cs)
	return true
}

func saveSPSession() {
	if spClient == nil {
		return
	}
	u, _ := url.Parse(spHost)
	cs := spClient.GetCookies(u)
	out := map[string]any{
		"origin": strings.TrimRight(spHost, "/"),
		"ua":     ua,
	}
	arr := make([]map[string]any, 0, len(cs))
	for _, c := range cs {
		item := map[string]any{
			"name":     c.Name,
			"value":    c.Value,
			"domain":   c.Domain,
			"path":     c.Path,
			"httpOnly": c.HttpOnly,
			"secure":   c.Secure,
		}
		if !c.Expires.IsZero() {
			item["expires"] = float64(c.Expires.Unix())
		}
		arr = append(arr, item)
	}
	out["cookies"] = arr
	b, err := json.MarshalIndent(out, "", "  ")
	if err != nil {
		return
	}
	_ = os.MkdirAll(filepath.Dir(spSessionPath()), 0o755)
	_ = os.WriteFile(spSessionPath(), b, 0o600)
}

func spAbs(h string) string {
	u, err := url.Parse(strings.TrimSpace(h))
	if err != nil || h == "" {
		return h
	}
	base, _ := url.Parse(spHost)
	return base.ResolveReference(u).String()
}

func fetchSPHTML(rawURL string) (string, error) {
	return fetchSPHTMLDepth(rawURL, 0)
}

func fetchSPPost(rawURL string, form url.Values) (string, error) {
	req, err := fhttp.NewRequest(fhttp.MethodPost, rawURL, strings.NewReader(form.Encode()))
	if err != nil {
		return "", err
	}
	req.Header = fhttp.Header{
		"accept":          {"text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"},
		"accept-language": {"zh-CN,zh;q=0.9,en;q=0.8"},
		"content-type":    {"application/x-www-form-urlencoded"},
		"user-agent":      {ua},
		"referer":         {rawURL},
		fhttp.HeaderOrderKey: {
			"accept", "accept-language", "content-type", "cookie", "referer", "user-agent",
		},
	}
	res, err := spClient.Do(req)
	if err != nil {
		return "", err
	}
	if res.StatusCode == 301 || res.StatusCode == 302 || res.StatusCode == 303 || res.StatusCode == 307 || res.StatusCode == 308 {
		loc := res.Header.Get("Location")
		_ = res.Body.Close()
		if loc != "" {
			if base, err := url.Parse(rawURL); err == nil {
				if u, err := url.Parse(loc); err == nil {
					return fetchSPHTML(base.ResolveReference(u).String())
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
	return html, nil
}

func spBuySuccess(html string) bool {
	return strings.Contains(html, "操作完成") ||
		strings.Contains(html, "购买成功") ||
		strings.Contains(html, "您已经购买") ||
		strings.Contains(html, "已经购买此帖")
}

func spBuyFailMessage(html string) string {
	for _, s := range []string{"SP币不足", "积分不足", "财富不足", "权限不足", "不能购买自己", "无法购买"} {
		if strings.Contains(html, s) {
			return s
		}
	}
	return ""
}

func parseSPBuyForm(html, pageURL string) (action string, form url.Values, ok bool) {
	doc, err := goquery.NewDocumentFromReader(strings.NewReader(html))
	if err != nil {
		return "", nil, false
	}
	var found *goquery.Selection
	doc.Find("form").Each(func(_ int, f *goquery.Selection) {
		if found != nil {
			return
		}
		actionAttr := strings.ToLower(f.AttrOr("action", ""))
		htmlForm := f.Text() + f.AttrOr("action", "")
		if strings.Contains(actionAttr, "job.php") || strings.Contains(htmlForm, "buytopic") ||
			strings.Contains(f.AttrOr("action", ""), "buytopic") {
			found = f
		}
	})
	if found == nil {
		return "", nil, false
	}
	action = strings.TrimSpace(found.AttrOr("action", pageURL))
	if action == "" {
		action = pageURL
	}
	form = url.Values{}
	found.Find("input").Each(func(_ int, in *goquery.Selection) {
		typ := strings.ToLower(in.AttrOr("type", "text"))
		if typ == "submit" || typ == "button" || typ == "image" || typ == "reset" {
			name := in.AttrOr("name", "")
			if name == "" {
				return
			}
		}
		name := strings.TrimSpace(in.AttrOr("name", ""))
		if name == "" {
			return
		}
		form.Set(name, in.AttrOr("value", ""))
	})
	if form.Get("action") == "" && strings.Contains(strings.ToLower(action), "buytopic") {
		form.Set("action", "buytopic")
	}
	if form.Get("action") != "buytopic" && form.Get("job") == "" && !strings.Contains(action, "buytopic") {
		return "", nil, false
	}
	if form.Get("step") == "" {
		form.Set("step", "2")
	}
	return action, form, true
}

func fetchSPHTMLDepth(rawURL string, depth int) (string, error) {
	if depth > 5 {
		return "", fmt.Errorf("too many redirects")
	}
	req, err := fhttp.NewRequest(fhttp.MethodGet, rawURL, nil)
	if err != nil {
		return "", err
	}
	req.Header = fhttp.Header{
		"accept":          {"text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8"},
		"accept-language": {"zh-CN,zh;q=0.9,en;q=0.8"},
		"user-agent":      {ua},
		"referer":         {spHost},
		fhttp.HeaderOrderKey: {
			"accept", "accept-language", "cookie", "referer", "user-agent",
		},
	}
	res, err := spClient.Do(req)
	if err != nil {
		return "", err
	}
	if res.StatusCode == 301 || res.StatusCode == 302 || res.StatusCode == 303 || res.StatusCode == 307 || res.StatusCode == 308 {
		loc := res.Header.Get("Location")
		_ = res.Body.Close()
		if loc != "" {
			if base, err := url.Parse(rawURL); err == nil {
				if u, err := url.Parse(loc); err == nil {
					return fetchSPHTMLDepth(base.ResolveReference(u).String(), depth+1)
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
	return html, nil
}

func parseSPList(html, boardName string, page int) []*Thread {
	doc, err := goquery.NewDocumentFromReader(strings.NewReader(html))
	if err != nil {
		return nil
	}
	var out []*Thread
	doc.Find("#ajaxtable tr.tr3.t_one").Each(func(_ int, tr *goquery.Selection) {
		if tr.HasClass("rinsp-top-announcement-row") {
			return
		}
		a := tr.Find(`a[id^="a_ajax_"]`).First()
		if a.Length() == 0 {
			return
		}
		id, _ := a.Attr("id")
		tid := strings.TrimPrefix(id, "a_ajax_")
		if tid == "" {
			return
		}
		title := strings.TrimSpace(a.Text())
		href, _ := a.Attr("href")
		if title == "" || href == "" {
			return
		}
		if strings.Contains(title, "新人报道") || strings.Contains(title, "总版规") || strings.Contains(title, "入门指南") {
			return
		}
		author := strings.TrimSpace(tr.Find("td.tal a").First().Text())
		postTime := ""
		if dt := strings.TrimSpace(tr.Find("td.tal div.f10, td.tal span.f10, td.y-style div.f10").First().Text()); dt != "" {
			postTime = dt
		}
		typ := boardName
		typeA := tr.Find(`a[href*="-type-"]`).First()
		if t := strings.TrimSpace(typeA.Text()); t != "" {
			typ = boardName + " · " + t
		}
		out = append(out, &Thread{
			TID:       spKey(tid),
			Title:     title,
			Type:      typ,
			Href:      spAbs(href),
			Author:    author,
			PostTime:  postTime,
			Images:    []string{},
			Links:     []Link{},
			FetchedAt: time.Now().UnixMilli(),
			ListPage:  page,
		})
	})
	return out
}

func parseSPSaleBox(sel *goquery.Selection) *SaleBox {
	if sel == nil || sel.Length() == 0 {
		return nil
	}
	text := strings.Join(strings.Fields(sel.Text()), " ")
	box := &SaleBox{Price: -1, Summary: text}
	if m := spPriceRe.FindStringSubmatch(text); len(m) > 1 {
		box.Price, _ = strconv.Atoi(m[1])
	}
	if m := spBuyersRe.FindStringSubmatch(text); len(m) > 1 {
		box.Buyers, _ = strconv.Atoi(m[1])
	}
	onclick, _ := sel.Find("input[onclick]").Attr("onclick")
	if m := spBuyRe.FindStringSubmatch(onclick); len(m) > 1 {
		box.BuyURL = strings.ReplaceAll(m[1], "&amp;", "&")
		box.Locked = true
	}
	if sel.HasClass("rinsp-sell-free") && box.Price < 0 {
		box.Price = 0
	}
	if box.Price < 0 && box.BuyURL == "" && text == "" {
		return nil
	}
	if box.Price < 0 {
		box.Price = 0
	}
	return box
}

func collectSPMedia(root *goquery.Selection) (images []string, links []Link) {
	seen := map[string]bool{}
	root.Find("img").Each(func(_ int, img *goquery.Selection) {
		raw := ""
		for _, attr := range []string{"data-original-src", "ess-data", "data-src", "data-original", "src"} {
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
		u := spAbs(raw)
		if !strings.HasPrefix(u, "http") || spSkipImg.MatchString(u) || seen[u] {
			return
		}
		seen[u] = true
		images = append(images, u)
	})
	if len(images) > 80 {
		images = images[:80]
	}
	seenLink := map[string]bool{}
	root.Find("a[href]").Each(func(_ int, a *goquery.Selection) {
		href := strings.TrimSpace(a.AttrOr("href", ""))
		if href == "" {
			return
		}
		abs := spAbs(href)
		if strings.HasPrefix(href, "ed2k://") {
			u := cleanLinkURL("ed2k", href)
			if u != "" && !seenLink[u] {
				seenLink[u] = true
				links = append(links, Link{Type: "ed2k", URL: u})
			}
			return
		}
		if strings.HasPrefix(href, "magnet:?") {
			u := cleanLinkURL("magnet", href)
			if u != "" && !seenLink[u] {
				seenLink[u] = true
				links = append(links, Link{Type: "magnet", URL: u})
			}
			return
		}
		if spPanHost.MatchString(abs) && !seenLink[abs] {
			seenLink[abs] = true
			links = append(links, Link{Type: "pan", URL: abs})
			return
		}
		if tid := spTidFromURL(abs); tid != "" && !seenLink["tid:"+tid] {
			seenLink["tid:"+tid] = true
			links = append(links, Link{Type: "thread", URL: spReadURL(spKey(tid), false), Code: tid})
		}
	})
	blob := decodeHTML(tagRe.ReplaceAllString(root.Text(), " "))
	for _, m := range ed2kRe.FindAllString(blob, -1) {
		u := cleanLinkURL("ed2k", m)
		if u != "" && !seenLink[u] {
			seenLink[u] = true
			links = append(links, Link{Type: "ed2k", URL: u})
		}
	}
	for _, m := range magRe.FindAllString(blob, -1) {
		u := cleanLinkURL("magnet", m)
		if u != "" && !seenLink[u] {
			seenLink[u] = true
			links = append(links, Link{Type: "magnet", URL: u})
		}
	}
	for _, m := range spHTTPRe.FindAllString(blob, -1) {
		if spPanHost.MatchString(m) && !seenLink[m] {
			seenLink[m] = true
			links = append(links, Link{Type: "pan", URL: m})
		}
		if tid := spTidFromURL(m); tid != "" && !seenLink["tid:"+tid] {
			seenLink["tid:"+tid] = true
			links = append(links, Link{Type: "thread", URL: spReadURL(spKey(tid), false), Code: tid})
		}
	}
	for _, m := range spTidRe.FindAllStringSubmatch(blob, -1) {
		if len(m) > 1 {
			tid := m[1]
			if !seenLink["tid:"+tid] {
				seenLink["tid:"+tid] = true
				links = append(links, Link{Type: "thread", URL: spReadURL(spKey(tid), false), Code: tid})
			}
		}
	}
	return
}

func spCleanText(s string) string {
	s = strings.ReplaceAll(s, "\u00a0", " ")
	lines := strings.Split(s, "\n")
	var out []string
	for _, line := range lines {
		line = strings.TrimSpace(line)
		if line == "" {
			if len(out) > 0 && out[len(out)-1] != "" {
				out = append(out, "")
			}
			continue
		}
		out = append(out, line)
	}
	return strings.TrimSpace(strings.Join(out, "\n"))
}

func parseSPPosts(html string, latest bool) []Post {
	html = decodeHTML(html)
	doc, err := goquery.NewDocumentFromReader(strings.NewReader(html))
	if err != nil {
		return nil
	}
	var posts []Post
	doc.Find("table.js-post").Each(func(_ int, post *goquery.Selection) {
		content := post.Find("div.tpc_content [id^=read_], div.tpc_content[id^=read_], [id^=read_]").First()
		if content.Length() == 0 {
			content = post.Find("div.tpc_content").First()
		}
		if content.Length() == 0 {
			return
		}
		pid := strings.TrimPrefix(content.AttrOr("id", ""), "read_")
		if pid == "" {
			if content.Is("#read_tpc") || post.Find("#read_tpc").Length() > 0 {
				pid = "tpc"
			}
		}
		cell := post.Find("th.r_one").First()
		floor := strings.TrimSpace(cell.Find(".tiptop .fl .s3").First().Text())
		if floor == "" {
			floor = strings.TrimSpace(cell.Find(".tiptop .fl").First().Text())
		}
		if pid == "tpc" {
			floor = "楼主"
		} else if strings.HasPrefix(floor, "B") && strings.HasSuffix(floor, "F") {
			n := strings.TrimSuffix(strings.TrimPrefix(floor, "B"), "F")
			if n != "" {
				floor = n + "楼"
			}
		} else if floor == "GF" {
			floor = "楼主"
		}
		author := strings.TrimSpace(post.Find("th.r_two a[href*='uid'] strong").First().Text())
		if author == "" {
			author = strings.TrimSpace(post.Find("th.r_two a[href*='uid']").First().Text())
		}
		timeText := strings.TrimSpace(cell.Find(".tiptop .gray").AttrOr("title", ""))
		if timeText == "" {
			timeText = strings.TrimSpace(cell.Find(".tiptop .gray").First().Text())
		}
		if m := regexp.MustCompile(`\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}`).FindString(timeText); m != "" {
			timeText = m
		}
		clone := content.Clone()
		var sale *SaleBox
		clone.Find("h6.quote.jumbotron").Each(func(_ int, h *goquery.Selection) {
			if sale == nil {
				sale = parseSPSaleBox(h)
			}
			h.Remove()
		})
		clone.Find("script, style, noscript").Remove()
		imgs, links := collectSPMedia(content)
		text := spCleanText(clone.Text())
		if text == "" && len(imgs) == 0 && sale == nil && len(links) == 0 {
			return
		}
		best := strings.Contains(text, "最佳答案") || strings.Contains(clone.Text(), "最佳答案奖励")
		if !best {
			best = post.Find(".tips, .s3").FilterFunction(func(_ int, n *goquery.Selection) bool {
				return strings.Contains(n.Text(), "最佳答案")
			}).Length() > 0
		}
		posts = append(posts, Post{
			PID: pid, Floor: floor, Author: author, Time: timeText,
			Text: text, Images: imgs, Links: links, Sale: sale, Latest: latest && pid != "tpc",
			Best: best,
		})
	})
	if len(posts) == 0 {
		root := doc.Find("#read_tpc").First()
		if root.Length() == 0 {
			root = doc.Find("div.tpc_content, div[id^=read_]").First()
		}
		if root.Length() > 0 {
			imgs, links := collectSPMedia(root)
			sale := parseSPSaleBox(doc.Find("h6.quote.jumbotron").First())
			posts = append(posts, Post{
				PID: "tpc", Floor: "楼主", Text: spCleanText(root.Text()),
				Images: imgs, Links: links, Sale: sale,
			})
		}
	}
	return posts
}

func spTidFromURL(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	low := strings.ToLower(s)
	if strings.Contains(low, "javascript:") {
		return ""
	}
	m := spTidRe.FindStringSubmatch(s)
	if len(m) > 1 {
		return m[1]
	}
	return ""
}

func spReadURL(tid string, last bool) string {
	raw := spRawTid(tid)
	if last {
		return spHost + "read.php?tid-" + raw + "-page-e.html"
	}
	return spHost + "read.php?tid-" + raw + ".html"
}

func mergeSPPosts(base, extra []Post) []Post {
	seen := map[string]bool{}
	var out []Post
	for _, p := range base {
		key := p.PID
		if key == "" {
			key = p.Floor + "|" + p.Author + "|" + p.Text
		}
		if seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, p)
	}
	for _, p := range extra {
		key := p.PID
		if key == "" {
			key = p.Floor + "|" + p.Author + "|" + p.Text
		}
		if seen[key] {
			continue
		}
		seen[key] = true
		out = append(out, p)
	}
	return out
}

func flattenSPPosts(posts []Post) (images []string, links []Link) {
	seenImg, seenLink := map[string]bool{}, map[string]bool{}
	for _, p := range posts {
		for _, u := range p.Images {
			if !seenImg[u] {
				seenImg[u] = true
				images = append(images, u)
			}
		}
		for _, l := range p.Links {
			if !seenLink[l.URL] {
				seenLink[l.URL] = true
				links = append(links, l)
			}
		}
	}
	return
}

func firstSPSale(posts []Post) *SaleBox {
	for _, p := range posts {
		if p.Sale != nil && p.Sale.Locked && p.Sale.BuyURL != "" {
			return p.Sale
		}
	}
	for _, p := range posts {
		if p.Sale != nil {
			return p.Sale
		}
	}
	return nil
}

func buySPTopic(buyPath string) (bool, string) {
	u := spAbs(buyPath)
	parsed, err := url.Parse(u)
	if err != nil || parsed.Path != "/job.php" {
		return false, "购买链接无效"
	}
	q := parsed.Query()
	if q.Get("action") != "buytopic" {
		return false, "购买链接无效"
	}
	html, err := fetchSPHTML(u)
	if err != nil {
		log.Printf("site B buy: %v", err)
		return false, err.Error()
	}
	if spBuySuccess(html) {
		saveSPSession()
		return true, "购买完成"
	}
	if msg := spBuyFailMessage(html); msg != "" {
		return false, msg
	}
	if action, form, ok := parseSPBuyForm(html, u); ok {
		postURL := spAbs(action)
		html2, err := fetchSPPost(postURL, form)
		if err != nil {
			return false, err.Error()
		}
		if spBuySuccess(html2) {
			saveSPSession()
			return true, "购买完成"
		}
		if msg := spBuyFailMessage(html2); msg != "" {
			return false, msg
		}
		// Some paid buys just bounce back to the thread.
		if strings.Contains(html2, "read.php?tid=") && !strings.Contains(html2, "愿意购买") {
			saveSPSession()
			return true, "购买完成"
		}
		return false, "购买未确认，请稍后重试"
	}
	if strings.Contains(html, "read.php?tid=") {
		saveSPSession()
		return true, "购买完成"
	}
	return false, "未能完成购买"
}

func hydrateSPThread(t *Thread) {
	if t == nil {
		return
	}
	page1 := spReadURL(t.TID, false)
	html, err := fetchSPHTML(page1)
	if err != nil && t.Href != "" {
		html, err = fetchSPHTML(t.Href)
	}
	if err != nil {
		return
	}
	posts := parseSPPosts(html, false)
	if sale := firstSPSale(posts); sale != nil && sale.Locked && sale.Price == 0 && sale.BuyURL != "" {
		if ok, _ := buySPTopic(sale.BuyURL); ok {
			logSync("sp", "buy", t.Title, "免费帖已购买")
			time.Sleep(400 * time.Millisecond)
			if html2, err2 := fetchSPHTML(page1); err2 == nil {
				posts = parseSPPosts(html2, false)
			}
		}
	}
	if lastHTML, err := fetchSPHTML(spReadURL(t.TID, true)); err == nil {
		latest := parseSPPosts(lastHTML, true)
		posts = mergeSPPosts(posts, latest)
	}
	posts, _ = attachSPSecrets(posts, nil)
	imgs, links := flattenSPPosts(posts)
	t.Posts = posts
	t.Images = imgs
	t.Links = links
	if len(posts) > 0 && posts[0].Time != "" {
		t.PostTime = posts[0].Time
	}
	fillThreadFlags(t)
	t.FetchedAt = time.Now().UnixMilli()
	store.mu.Lock()
	if cur := store.Threads[t.TID]; cur != nil {
		cur.Posts = posts
		cur.Images = imgs
		cur.Links = links
		if t.PostTime != "" {
			cur.PostTime = t.PostTime
		}
		cur.FetchedAt = t.FetchedAt
		persistThread(cur)
	} else {
		persistThread(t)
	}
	store.mu.Unlock()
	if len(imgs) > 0 {
		go prefetchImages(append([]string(nil), imgs...))
	}
}

func prefetchImages(urls []string) {
	for _, u := range urls {
		_, _, _, _ = fetchOriginImage(u, false)
		time.Sleep(80 * time.Millisecond)
	}
}

func spEnqueue(tid string) {
	spQMu.Lock()
	spQ = append(spQ, tid)
	spQMu.Unlock()
}

func spUpsert(t *Thread) {
	store.mu.Lock()
	old, ok := store.Threads[t.TID]
	if ok {
		if len(old.Images) > 0 && len(t.Images) == 0 {
			t.Images = old.Images
			t.Links = old.Links
		}
		if len(old.Posts) > 0 && len(t.Posts) == 0 {
			t.Posts = old.Posts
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
	store.mu.Unlock()
	persistThread(t)
	if !ok {
		spEnqueue(t.TID)
	}
}

func spCrawlBoard(board spBoard, page int) error {
	setForumStatus("sp", fmt.Sprintf("站点 B %s 第 %d 页", board.Name, page))
	logSync("sp", "list", board.Name, fmt.Sprintf("第 %d 页", page))
	u := fmt.Sprintf("%sthread.php?fid-%s-page-%d.html", spHost, board.FID, page)
	html, err := fetchSPHTML(u)
	if err != nil {
		setForumStatus("sp", "站点 B 拉取失败: "+err.Error())
		return err
	}
	items := parseSPList(html, board.Name, page)
	for _, t := range items {
		spUpsert(t)
	}
	saveDB()
	return nil
}

func spPumpDetails() {
	for {
		spQMu.Lock()
		if len(spQ) == 0 {
			spQMu.Unlock()
			return
		}
		tid := spQ[0]
		spQ = spQ[1:]
		spQMu.Unlock()
		store.mu.RLock()
		t := store.Threads[tid]
		store.mu.RUnlock()
		if t == nil {
			continue
		}
		setForumStatus("sp", "站点 B 读取 "+clip(t.Title, 24))
		logSync("sp", "detail", t.Title, "读取正文")
		hydrateSPThread(t)
		saveDB()
		time.Sleep(280 * time.Millisecond)
	}
}

func spCrawlLoop() {
	if !spReady {
		return
	}
	for page := 1; page <= spPages; page++ {
		for _, b := range spBoards {
			if err := spCrawlBoard(b, page); err != nil {
				time.Sleep(2 * time.Second)
				continue
			}
			time.Sleep(350 * time.Millisecond)
		}
		go spPumpDetails()
	}
	store.mu.RLock()
	n := 0
	for id := range store.Threads {
		if isSPTid(id) {
			n++
		}
	}
	store.mu.RUnlock()
	setForumStatus("sp", fmt.Sprintf("站点 B 已收录 %d 帖", n))
}

func spPollLoop() {
	for {
		time.Sleep(pollEvery)
		if !spReady {
			continue
		}
		for page := 1; page <= spPollPages; page++ {
			for _, b := range spBoards {
				_ = spCrawlBoard(b, page)
				time.Sleep(350 * time.Millisecond)
			}
		}
		go spPumpDetails()
	}
}

func spSyncNow() {
	if !spReady {
		return
	}
	go func() {
		for _, b := range spBoards {
			_ = spCrawlBoard(b, 1)
		}
		go spPumpDetails()
	}()
}

func countForum(forum string) int {
	store.mu.RLock()
	defer store.mu.RUnlock()
	n := 0
	for id := range store.Threads {
		sp := isSPTid(id)
		if forum == "sp" && sp {
			n++
		} else if forum != "sp" && !sp {
			n++
		}
	}
	return n
}
