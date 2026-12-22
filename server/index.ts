import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createWriteStream } from "node:fs";
import { dirname, extname, join } from "node:path";
import { createHash } from "node:crypto";
import { load } from "cheerio";
import { pipeline } from "node:stream/promises";
import { Readable } from "node:stream";

const ROOT = join(import.meta.dir, "..");
const DATA = join(ROOT, "data");
const MEDIA = join(DATA, "media");
const DB = join(DATA, "threads.json");
if (!process.env.SHT_URL || !process.env.SHT_FID) throw new Error("Set SHT_URL and SHT_FID");
const HOST = new URL("/", process.env.SHT_URL).href;
const FID = process.env.SHT_FID;
const POLL_MS = 3 * 60 * 1000;
const PORT = 8788;

type Link = { type: string; url: string };
type Thread = {
  tid: string;
  title: string;
  type: string;
  href: string;
  author: string;
  images: string[];
  links: Link[];
  fetchedAt: number;
  listPage: number;
};

type Store = {
  threads: Record<string, Thread>;
  order: string[];
  crawledPage: number;
  lastSync: number;
  status: string;
};

const skipImg = /(none\.gif|static\/image\/(smiley|common|hrline)|\/hrline\/|\/smiley\/)/i;
const cookies = new Map<string, string>();
let userAgent =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Safari/537.36";

async function loadSession() {
  try {
    const raw = JSON.parse(await readFile(join(DATA, "session.json"), "utf8")) as {
      ua?: string;
      cookies?: { name: string; value: string }[];
    };
    if (raw.ua) userAgent = raw.ua;
    for (const c of raw.cookies || []) cookies.set(c.name, c.value);
  } catch {}
}
const store: Store = {
  threads: {},
  order: [],
  crawledPage: 0,
  lastSync: 0,
  status: "启动中",
};
const detailQueue: string[] = [];
let crawling = false;
let detailing = false;

function cookieHeader() {
  return [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

function takeCookies(res: Response) {
  const raw = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
  const one = res.headers.get("set-cookie");
  const list = raw.length ? raw : one ? [one] : [];
  for (const line of list) {
    const part = line.split(";")[0];
    const i = part.indexOf("=");
    if (i > 0) cookies.set(part.slice(0, i).trim(), part.slice(i + 1).trim());
  }
}

async function fetchText(url: string) {
  const res = await fetch(url, {
    headers: {
      "user-agent": userAgent,
      cookie: cookieHeader(),
      referer: HOST,
      accept: "text/html,application/xhtml+xml",
    },
    redirect: "follow",
  });
  takeCookies(res);
  return { url: res.url, html: await res.text(), status: res.status };
}

function decodeCf(hex: string) {
  const key = parseInt(hex.slice(0, 2), 16);
  let out = "";
  for (let i = 2; i < hex.length; i += 2) {
    out += String.fromCharCode(parseInt(hex.slice(i, i + 2), 16) ^ key);
  }
  return out;
}

function decodeHtml(html: string) {
  return html.replace(
    /<a[^>]*class="[^"]*__cf_email__[^"]*"[^>]*data-cfemail="([^"]+)"[^>]*>[\s\S]*?<\/a>/gi,
    (_, hex) => decodeCf(hex),
  );
}

function abs(href: string, base = HOST) {
  try {
    return new URL(href, base).href;
  } catch {
    return href;
  }
}

function extractLinks(html: string): Link[] {
  const text = decodeHtml(html)
    .replace(/&amp;/g, "&")
    .replace(/<[^>]+>/g, " ");
  const found: Link[] = [];
  const seen = new Set<string>();
  const add = (type: string, raw: string) => {
    const url = raw.replace(/[)\]}>.,;]+$/g, "");
    if (!url || seen.has(url)) return;
    seen.add(url);
    found.push({ type, url });
  };
  for (const m of text.match(/ed2k:\/\/\|file\|[^\s<>"']+/gi) || []) add("ed2k", m);
  for (const m of text.match(/magnet:\?[^\s<>"']+/gi) || []) add("magnet", m);
  return found;
}

function extractImages($: ReturnType<typeof load>, pageUrl: string) {
  const urls: string[] = [];
  const seen = new Set<string>();
  const posts = $("td[id^='postmessage_'], div[id^='postmessage_']").toArray();
  const roots = posts.length ? [posts[0]] : $("body").toArray();
  for (const root of roots) {
    $(root)
      .find("img")
      .each((_, img) => {
        const raw = $(img).attr("zoomfile") || $(img).attr("file") || $(img).attr("src") || "";
        if (!raw || raw === "undefined") return;
        const url = abs(raw, pageUrl);
        if (!/^https?:/i.test(url) || skipImg.test(url) || seen.has(url)) return;
        seen.add(url);
        urls.push(url);
      });
  }
  return urls.slice(0, 80);
}

async function passGate(html: string) {
  if (!/满\s*18\s*岁|请点此进入|please click here/i.test(html) || html.includes("threadlisttableid")) return html;
  const $ = load(html);
  let href = "";
  $("a").each((_, a) => {
    const t = ($(a).text() || "").replace(/\s+/g, "");
    if (/满18岁|请点此进入|请点击这里|over18|pleaseclickhere/i.test(t)) href = abs($(a).attr("href") || "");
  });
  if (!href) return html;
  store.status = "正在确认成年入口";
  const next = await fetchText(href);
  return next.html;
}

function parseList(html: string, page: number) {
  const $ = load(html);
  const items: Omit<Thread, "images" | "links" | "fetchedAt">[] = [];
  $("#threadlisttableid tbody[id^='normalthread_']").each((_, tb) => {
    const id = String($(tb).attr("id") || "").replace("normalthread_", "");
    const a = $(tb).find("a.s.xst, a.xst").first();
    const type = $(tb).find("th em a").first().text().trim();
    const title = a.text().trim();
    const href = abs(a.attr("href") || "");
    const author = $(tb).find("td.by cite a").first().text().trim();
    if (!id || !title || !href || /版务/.test(type)) return;
    items.push({ tid: id, title, type, href, author, listPage: page });
  });
  const nxt = $("#fd_page_bottom a.nxt, a.nxt").attr("href");
  return { items, next: nxt ? abs(nxt) : "" };
}

async function fetchThread(item: Omit<Thread, "images" | "links" | "fetchedAt">) {
  const { html, url } = await fetchText(item.href);
  const $ = load(html);
  return {
    ...item,
    images: extractImages($, url),
    links: extractLinks($("td[id^='postmessage_']").first().html() || html),
    fetchedAt: Date.now(),
  } satisfies Thread;
}

async function save() {
  await mkdir(DATA, { recursive: true });
  await writeFile(DB, JSON.stringify(store, null, 2));
}

async function loadDb() {
  await mkdir(MEDIA, { recursive: true });
  try {
    const raw = JSON.parse(await readFile(DB, "utf8")) as Store;
    Object.assign(store, raw);
    store.threads ||= {};
    store.order ||= [];
  } catch {
    await save();
  }
}

function upsert(thread: Thread) {
  const fresh = !store.threads[thread.tid];
  store.threads[thread.tid] = thread;
  if (fresh) store.order.unshift(thread.tid);
  if (!detailQueue.includes(thread.tid) && thread.images.length === 0) detailQueue.push(thread.tid);
}

async function crawlList(page: number) {
  const url =
    page <= 1
      ? `${HOST}forum-${FID}-1.html`
      : `${HOST}forum.php?mod=forumdisplay&fid=${FID}&orderby=lastpost&page=${page}`;
  store.status = `正在拉取列表第 ${page} 页`;
  let { html } = await fetchText(url);
  html = await passGate(html);
  const parsed = parseList(html, page);
  for (const item of parsed.items) {
    if (store.threads[item.tid]?.images.length) continue;
    upsert({ ...item, images: store.threads[item.tid]?.images || [], links: store.threads[item.tid]?.links || [], fetchedAt: Date.now() });
    if (!store.threads[item.tid].images.length) detailQueue.push(item.tid);
  }
  store.crawledPage = Math.max(store.crawledPage, page);
  store.lastSync = Date.now();
  await save();
  return parsed;
}

async function pumpDetails() {
  if (detailing) return;
  detailing = true;
  while (detailQueue.length) {
    const tid = detailQueue.shift();
    if (!tid) break;
    const item = store.threads[tid];
    if (!item || item.images.length) continue;
    try {
      store.status = `正在读取帖子 ${item.title.slice(0, 24)}`;
      const full = await fetchThread(item);
      store.threads[tid] = full;
      await save();
    } catch (err) {
      store.status = `读帖失败 ${tid}`;
    }
    await Bun.sleep(250);
  }
  detailing = false;
  store.status = `待命 · ${store.order.length} 帖`;
}

async function crawlLoop() {
  if (crawling) return;
  crawling = true;
  try {
    await crawlList(1);
    pumpDetails();
    const start = Math.max(2, store.crawledPage + 1);
    for (let page = start; page <= 80; page++) {
      await crawlList(page);
      pumpDetails();
      await Bun.sleep(400);
    }
  } catch (err) {
    store.status = `抓取中断：${String(err)}`;
  }
  crawling = false;
}

async function pollLatest() {
  try {
    await crawlList(1);
    await crawlList(2);
    pumpDetails();
  } catch {
    store.status = "刷新最新失败，稍后重试";
  }
}

function mediaKey(url: string) {
  const hash = createHash("sha1").update(url).digest("hex").slice(0, 20);
  const ext = extname(new URL(url).pathname) || ".jpg";
  return hash + (ext.length <= 8 ? ext : ".jpg");
}

async function cachedImage(url: string) {
  const name = mediaKey(url);
  const path = join(MEDIA, name);
  try {
    return { path, buf: await readFile(path), name };
  } catch {
    const res = await fetch(url, {
      headers: {
        referer: HOST,
        "user-agent": userAgent,
      },
    });
    if (!res.ok || !res.body) throw new Error("img " + res.status);
    await mkdir(dirname(path), { recursive: true });
    await pipeline(Readable.fromWeb(res.body as any), createWriteStream(path));
    return { path, buf: await readFile(path), name };
  }
}

function json(data: unknown, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
}

await loadDb();
await loadSession();
crawlLoop();
setInterval(pollLatest, POLL_MS);

Bun.serve({
  port: PORT,
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/api/status") {
      return json({
        status: store.status,
        lastSync: store.lastSync,
        count: store.order.length,
        queued: detailQueue.length,
        crawledPage: store.crawledPage,
      });
    }
    if (url.pathname === "/api/threads") {
      const q = (url.searchParams.get("q") || "").trim().toLowerCase();
      const limit = Math.min(200, Number(url.searchParams.get("limit") || 80));
      const offset = Number(url.searchParams.get("offset") || 0);
      const rows = store.order
        .map((id) => store.threads[id])
        .filter(Boolean)
        .filter((t) => !q || `${t.type} ${t.title}`.toLowerCase().includes(q))
        .slice(offset, offset + limit);
      return json({ total: store.order.length, items: rows });
    }
    if (url.pathname === "/api/thread") {
      const tid = url.searchParams.get("tid") || "";
      const t = store.threads[tid];
      if (!t) return json({ error: "not found" }, 404);
      if (!t.images.length) {
        try {
          store.threads[tid] = await fetchThread(t);
          await save();
        } catch {}
      }
      return json(store.threads[tid]);
    }
    if (url.pathname === "/api/sync") {
      pollLatest();
      return json({ ok: true });
    }
    if (url.pathname === "/api/img") {
      const target = url.searchParams.get("u") || "";
      if (!/^https?:/i.test(target)) return new Response("bad url", { status: 400 });
      try {
        const file = await cachedImage(target);
        const type =
          extname(file.name) === ".gif"
            ? "image/gif"
            : extname(file.name) === ".webp"
              ? "image/webp"
              : extname(file.name) === ".png"
                ? "image/png"
                : "image/jpeg";
        return new Response(file.buf, {
          headers: { "content-type": type, "cache-control": "public, max-age=86400" },
        });
      } catch {
        return new Response("img fail", { status: 502 });
      }
    }
    return new Response("ok");
  },
});

console.log(`sht-board api http://127.0.0.1:${PORT}`);
