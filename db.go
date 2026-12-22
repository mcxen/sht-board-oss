package main

import (
	"database/sql"
	"encoding/json"
	"path/filepath"
	"time"

	_ "modernc.org/sqlite"
)

var db *sql.DB

type HistoryItem struct {
	TID      string `json:"tid"`
	Title    string `json:"title"`
	Type     string `json:"type"`
	Cover    string `json:"cover"`
	ViewedAt int64  `json:"viewedAt"`
	LastIdx  int    `json:"lastIdx"`
}

func openDB() {
	var err error
	db, err = sql.Open("sqlite", filepath.Join(dataDir, "board.db")+"?_pragma=busy_timeout(5000)&_pragma=journal_mode(WAL)")
	if err != nil {
		panic(err)
	}
	_, _ = db.Exec(`
CREATE TABLE IF NOT EXISTS threads (
  tid TEXT PRIMARY KEY,
  title TEXT,
  type TEXT,
  href TEXT,
  author TEXT,
  images TEXT,
  links TEXT,
  fetched_at INTEGER,
  list_page INTEGER
);
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS history (
  tid TEXT PRIMARY KEY,
  viewed_at INTEGER,
  last_idx INTEGER
);
CREATE TABLE IF NOT EXISTS favorites (
  tid TEXT PRIMARY KEY,
  saved_at INTEGER,
  last_idx INTEGER
);`)
	_, _ = db.Exec(`ALTER TABLE threads ADD COLUMN posts TEXT`)
	_, _ = db.Exec(`ALTER TABLE threads ADD COLUMN post_time TEXT DEFAULT ''`)
	_, _ = db.Exec(`
CREATE TABLE IF NOT EXISTS sync_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  forum TEXT,
  kind TEXT,
  title TEXT,
  detail TEXT,
  created_at INTEGER
);`)
}

type SyncEvent struct {
	ID     int64  `json:"id"`
	Forum  string `json:"forum"`
	Kind   string `json:"kind"`
	Title  string `json:"title"`
	Detail string `json:"detail"`
	Time   int64  `json:"time"`
}

func logSync(forum, kind, title, detail string) {
	if db == nil {
		return
	}
	_, _ = db.Exec(`INSERT INTO sync_log(forum,kind,title,detail,created_at) VALUES(?,?,?,?,?)`,
		forum, kind, clip(title, 80), clip(detail, 160), time.Now().UnixMilli())
	_, _ = db.Exec(`DELETE FROM sync_log WHERE id NOT IN (SELECT id FROM sync_log ORDER BY id DESC LIMIT 200)`)
}

func listSyncLog(forum string, limit int) []SyncEvent {
	out := []SyncEvent{}
	if db == nil {
		return out
	}
	if limit <= 0 || limit > 200 {
		limit = 80
	}
	rows, err := db.Query(`SELECT id,forum,kind,title,detail,created_at FROM sync_log WHERE forum=? ORDER BY id DESC LIMIT ?`, forum, limit)
	if err != nil {
		return out
	}
	defer rows.Close()
	for rows.Next() {
		var e SyncEvent
		if rows.Scan(&e.ID, &e.Forum, &e.Kind, &e.Title, &e.Detail, &e.Time) == nil {
			out = append(out, e)
		}
	}
	return out
}

func forumQueuePreview(forum string, n int) []map[string]string {
	if n <= 0 {
		n = 8
	}
	var ids []string
	if forum == "sp" {
		spQMu.Lock()
		ids = append([]string(nil), spQ...)
		spQMu.Unlock()
	} else {
		qmu.Lock()
		ids = append([]string(nil), queue...)
		qmu.Unlock()
	}
	out := []map[string]string{}
	store.mu.RLock()
	defer store.mu.RUnlock()
	for i, id := range ids {
		if i >= n {
			break
		}
		title := id
		if t := store.Threads[id]; t != nil && t.Title != "" {
			title = t.Title
		}
		out = append(out, map[string]string{"tid": id, "title": title})
	}
	return out
}

func persistThread(t *Thread) {
	if db == nil || t == nil {
		return
	}
	imgs, _ := json.Marshal(t.Images)
	links, _ := json.Marshal(t.Links)
	posts, _ := json.Marshal(t.Posts)
	_, _ = db.Exec(`INSERT INTO threads(tid,title,type,href,author,images,links,fetched_at,list_page,posts,post_time)
VALUES(?,?,?,?,?,?,?,?,?,?,?)
ON CONFLICT(tid) DO UPDATE SET
 title=excluded.title, type=excluded.type, href=excluded.href, author=excluded.author,
 images=excluded.images, links=excluded.links, fetched_at=excluded.fetched_at, list_page=excluded.list_page,
 posts=excluded.posts, post_time=CASE WHEN excluded.post_time<>'' THEN excluded.post_time ELSE threads.post_time END`,
		t.TID, t.Title, t.Type, t.Href, t.Author, string(imgs), string(links), t.FetchedAt, t.ListPage, string(posts), t.PostTime)
}

func loadThreadsFromDB() {
	if db == nil {
		return
	}
	rows, err := db.Query(`SELECT tid,title,type,href,author,images,links,fetched_at,list_page,IFNULL(posts,''),IFNULL(post_time,'') FROM threads ORDER BY fetched_at DESC`)
	if err != nil {
		return
	}
	defer rows.Close()
	store.Threads = map[string]*Thread{}
	store.Order = nil
	var dirty []*Thread
	for rows.Next() {
		t := &Thread{}
		var imgs, links, posts string
		if err := rows.Scan(&t.TID, &t.Title, &t.Type, &t.Href, &t.Author, &imgs, &links, &t.FetchedAt, &t.ListPage, &posts, &t.PostTime); err != nil {
			continue
		}
		_ = json.Unmarshal([]byte(imgs), &t.Images)
		_ = json.Unmarshal([]byte(links), &t.Links)
		if posts != "" && posts != "null" {
			_ = json.Unmarshal([]byte(posts), &t.Posts)
		}
		if t.PostTime == "" && len(t.Posts) > 0 && t.Posts[0].Time != "" {
			t.PostTime = t.Posts[0].Time
		}
		if t.Images == nil {
			t.Images = []string{}
		}
		if t.Links == nil {
			t.Links = []Link{}
		} else if cleaned, changed := sanitizeLinks(t.Links); changed {
			t.Links = cleaned
			dirty = append(dirty, t)
		}
		store.Threads[t.TID] = t
		store.Order = append(store.Order, t.TID)
	}
	_ = rows.Close()
	for _, t := range dirty {
		persistThread(t)
	}
	if v := metaGet("crawledPage"); v != "" {
		n := 0
		for _, c := range v {
			if c >= '0' && c <= '9' {
				n = n*10 + int(c-'0')
			}
		}
		store.CrawledPage = n
	}
}

func metaSet(k, v string) {
	if db == nil {
		return
	}
	_, _ = db.Exec(`INSERT INTO meta(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v`, k, v)
}

func metaGet(k string) string {
	if db == nil {
		return ""
	}
	var v string
	_ = db.QueryRow(`SELECT v FROM meta WHERE k=?`, k).Scan(&v)
	return v
}

func saveHistory(tid string, idx int) {
	if db == nil || tid == "" {
		return
	}
	_, _ = db.Exec(`INSERT INTO history(tid, viewed_at, last_idx) VALUES(?,?,?)
ON CONFLICT(tid) DO UPDATE SET viewed_at=excluded.viewed_at, last_idx=excluded.last_idx`,
		tid, time.Now().UnixMilli(), idx)
}

func listHistory(limit int) []HistoryItem {
	out := []HistoryItem{}
	if db == nil {
		return out
	}
	rows, err := db.Query(`SELECT h.tid, h.viewed_at, h.last_idx FROM history h ORDER BY h.viewed_at DESC LIMIT ?`, limit)
	if err != nil {
		return out
	}
	defer rows.Close()
	store.mu.RLock()
	defer store.mu.RUnlock()
	for rows.Next() {
		it := HistoryItem{}
		if err := rows.Scan(&it.TID, &it.ViewedAt, &it.LastIdx); err != nil {
			continue
		}
		if t := store.Threads[it.TID]; t != nil {
			it.Title = t.Title
			it.Type = t.Type
			if len(t.Images) > 0 {
				it.Cover = t.Images[0]
				for _, u := range t.Images {
					if len(u) > 4 && u[len(u)-4:] != ".gif" && u[len(u)-4:] != ".GIF" {
						it.Cover = u
						break
					}
				}
			}
		}
		out = append(out, it)
	}
	return out
}

func listViewedTids() map[string]int64 {
	out := map[string]int64{}
	if db == nil {
		return out
	}
	rows, err := db.Query(`SELECT tid, viewed_at FROM history`)
	if err != nil {
		return out
	}
	defer rows.Close()
	for rows.Next() {
		var tid string
		var viewedAt int64
		if err := rows.Scan(&tid, &viewedAt); err == nil && tid != "" {
			out[tid] = viewedAt
		}
	}
	return out
}

func clearHistory() {
	if db == nil {
		return
	}
	_, _ = db.Exec(`DELETE FROM history`)
}

func coverOfThread(t *Thread) string {
	if t == nil || len(t.Images) == 0 {
		return ""
	}
	cover := t.Images[0]
	for _, u := range t.Images {
		if len(u) > 4 {
			ext := u[len(u)-4:]
			if ext != ".gif" && ext != ".GIF" {
				return u
			}
		}
	}
	return cover
}

func saveFavorite(tid string, idx int) {
	if db == nil || tid == "" {
		return
	}
	_, _ = db.Exec(`INSERT INTO favorites(tid, saved_at, last_idx) VALUES(?,?,?)
ON CONFLICT(tid) DO UPDATE SET saved_at=excluded.saved_at, last_idx=excluded.last_idx`,
		tid, time.Now().UnixMilli(), idx)
}

func removeFavorite(tid string) {
	if db == nil || tid == "" {
		return
	}
	_, _ = db.Exec(`DELETE FROM favorites WHERE tid=?`, tid)
}

func listFavoriteTids() map[string]int64 {
	out := map[string]int64{}
	if db == nil {
		return out
	}
	rows, err := db.Query(`SELECT tid, saved_at FROM favorites`)
	if err != nil {
		return out
	}
	defer rows.Close()
	for rows.Next() {
		var tid string
		var at int64
		if err := rows.Scan(&tid, &at); err == nil && tid != "" {
			out[tid] = at
		}
	}
	return out
}

func listFavorites(limit int) []HistoryItem {
	out := []HistoryItem{}
	if db == nil {
		return out
	}
	if limit <= 0 {
		limit = 80
	}
	rows, err := db.Query(`SELECT tid, saved_at, last_idx FROM favorites ORDER BY saved_at DESC LIMIT ?`, limit)
	if err != nil {
		return out
	}
	defer rows.Close()
	store.mu.RLock()
	defer store.mu.RUnlock()
	for rows.Next() {
		it := HistoryItem{}
		if err := rows.Scan(&it.TID, &it.ViewedAt, &it.LastIdx); err != nil {
			continue
		}
		if t := store.Threads[it.TID]; t != nil {
			it.Title = t.Title
			it.Type = t.Type
			it.Cover = coverOfThread(t)
		}
		out = append(out, it)
	}
	return out
}

func filterForumItems(items []HistoryItem, forum string) []HistoryItem {
	out := items[:0]
	for _, it := range items {
		sp := isSPTid(it.TID)
		if (forum == "sp" && sp) || (forum != "sp" && !sp) {
			out = append(out, it)
		}
	}
	return out
}

func filterForumMap(m map[string]int64, forum string) map[string]int64 {
	for k := range m {
		sp := isSPTid(k)
		if (forum == "sp" && !sp) || (forum != "sp" && sp) {
			delete(m, k)
		}
	}
	return m
}
