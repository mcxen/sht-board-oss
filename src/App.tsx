import {
  ArrowUp,
  Check,
  ChevronDown,
  Columns3,
  Copy,
  Eye,
  EyeOff,
  Filter,
  History,
  Images,
  LayoutGrid,
  Link2,
  List,
  LoaderCircle,
  RefreshCw,
  Search,
  Settings,
  Star,
  Sun,
  Moon,
  EllipsisVertical,
  X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { FrostImg } from "./components/FrostImg";
import { HoverPreview, type HoverPreviewHandle } from "./components/HoverPreview";
import { Lightbox } from "./components/Lightbox";
import { PosterCard } from "./components/PosterCard";
import { SettingsModal } from "./components/SettingsModal";
import {
  categoryDotClass,
  categoryTextClass,
  copyText,
  shortTypeLabel,
  formatResourceCopy,
  coverOf,
  imgSrc,
  imgs,
  isAnimUrl,
  parseWhitelist,
  type Hist,
  type ReadFilter,
  type Thread,
  type ViewMode,
} from "./types";

const PAGE_BATCH = 30;
const PAGE_SIZE = 60;

function applyTheme(theme: "dark" | "light") {
  const root = document.documentElement;
  root.classList.toggle("light", theme === "light");
  root.style.colorScheme = theme;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute("content", theme === "light" ? "#f4f6fb" : "#090a0f");
}


const VIEW_TABS = [
  { id: "list", Icon: List, label: "列表" },
  { id: "poster", Icon: LayoutGrid, label: "海报" },
  { id: "waterfall", Icon: Columns3, label: "瀑布流" },
] as const;

export default function App() {
  const [items, setItems] = useState<Thread[]>([]);
  const [q, setQ] = useState("");
  const [activeType, setActiveType] = useState("");
  const [view, setView] = useState<ViewMode>("list");
  const [status, setStatus] = useState("连接中");
  const [proxyInfo, setProxyInfo] = useState("");
  const [count, setCount] = useState(0);
  const [active, setActive] = useState<Thread | null>(null);
  const [navQueue, setNavQueue] = useState<Thread[]>([]);
  const [idx, setIdx] = useState(0);
  const [hist, setHist] = useState<Hist[]>([]);
  const [histOpen, setHistOpen] = useState(false);
  const [favs, setFavs] = useState<Hist[]>([]);
  const [favMap, setFavMap] = useState<Record<string, number>>({});
  const [favOpen, setFavOpen] = useState(true);
  const [viewedMap, setViewedMap] = useState<Record<string, number>>({});
  const [readFilter, setReadFilter] = useState<ReadFilter>("all");
  const [tagFilter, setTagFilter] = useState("");
  const [titleVisible, setTitleVisible] = useState(true);
  const [linksOpenPref, setLinksOpenPref] = useState<boolean | null>(null);
  const [floorsOpen, setFloorsOpen] = useState(true);
  const [galleryModePref, setGalleryModePref] = useState<"single" | "list" | null>(null);
  const [buyingPath, setBuyingPath] = useState("");
  const [whitelist, setWhitelist] = useState("");
  const [whitelistEnabled, setWhitelistEnabled] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [blur, setBlur] = useState(true);
  const [loadingInitial, setLoadingInitial] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [showScrollTop, setShowScrollTop] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [refetchingTids, setRefetchingTids] = useState<Record<string, boolean>>({});
  const [imgBust, setImgBust] = useState<Record<string, number>>({});
  const [renderLimit, setRenderLimit] = useState(PAGE_BATCH);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [forum, setForum] = useState<"sht" | "sp">("sht");
  const forumRef = useRef<"sht" | "sp">("sht");
  const [theme, setTheme] = useState<"dark" | "light">("dark");
  const [moreOpen, setMoreOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement | null>(null);

  const hoverRef = useRef<HoverPreviewHandle>(null);
  const qRef = useRef(q);
  const readFilterRef = useRef(readFilter);
  const tagFilterRef = useRef(tagFilter);
  const activeRef = useRef(active);
  const loadingMoreRef = useRef(false);
  const itemsLenRef = useRef(0);
  const readyRef = useRef(false);
  const countRef = useRef(0);
  const lastReloadRef = useRef(0);
  const loadMoreRef = useRef<HTMLDivElement | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const autoTriedRef = useRef<Set<string>>(new Set());
  const refetchingRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    qRef.current = q;
  }, [q]);

  useEffect(() => {
    readFilterRef.current = readFilter;
  }, [readFilter]);

  useEffect(() => {
    tagFilterRef.current = tagFilter;
  }, [tagFilter]);

  useEffect(() => {
    activeRef.current = active;
  }, [active]);

  useEffect(() => {
    itemsLenRef.current = items.length;
  }, [items.length]);

  const withForum = useCallback((path: string) => {
    const u = new URL(path, window.location.origin);
    u.searchParams.set("forum", forumRef.current);
    return `${u.pathname}${u.search}`;
  }, []);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToast(null), 2000);
  }, []);

  const savePrefs = useCallback((patch: Record<string, string>) => {
    fetch("/api/prefs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(patch),
    }).catch(() => {});
  }, []);

  const load = useCallback(
    async (query = qRef.current, rf: ReadFilter = readFilterRef.current) => {
      lastReloadRef.current = Date.now();
      try {
        const params = new URLSearchParams({
          limit: String(PAGE_SIZE),
          offset: "0",
          q: query,
        });
        if (rf !== "all") params.set("read", rf);
        if (tagFilterRef.current) params.set("tag", tagFilterRef.current);
        const res = await fetch(withForum(`/api/threads?${params.toString()}`));
        if (!res.ok) return;
        const data = await res.json();
        const nextItems: Thread[] = data.items || [];
        const nextTotal: number = data.total || 0;
        setItems(nextItems);
        setCount(nextTotal);
        setHasMore(
          typeof data.hasMore === "boolean"
            ? data.hasMore
            : nextItems.length < nextTotal,
        );
      } catch {
        // Ignore transient offline errors during polling
      }
    },
    [],
  );

  const loadMore = useCallback(async () => {
    if (loadingMoreRef.current) return;
    loadingMoreRef.current = true;
    setLoadingMore(true);
    try {
      const params = new URLSearchParams({
        limit: String(PAGE_SIZE),
        offset: String(itemsLenRef.current),
        q: qRef.current,
      });
      if (readFilterRef.current !== "all") {
        params.set("read", readFilterRef.current);
      }
      if (tagFilterRef.current) params.set("tag", tagFilterRef.current);
      const res = await fetch(withForum(`/api/threads?${params.toString()}`));
      if (!res.ok) return;
      const data = await res.json();
      const incoming: Thread[] = data.items || [];
      const nextTotal: number = data.total || 0;
      setCount(nextTotal);
      let mergedCount = itemsLenRef.current;
      setItems((prev) => {
        const seen = new Set(prev.map((x) => x.tid));
        const merged = [...prev];
        for (const item of incoming) {
          if (!seen.has(item.tid)) {
            seen.add(item.tid);
            merged.push(item);
          }
        }
        mergedCount = merged.length;
        return merged;
      });
      setRenderLimit((n) => n + PAGE_BATCH);
      setHasMore(
        typeof data.hasMore === "boolean"
          ? data.hasMore
          : incoming.length > 0 && mergedCount < nextTotal,
      );
    } catch {
      // Ignore transient offline errors
    } finally {
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  }, []);

  const refreshStatus = useCallback(async () => {
    try {
      const res = await fetch(withForum("/api/status"));
      if (!res.ok) return null;
      const data = await res.json();
      setStatus(data.status || "");
      setProxyInfo(typeof data.proxy === "string" ? data.proxy : "");
      const prevCount = countRef.current;
      const nextCount = typeof data.count === "number" ? data.count : prevCount;
      countRef.current = nextCount;
      return { prevCount, nextCount };
    } catch {
      // Ignore transient offline errors
      return null;
    }
  }, []);

  const loadHist = useCallback(async () => {
    try {
      const res = await fetch(withForum("/api/history"));
      if (!res.ok) return;
      const data = await res.json();
      setHist(data.items || []);
      if (data.viewedTids && typeof data.viewedTids === "object") {
        setViewedMap(data.viewedTids);
      }
    } catch {
      // Ignore transient offline errors
    }
  }, []);

  const loadFavs = useCallback(async () => {
    try {
      const res = await fetch(withForum("/api/favorites"));
      if (!res.ok) return;
      const data = await res.json();
      setFavs(data.items || []);
      if (data.savedTids && typeof data.savedTids === "object") {
        setFavMap(data.savedTids);
      }
    } catch {
      // Ignore transient offline errors
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const p = await fetch("/api/prefs")
        .then((r) => r.json())
        .catch(() => ({}));
      if (cancelled) return;
      if (p.view === "waterfall" || p.view === "poster" || p.view === "list") {
        setView(p.view);
      }
      if (p.blur === "0") setBlur(false);
      if (p.blur === "1") setBlur(true);
      if (typeof p.whitelist === "string") setWhitelist(p.whitelist);
      if (p.whitelistEnabled === "1") setWhitelistEnabled(true);
      if (p.forum === "sp" || p.forum === "sht") {
        setForum(p.forum);
        forumRef.current = p.forum;
      }
      if (p.theme === "light" || p.theme === "dark") {
        setTheme(p.theme);
        applyTheme(p.theme);
      }
      let initRead: ReadFilter = "all";
      if (
        p.readFilter === "all" ||
        p.readFilter === "unread" ||
        p.readFilter === "read" ||
        p.readFilter === "fav"
      ) {
        initRead = p.readFilter;
        setReadFilter(initRead);
        readFilterRef.current = initRead;
      }
      if (typeof p.activeType === "string" && p.activeType) {
        setActiveType(p.activeType);
      }
      if (p.histOpen === "1") setHistOpen(true);
      if (p.histOpen === "0") setHistOpen(false);
      if (p.favOpen === "1") setFavOpen(true);
      if (p.favOpen === "0") setFavOpen(false);
      if (p.titleVisible === "0") setTitleVisible(false);
      if (p.titleVisible === "1") setTitleVisible(true);
      if (p.linksOpen === "0") setLinksOpenPref(false);
      if (p.linksOpen === "1") setLinksOpenPref(true);
      if (p.floorsOpen === "0") setFloorsOpen(false);
      if (p.floorsOpen === "1") setFloorsOpen(true);
      if (p.galleryMode === "single" || p.galleryMode === "list") {
        setGalleryModePref(p.galleryMode);
      }

      await Promise.all([load("", initRead), refreshStatus(), loadHist(), loadFavs()]);
      if (!cancelled) {
        readyRef.current = true;
        setLoadingInitial(false);
      }
    })();

    const timer = window.setInterval(async () => {
      if (document.hidden || activeRef.current) return;
      const st = await refreshStatus();
      if (!st) return;
      if (itemsLenRef.current > PAGE_SIZE || window.scrollY > 400) return;
      if (
        st.nextCount > st.prevCount ||
        Date.now() - lastReloadRef.current >= 30000
      ) {
        await load(qRef.current, readFilterRef.current);
      }
    }, 5000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, [load, refreshStatus, loadHist, loadFavs]);

  useEffect(() => {
    if (!readyRef.current) return;
    const timer = window.setTimeout(() => {
      setRenderLimit(PAGE_BATCH);
      load(q, readFilter);
    }, 280);
    return () => window.clearTimeout(timer);
  }, [q, readFilter, tagFilter, load]);

  useEffect(() => {
    if (!moreOpen) return;
    const onDoc = (e: MouseEvent) => {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) {
        setMoreOpen(false);
      }
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [moreOpen]);

  useEffect(() => {
    const onScroll = () => {
      setShowScrollTop(window.scrollY > 480);
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  const categories = useMemo(() => {
    const counts = new Map<string, number>();
    for (const t of items) {
      if (!t || !t.title) continue;
      const key = t.type?.trim() || "未分类";
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  }, [items]);

  const visible = useMemo(() => {
    return items.filter((t) => {
      if (!t || !t.title) return false;
      if (!activeType) return true;
      const typ = t.type?.trim() || "未分类";
      return typ === activeType;
    });
  }, [items, activeType]);

  const rendered = useMemo(
    () => visible.slice(0, renderLimit),
    [visible, renderLimit],
  );

  useEffect(() => {
    const el = loadMoreRef.current;
    if (!el) return;
    if (renderLimit >= visible.length && !hasMore) return;
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        if (renderLimit < visible.length) {
          setRenderLimit((n) => Math.min(n + PAGE_BATCH, visible.length));
        } else if (hasMore && !loadingMoreRef.current) {
          void loadMore();
        }
      },
      { rootMargin: "800px" },
    );
    io.observe(el);
    return () => io.disconnect();
  }, [renderLimit, visible.length, hasMore, view, loadMore]);

  function changeForum(next: "sht" | "sp") {
    if (next === forumRef.current) return;
    hoverRef.current?.hide();
    setForum(next);
    forumRef.current = next;
    setActive(null);
    setActiveType("");
    savePrefs({ forum: next, activeType: "" });
    setItems([]);
    setCount(0);
    setRenderLimit(PAGE_BATCH);
    fetch("/api/prefs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ forum: next }),
    }).catch(() => {});
    void Promise.all([load(qRef.current, readFilterRef.current), refreshStatus(), loadHist(), loadFavs()]);
  }

  function changeView(v: ViewMode) {
    hoverRef.current?.hide();
    setView(v);
    setMoreOpen(false);
    setRenderLimit(PAGE_BATCH);
    fetch("/api/prefs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ view: v }),
    }).catch(() => {});
  }

  function changeTheme(next: "dark" | "light") {
    setTheme(next);
    applyTheme(next);
    setMoreOpen(false);
    fetch("/api/prefs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ theme: next }),
    }).catch(() => {});
  }

  function changeBlur(next: boolean) {
    setBlur(next);
    fetch("/api/prefs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ blur: next ? "1" : "0" }),
    }).catch(() => {});
  }

  const open = useCallback(
    (t: Thread, start = 0, snapshotList?: Thread[]) => {
      hoverRef.current?.hide();
      if (snapshotList) {
        setNavQueue(snapshotList);
      }
      setActive(t);
      setIdx(start);
      setViewedMap((prev) => ({ ...prev, [t.tid]: Date.now() }));
      fetch("/api/history", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ tid: t.tid, idx: start }),
      }).catch(() => {});
      fetch("/api/prefs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ lastTid: t.tid, lastIdx: String(start) }),
      }).catch(() => {});
      window.setTimeout(loadHist, 200);
    },
    [loadHist],
  );

  const saveSettings = useCallback(
    async (nextWhitelist: string, nextEnabled: boolean) => {
      await fetch("/api/prefs", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          whitelist: nextWhitelist,
          whitelistEnabled: nextEnabled ? "1" : "0",
        }),
      });
      setWhitelist(nextWhitelist);
      setWhitelistEnabled(nextEnabled);
      setActiveType("");
      setRenderLimit(PAGE_BATCH);
      await load(qRef.current, readFilterRef.current);
      showToast("设置已保存");
    },
    [load, showToast],
  );

  const clearAllHistory = useCallback(async () => {
    await fetch("/api/history", { method: "DELETE" });
    setHist([]);
    setViewedMap({});
    if (readFilterRef.current !== "all") {
      setRenderLimit(PAGE_BATCH);
      await load(qRef.current, readFilterRef.current);
    }
    showToast("已清空浏览记录");
  }, [load, showToast]);

  const whitelistKeywords = useMemo(
    () => parseWhitelist(whitelist),
    [whitelist],
  );
  const whitelistActive = whitelistEnabled && whitelistKeywords.length > 0;

  async function openHistory(h: Hist) {
    const existing = visible.find((x) => x.tid === h.tid) || items.find((x) => x.tid === h.tid);
    if (existing) {
      open(existing, h.lastIdx, visible.some((x) => x.tid === existing.tid) ? visible : [existing]);
      return;
    }
    try {
      const res = await fetch(withForum(`/api/thread?tid=${encodeURIComponent(h.tid)}`));
      if (!res.ok) {
        showToast("未找到该帖子");
        return;
      }
      const fetched: Thread = await res.json();
      if (fetched?.tid) {
        open(fetched, h.lastIdx, [fetched]);
      }
    } catch {
      showToast("加载帖子失败");
    }
  }

  async function handleCopy(text: string) {
    const ok = await copyText(text);
    showToast(ok ? "已复制到剪贴板" : "复制失败，请手动复制");
  }

  async function openByTid(rawTid: string) {
    const num = String(rawTid || "").replace(/^sp:/, "").trim();
    if (!/^[1-9]\d+$/.test(num)) return;
    const tid = `sp:${num}`;
    const existing =
      items.find((x) => x.tid === tid) ||
      navQueue.find((x) => x.tid === tid) ||
      (active?.tid === tid ? active : null);
    if (existing && (existing.posts || []).length > 0) {
      open(existing, 0);
      return;
    }
    showToast("正在打开帖子…");
    try {
      const res = await fetch(
        withForum(`/api/thread?tid=${encodeURIComponent(tid)}&force=1&manual=1`),
      );
      if (!res.ok) {
        showToast("打不开这个帖子");
        return;
      }
      const fetched: Thread = await res.json();
      if (!fetched?.tid) {
        showToast("打不开这个帖子");
        return;
      }
      setItems((prev) => (prev.some((x) => x.tid === fetched.tid) ? prev : [fetched, ...prev]));
      open(fetched, 0);
    } catch {
      showToast("打开帖子失败");
    }
  }

  async function buySale(sale: { buyUrl?: string; price?: number }) {
    const buyUrl = (sale.buyUrl || "").trim();
    const tid = activeRef.current?.tid;
    if (!buyUrl || !tid) return;
    setBuyingPath(buyUrl);
    try {
      const res = await fetch(withForum("/api/buy"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ tid, buyUrl }),
      });
      const data = await res.json().catch(() => ({}));
      if (!data?.ok) {
        showToast(data?.error || "购买失败");
        return;
      }
      if (data.thread?.tid) {
        setItems((prev) => prev.map((x) => (x.tid === data.thread.tid ? data.thread : x)));
        setActive(data.thread);
      }
      showToast(data.message || "购买完成");
    } catch {
      showToast("购买失败");
    } finally {
      setBuyingPath("");
    }
  }

  async function toggleFav(tid: string, idx = 0) {
    if (!tid) return;
    const next = !favMap[tid];
    try {
      const res = await fetch(withForum("/api/favorites"), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ tid, idx, on: next }),
      });
      if (!res.ok) return;
      await loadFavs();
      showToast(next ? "已加入收藏" : "已取消收藏");
      if (readFilterRef.current === "fav") {
        await load(qRef.current, "fav");
      }
    } catch {
      showToast("收藏失败");
    }
  }

  async function handleSync() {
    setSyncing(true);
    try {
      await fetch(withForum("/api/sync"));
      await Promise.all([
        load(qRef.current, readFilterRef.current),
        refreshStatus(),
      ]);
      showToast("已触发后台同步");
    } catch {
      showToast("同步请求失败");
    } finally {
      window.setTimeout(() => setSyncing(false), 600);
    }
  }

  const refetchThread = useCallback(
    async (tid: string, manual = false) => {
      if (!tid) return;
      if (refetchingRef.current.has(tid)) return;
      if (!manual && autoTriedRef.current.has(tid)) return;

      refetchingRef.current.add(tid);
      autoTriedRef.current.add(tid);
      setRefetchingTids((prev) => ({ ...prev, [tid]: true }));

      try {
        const res = await fetch(
          withForum(`/api/thread?tid=${encodeURIComponent(tid)}&force=1${manual ? "&manual=1" : ""}`),
        );
        if (!res.ok) {
          if (manual) showToast("重新抓取失败，请检查代理或稍后重试");
          return;
        }
        const updated: Thread = await res.json();
        if (updated?.tid) {
          setItems((prev) => prev.map((x) => (x.tid === tid ? updated : x)));
          setNavQueue((prev) => prev.map((x) => (x.tid === tid ? updated : x)));
          setActive((prev) => (prev && prev.tid === tid ? updated : prev));
          setImgBust((prev) => ({ ...prev, [tid]: Date.now() }));
          if (manual) showToast("已重新抓取原帖");
        }
      } catch {
        if (manual) showToast("重新抓取失败，请检查代理或稍后重试");
      } finally {
        refetchingRef.current.delete(tid);
        setRefetchingTids((prev) => {
          const next = { ...prev };
          delete next[tid];
          return next;
        });
      }
    },
    [showToast, withForum],
  );

  useEffect(() => {
    if (!active?.tid.startsWith("sp:")) return;
    if ((active.posts || []).length > 0) return;
    void refetchThread(active.tid, false);
  }, [active, refetchThread]);

  const activeList = navQueue.length > 0 ? navQueue : visible;
  const activeIndexInQueue = active
    ? activeList.findIndex((x) => x.tid === active.tid)
    : -1;
  const hasPrevThread = activeIndexInQueue > 0;
  const hasNextThread =
    activeIndexInQueue >= 0 && activeIndexInQueue < activeList.length - 1;
  const prevThread = hasPrevThread ? activeList[activeIndexInQueue - 1] : null;
  const nextThread = hasNextThread ? activeList[activeIndexInQueue + 1] : null;

  useEffect(() => {
    for (const adj of [nextThread, prevThread]) {
      if (adj && adj.tid.startsWith("sp:") && (adj.posts || []).length === 0) {
        void refetchThread(adj.tid, false);
      }
    }
  }, [nextThread, prevThread, refetchThread]);

  return (
    <div className="relative min-h-screen bg-background text-foreground selection:bg-sky-500/30 selection:text-sky-100">
      {/* Ambient Radial Aura */}
      <div className="pointer-events-none fixed inset-x-0 top-0 z-0 h-[420px] bg-[radial-gradient(ellipse_75%_55%_at_50%_-10%,rgba(56,189,248,0.12),rgba(129,140,248,0.05)_45%,transparent_75%)]" />

      {/* Sticky Header */}
      <header className="sticky top-0 z-20 border-b border-white/[0.07] bg-background/75 backdrop-blur-2xl light:border-slate-900/[0.08] light:bg-white/85">
        {/* Mobile Header (< md) */}
        <div className="mx-auto flex flex-col gap-2.5 px-3 pb-2.5 pt-[max(0.6rem,env(safe-area-inset-top))] md:hidden">
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <div className="flex shrink-0 rounded-full border border-white/10 bg-white/[0.04] p-0.5 light:border-slate-900/10 light:bg-slate-900/[0.04]">
                <button
                  type="button"
                  onClick={() => changeForum("sht")}
                  className={`h-8 rounded-full px-2.5 text-xs font-medium transition ${
                    forum === "sht"
                      ? "bg-sky-500/20 text-sky-300 light:bg-white light:text-sky-700 light:shadow-xs"
                      : "text-muted-fg hover:text-foreground"
                  }`}
                >
                  站点 A
                </button>
                <button
                  type="button"
                  onClick={() => changeForum("sp")}
                  className={`h-8 rounded-full px-2.5 text-xs font-medium transition ${
                    forum === "sp"
                      ? "bg-sky-500/20 text-sky-300 light:bg-white light:text-sky-700 light:shadow-xs"
                      : "text-muted-fg hover:text-foreground"
                  }`}
                >
                  站点 B
                </button>
              </div>
              <div
                className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted-fg"
                title={proxyInfo ? `代理: ${proxyInfo}` : "直连"}
              >
                <span className="size-1.5 shrink-0 rounded-full bg-emerald-500" />
                <span className="truncate tabular-nums">{count} 帖</span>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-1.5">
              <div className="relative" ref={moreRef}>
                <button
                  type="button"
                  onClick={() => setMoreOpen((v) => !v)}
                  className="flex size-9 items-center justify-center rounded-full border border-white/10 bg-white/[0.05] text-foreground/90 transition active:scale-95 light:border-slate-900/10 light:bg-white/90 light:shadow-xs"
                  aria-label="更多"
                  title="更多"
                >
                  <EllipsisVertical className="size-4" />
                </button>
                {moreOpen && (
                  <div className="absolute top-11 right-0 z-40 w-44 overflow-hidden rounded-2xl border border-border bg-card py-1 shadow-[0_16px_40px_rgba(0,0,0,0.35)] light:shadow-[0_16px_40px_rgba(15,23,42,0.14)]">
                    <div className="px-3 py-1.5 text-[10px] font-medium tracking-wide text-muted-fg">
                      视图模式
                    </div>
                    {VIEW_TABS.map(({ id, Icon, label }) => (
                      <button
                        key={id}
                        type="button"
                        onClick={() => changeView(id)}
                        className={`flex w-full items-center gap-2 px-3 py-2 text-left text-xs ${
                          view === id
                            ? "bg-sky-500/15 text-sky-300 light:text-sky-700"
                            : "text-foreground hover:bg-muted"
                        }`}
                      >
                        <Icon className="size-3.5" />
                        {label}
                        {view === id && <Check className="ml-auto size-3.5" />}
                      </button>
                    ))}
                    <div className="my-1 h-px bg-border" />
                    <button
                      type="button"
                      onClick={() => changeTheme(theme === "light" ? "dark" : "light")}
                      className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-foreground hover:bg-muted"
                    >
                      {theme === "light" ? <Moon className="size-3.5" /> : <Sun className="size-3.5" />}
                      {theme === "light" ? "深色模式" : "浅色模式"}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        changeBlur(!blur);
                        setMoreOpen(false);
                      }}
                      className="flex w-full items-center gap-2 px-3 py-2 text-left text-xs text-foreground hover:bg-muted"
                    >
                      {blur ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
                      {blur ? "关闭磨砂" : "开启磨砂"}
                    </button>
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={handleSync}
                disabled={syncing}
                className="flex h-9 items-center gap-1 rounded-full border border-white/10 bg-white/[0.05] px-2.5 text-xs font-medium text-foreground/90 transition active:scale-95 light:border-slate-900/10 light:bg-white/90 light:shadow-xs"
                aria-label="同步"
              >
                <RefreshCw
                  className={`size-3.5 ${syncing ? "animate-spin text-sky-500" : ""}`}
                />
                同步
              </button>

              <button
                type="button"
                onClick={() => setSettingsOpen(true)}
                className={`relative flex size-9 items-center justify-center rounded-full border transition active:scale-95 ${
                  whitelistActive
                    ? "border-sky-400/40 bg-sky-500/15 text-sky-300 light:border-sky-500/40 light:bg-sky-500/12 light:text-sky-700"
                    : "border-white/10 bg-white/[0.05] text-foreground/90 light:border-slate-900/10 light:bg-white/90 light:shadow-xs"
                }`}
                aria-label="设置"
                title="看板设置"
              >
                <Settings className="size-4" />
                {whitelistActive && (
                  <span className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-sky-500" />
                )}
              </button>
            </div>
          </div>

          <div className="relative flex items-center">
            <Search className="pointer-events-none absolute left-3.5 size-4 text-muted-fg" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  setRenderLimit(PAGE_BATCH);
                  load(q);
                }
              }}
              placeholder="搜索标题 / 分类…"
              className="h-9.5 w-full rounded-full border border-white/10 bg-surface/90 pr-9 pl-10 text-sm text-foreground placeholder:text-muted-fg/70 outline-none transition focus:border-sky-500/50 focus:ring-2 focus:ring-sky-500/15 light:border-slate-900/12 light:bg-white"
            />
            {q && (
              <button
                type="button"
                onClick={() => {
                  setQ("");
                  setRenderLimit(PAGE_BATCH);
                  load("");
                }}
                className="absolute right-2.5 flex size-6 items-center justify-center rounded-full bg-white/10 text-white/70 light:bg-slate-200 light:text-slate-600"
                aria-label="清空搜索"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Desktop Header (>= md) */}
        <div className="mx-auto hidden max-w-[1680px] items-center gap-3 px-5 py-2.5 md:flex lg:px-6">
          <div className="flex shrink-0 items-center gap-2.5">
            <div className="flex shrink-0 rounded-full border border-white/10 bg-white/[0.04] p-0.5 light:border-slate-900/10 light:bg-slate-900/[0.04]">
              <button
                type="button"
                onClick={() => changeForum("sht")}
                className={`h-8 rounded-full px-3 text-xs font-medium transition ${
                  forum === "sht"
                    ? "bg-sky-500/20 text-sky-300 light:bg-white light:text-sky-700 light:shadow-xs"
                    : "text-muted-fg hover:text-foreground"
                }`}
              >
                站点 A
              </button>
              <button
                type="button"
                onClick={() => changeForum("sp")}
                className={`h-8 rounded-full px-3 text-xs font-medium transition ${
                  forum === "sp"
                    ? "bg-sky-500/20 text-sky-300 light:bg-white light:text-sky-700 light:shadow-xs"
                    : "text-muted-fg hover:text-foreground"
                }`}
              >
                站点 B
              </button>
            </div>

            <div
              className="hidden items-center gap-1.5 text-[11px] text-muted-fg lg:flex"
              title={proxyInfo ? `代理: ${proxyInfo}` : "直连"}
            >
              <span className="size-1.5 shrink-0 rounded-full bg-emerald-500" />
              <span className="max-w-[160px] truncate tabular-nums">
                {status || "就绪"} · {count} 帖
              </span>
            </div>
          </div>

          <div className="relative min-w-[200px] flex-1">
            <Search className="pointer-events-none absolute top-2.5 left-3.5 size-4 text-muted-fg" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  setRenderLimit(PAGE_BATCH);
                  load(q);
                }
              }}
              placeholder="搜索标题 / 分类…"
              className="h-9 w-full rounded-full border border-white/10 bg-surface/90 pr-9 pl-10 text-sm text-foreground placeholder:text-muted-fg/70 outline-none transition focus:border-sky-500/50 focus:bg-surface focus:ring-2 focus:ring-sky-500/15 light:border-slate-900/12 light:bg-white"
            />
            {q && (
              <button
                type="button"
                onClick={() => {
                  setQ("");
                  setRenderLimit(PAGE_BATCH);
                  load("");
                }}
                className="absolute top-1.5 right-2 flex size-6 items-center justify-center rounded-full bg-white/10 text-white/70 transition hover:bg-white/20 hover:text-white light:bg-slate-200 light:text-slate-600 light:hover:bg-slate-300 light:hover:text-slate-900"
                aria-label="清空搜索"
              >
                <X className="size-3.5" />
              </button>
            )}
          </div>

          {/* View Mode Switcher */}
          <div className="flex shrink-0 items-center rounded-full border border-white/10 bg-surface/90 p-0.5 light:border-slate-900/10 light:bg-slate-900/[0.04]">
            {VIEW_TABS.map(({ id, Icon, label }) => {
              const activeTab = view === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => changeView(id)}
                  className={`flex h-8 items-center gap-1.5 rounded-full px-3 text-xs font-medium transition-all ${
                    activeTab
                      ? "bg-white/14 text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.12)] light:bg-white light:text-slate-900 light:shadow-xs"
                      : "text-muted-fg hover:text-foreground"
                  }`}
                >
                  <Icon
                    className={`size-3.5 ${activeTab ? "text-sky-300 light:text-sky-600" : ""}`}
                  />
                  {label}
                </button>
              );
            })}
          </div>

          {/* Right Action Toolbar */}
          <div className="flex shrink-0 items-center gap-0.5 rounded-full border border-white/10 bg-surface/90 p-0.5 light:border-slate-900/10 light:bg-white light:shadow-xs">
            <button
              type="button"
              onClick={() => changeBlur(!blur)}
              className={`flex size-8 items-center justify-center rounded-full transition ${
                blur
                  ? "bg-sky-500/18 text-sky-300 light:bg-sky-500/12 light:text-sky-700"
                  : "text-muted-fg hover:bg-white/[0.06] hover:text-foreground light:hover:bg-slate-100"
              }`}
              title={blur ? "磨砂已开启（点击关闭）" : "磨砂已关闭（点击开启）"}
              aria-label={blur ? "关闭磨砂" : "开启磨砂"}
            >
              {blur ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
            </button>

            <button
              type="button"
              onClick={handleSync}
              disabled={syncing}
              className="flex size-8 items-center justify-center rounded-full text-muted-fg transition hover:bg-white/[0.06] hover:text-foreground active:scale-95 disabled:opacity-60 light:hover:bg-slate-100"
              title="立即同步最新帖子"
              aria-label="立即同步最新帖子"
            >
              <RefreshCw
                className={`size-3.5 ${syncing ? "animate-spin text-sky-500" : ""}`}
              />
            </button>

            <button
              type="button"
              onClick={() => changeTheme(theme === "light" ? "dark" : "light")}
              className="flex size-8 items-center justify-center rounded-full text-muted-fg transition hover:bg-white/[0.06] hover:text-foreground light:hover:bg-slate-100"
              title={theme === "light" ? "切换到深色模式" : "切换到浅色模式"}
              aria-label={theme === "light" ? "切换到深色模式" : "切换到浅色模式"}
            >
              {theme === "light" ? <Moon className="size-3.5" /> : <Sun className="size-3.5" />}
            </button>

            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className={`relative flex size-8 items-center justify-center rounded-full transition active:scale-95 ${
                whitelistActive
                  ? "bg-sky-500/18 text-sky-300 light:bg-sky-500/12 light:text-sky-700"
                  : "text-muted-fg hover:bg-white/[0.06] hover:text-foreground light:hover:bg-slate-100"
              }`}
              title={
                whitelistActive
                  ? `看板设置（白名单已启用 ${whitelistKeywords.length} 词）`
                  : "看板设置与白名单"
              }
              aria-label="看板设置"
            >
              <Settings className="size-3.5" />
              {whitelistActive && (
                <span className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-sky-500" />
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Recently Viewed Strip (collapsed by default) */}
      {hist.length > 0 && (
        <section className="relative z-10 mx-auto max-w-[1680px] px-3 pt-3 sm:px-5 lg:px-6">
          <button
            type="button"
            onClick={() =>
              setHistOpen((v) => {
                const n = !v;
                savePrefs({ histOpen: n ? "1" : "0" });
                return n;
              })
            }
            aria-expanded={histOpen}
            className="flex w-full items-center justify-between rounded-xl border border-white/[0.06] bg-white/[0.02] px-3 py-2 text-xs text-muted-fg transition hover:border-white/15 hover:bg-white/[0.04] light:border-slate-900/[0.08] light:bg-white/85 light:hover:border-slate-900/15 light:hover:bg-white"
          >
            <span className="flex items-center gap-1.5 font-medium text-foreground/85">
              <History className="size-3.5 text-sky-400 light:text-sky-600" />
              最近看过
              <span className="rounded-full bg-white/[0.07] px-1.5 py-0.5 text-[10px] tabular-nums text-muted-fg light:bg-slate-900/[0.06]">
                {hist.length}
              </span>
            </span>
            <span className="flex items-center gap-1 text-[11px] text-muted-fg/80">
              {histOpen ? "收起" : "展开"}
              <ChevronDown
                className={`size-3.5 transition-transform duration-200 ${
                  histOpen ? "rotate-180" : ""
                }`}
              />
            </span>
          </button>

          {histOpen && (
            <div className="no-scrollbar mt-2.5 flex snap-x gap-2.5 overflow-x-auto pb-1">
              {hist.map((h) => (
                <button
                  key={h.tid}
                  type="button"
                  onClick={() => openHistory(h)}
                  className="group relative w-36 shrink-0 snap-start overflow-hidden rounded-2xl border border-white/[0.08] bg-card text-left transition-all duration-200 hover:-translate-y-0.5 hover:border-white/25 hover:shadow-[0_12px_28px_-10px_rgba(0,0,0,0.8)] active:scale-[0.98] sm:w-44 light:border-slate-900/10 light:shadow-xs light:hover:border-slate-900/20 light:hover:shadow-[0_10px_24px_-10px_rgba(15,23,42,0.18)]"
                >
                  <div className="relative aspect-[16/10] w-full overflow-hidden bg-muted">
                    {h.cover ? (
                      <FrostImg
                        src={imgSrc(h.cover, imgBust[h.tid], {
                          w: blur ? 96 : 180,
                          fit: "cover",
                        })}
                        className="h-full w-full"
                        frost={blur}
                        zoomOnHover={!blur}
                      />
                    ) : (
                      <div className="h-full w-full bg-muted" />
                    )}
                    <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/75 via-transparent to-transparent" />
                    <span className="pointer-events-none absolute right-1.5 bottom-1.5 rounded-full border border-white/15 bg-black/55 px-1.5 py-0.5 text-[10px] font-medium tabular-nums text-white/85 backdrop-blur-sm">
                      第 {h.lastIdx + 1} 张
                    </span>
                  </div>
                  <div className="truncate px-2.5 py-1.5 text-[11px] font-medium text-foreground/90 group-hover:text-foreground">
                    {h.title}
                  </div>
                </button>
              ))}
            </div>
          )}
        </section>
      )}

      {favs.length > 0 && (
        <section className="relative z-10 mx-auto max-w-[1680px] px-3 pt-3 sm:px-5 lg:px-6">
          <button
            type="button"
            onClick={() =>
              setFavOpen((v) => {
                const n = !v;
                savePrefs({ favOpen: n ? "1" : "0" });
                return n;
              })
            }
            aria-expanded={favOpen}
            className="flex w-full items-center justify-between rounded-xl border border-white/[0.06] bg-white/[0.02] px-3 py-2 text-xs text-muted-fg transition hover:border-white/15 hover:bg-white/[0.04] light:border-slate-900/[0.08] light:bg-white/85 light:hover:border-slate-900/15 light:hover:bg-white"
          >
            <span className="flex items-center gap-1.5 font-medium text-foreground/85">
              <Star className="size-3.5 fill-amber-400 text-amber-400 light:fill-amber-500 light:text-amber-500" />
              收藏列表
              <span className="rounded-full bg-white/[0.07] px-1.5 py-0.5 text-[10px] tabular-nums text-muted-fg light:bg-slate-900/[0.06]">
                {favs.length}
              </span>
            </span>
            <span className="flex items-center gap-1 text-[11px] text-muted-fg/80">
              {favOpen ? "收起" : "展开"}
              <ChevronDown
                className={`size-3.5 transition-transform duration-200 ${
                  favOpen ? "rotate-180" : ""
                }`}
              />
            </span>
          </button>
          {favOpen && (
            <div className="no-scrollbar mt-2.5 flex snap-x gap-2.5 overflow-x-auto pb-1">
              {favs.map((h) => (
                <div key={h.tid} className="relative w-36 shrink-0 snap-start sm:w-44">
                  <button
                    type="button"
                    onClick={() => openHistory(h)}
                    className="group w-full overflow-hidden rounded-2xl border border-white/[0.08] bg-card text-left transition-all duration-200 hover:-translate-y-0.5 hover:border-amber-400/40 light:border-slate-900/10"
                  >
                    <div className="relative aspect-[16/10] w-full overflow-hidden bg-muted">
                      {h.cover ? (
                        <FrostImg
                          src={imgSrc(h.cover, imgBust[h.tid], {
                            w: blur ? 96 : 180,
                            fit: "cover",
                          })}
                          className="h-full w-full"
                          frost={blur}
                          zoomOnHover={!blur}
                        />
                      ) : (
                        <div className="h-full w-full bg-muted" />
                      )}
                      <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/75 via-transparent to-transparent" />
                    </div>
                    <div className="truncate px-2.5 py-1.5 text-[11px] font-medium text-foreground/90">
                      {h.title || "收藏帖"}
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => toggleFav(h.tid, h.lastIdx)}
                    className="absolute top-1.5 right-1.5 flex size-7 items-center justify-center rounded-full border border-white/20 bg-black/55 text-amber-300"
                    aria-label="取消收藏"
                  >
                    <Star className="size-3.5 fill-amber-400 text-amber-400" />
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      )}

      {/* Read Status, Whitelist & Category Filter Pills */}
      <div className="relative z-10 mx-auto max-w-[1680px] px-3 pt-3 sm:px-5 lg:px-6">
        <div className="no-scrollbar flex items-center gap-2 overflow-x-auto pb-1">
          {/* Read Filter Segmented Control */}
          <div className="flex shrink-0 items-center rounded-full border border-white/[0.08] bg-white/[0.03] p-0.5 light:border-slate-900/10 light:bg-slate-900/[0.04]">
            {(
              [
                { id: "all", label: "全部" },
                { id: "unread", label: "未看" },
                { id: "read", label: "已看" },
                { id: "fav", label: "收藏" },
              ] as const
            ).map((opt) => {
              const selected = readFilter === opt.id;
              return (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => {
                    setReadFilter(opt.id);
                    setRenderLimit(PAGE_BATCH);
                    savePrefs({ readFilter: opt.id });
                  }}
                  className={`rounded-full px-2.5 py-1 text-xs font-medium transition ${
                    selected
                      ? "bg-sky-500/25 text-sky-200 shadow-[inset_0_0_0_1px_rgba(56,189,248,0.4)] light:bg-white light:text-sky-700 light:shadow-xs"
                      : "text-muted-fg hover:text-foreground"
                  }`}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>

          {/* Active Whitelist Indicator Pill */}
          {whitelistActive && (
            <button
              type="button"
              onClick={() => setSettingsOpen(true)}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-emerald-400/35 bg-emerald-500/12 px-3 py-1.5 text-xs font-medium text-emerald-200 transition hover:bg-emerald-500/20 light:border-emerald-600/30 light:bg-emerald-500/10 light:text-emerald-700 light:hover:bg-emerald-500/18"
              title="点击编辑白名单"
            >
              <Filter className="size-3" />
              白名单 · {whitelistKeywords.length} 词
            </button>
          )}

          {forum === "sp" && (
            <div className="flex shrink-0 items-center rounded-full border border-white/[0.08] bg-white/[0.03] p-0.5 light:border-slate-900/10 light:bg-slate-900/[0.04]">
              {(
                [
                  { id: "", label: "全部帖" },
                  { id: "answer", label: "有答案" },
                  { id: "pan", label: "有网盘" },
                  { id: "best", label: "最佳答案" },
                ] as const
              ).map((opt) => {
                const selected = tagFilter === opt.id;
                return (
                  <button
                    key={opt.id || "all-tag"}
                    type="button"
                    onClick={() => {
                      setTagFilter(opt.id);
                      setRenderLimit(PAGE_BATCH);
                    }}
                    className={`rounded-full px-2.5 py-1 text-xs font-medium transition ${
                      selected
                        ? "bg-amber-500/20 text-amber-200 light:bg-white light:text-amber-700"
                        : "text-muted-fg hover:text-foreground"
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
          )}

          {categories.length > 1 && (
            <>
              <span className="h-4 w-px shrink-0 bg-white/10 light:bg-slate-900/12" />
              <button
                type="button"
                onClick={() => {
                  setActiveType("");
                  setRenderLimit(PAGE_BATCH);
                  savePrefs({ activeType: "" });
                }}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                  activeType === ""
                    ? "border-sky-400/50 bg-sky-500/18 text-sky-200 shadow-[0_0_20px_-6px_rgba(56,189,248,0.5)] light:border-sky-500/45 light:bg-sky-500/12 light:text-sky-700 light:shadow-none"
                    : "border-white/[0.08] bg-white/[0.03] text-muted-fg hover:border-white/20 hover:text-foreground light:border-slate-900/10 light:bg-white light:hover:border-slate-900/20"
                }`}
              >
                全部分类
                <span className="text-[10px] tabular-nums opacity-70">
                  {items.length}
                </span>
              </button>

              {categories.map(([typ, n]) => {
                const selected = activeType === typ;
                return (
                  <button
                    key={typ}
                    type="button"
                    onClick={() => {
                      const next = selected ? "" : typ;
                      setActiveType(next);
                      setRenderLimit(PAGE_BATCH);
                      savePrefs({ activeType: next });
                    }}
                    className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                      selected
                        ? "border-sky-400/50 bg-sky-500/18 text-sky-200 shadow-[0_0_20px_-6px_rgba(56,189,248,0.5)] light:border-sky-500/45 light:bg-sky-500/12 light:text-sky-700 light:shadow-none"
                        : "border-white/[0.08] bg-white/[0.03] text-muted-fg hover:border-white/20 hover:text-foreground light:border-slate-900/10 light:bg-white light:hover:border-slate-900/20"
                    }`}
                  >
                    <span
                      className={`size-1.5 rounded-full ${categoryDotClass(typ)}`}
                    />
                    {typ}
                    <span className="text-[10px] tabular-nums opacity-70">
                      {n}
                    </span>
                  </button>
                );
              })}
            </>
          )}
        </div>
      </div>

      {/* Main Content */}
      <main className="relative z-10 mx-auto max-w-[1680px] px-3 pt-3.5 pb-24 sm:px-5 md:pb-12 lg:px-6">
        {loadingInitial ||
        (visible.length === 0 &&
          !q &&
          !activeType &&
          readFilter === "all" &&
          !whitelistActive &&
          count === 0) ? (
          <div className="flex h-[50vh] flex-col items-center justify-center gap-3 text-muted-fg">
            <LoaderCircle className="size-8 animate-spin text-sky-400" />
            <span className="text-sm">正在离线拉取帖子…</span>
          </div>
        ) : visible.length === 0 ? (
          <div className="flex h-[42vh] flex-col items-center justify-center gap-3 rounded-3xl border border-white/[0.06] bg-surface/50 px-6 text-center light:border-slate-900/10 light:bg-white/80">
            <Search className="size-8 text-muted-fg/60" />
            <div className="text-sm font-medium text-foreground/90">
              没有找到匹配的帖子
            </div>
            <div className="text-xs text-muted-fg">
              {whitelistActive
                ? "当前已开启白名单过滤，可调整白名单关键词或清除其他筛选"
                : "可以尝试更换关键词、切换已看/未看或清除分类筛选"}
            </div>
            <div className="mt-1 flex flex-wrap items-center justify-center gap-2">
              <button
                type="button"
                onClick={() => {
                  setQ("");
                  setActiveType("");
                  setReadFilter("all");
                  setRenderLimit(PAGE_BATCH);
                  savePrefs({ activeType: "", readFilter: "all" });
                  load("", "all");
                }}
                className="rounded-full border border-sky-400/40 bg-sky-500/15 px-4 py-1.5 text-xs font-medium text-sky-200 transition hover:bg-sky-500/25 light:border-sky-500/40 light:bg-sky-500/12 light:text-sky-700 light:hover:bg-sky-500/20"
              >
                重置筛选
              </button>
              {whitelistActive && (
                <button
                  type="button"
                  onClick={() => setSettingsOpen(true)}
                  className="rounded-full border border-white/15 bg-white/[0.06] px-4 py-1.5 text-xs font-medium text-white/85 transition hover:bg-white/12 light:border-slate-900/12 light:bg-slate-900/[0.05] light:text-slate-700 light:hover:bg-slate-900/10"
                >
                  管理白名单
                </button>
              )}
            </div>
          </div>
        ) : view === "list" ? (
          <div className="flex flex-col gap-1">
            {rendered.map((t) => {
              const all = imgs(t);
              const links = t.links || [];
              const isViewed = Boolean(viewedMap[t.tid]);
              return (
                <article
                  key={t.tid}
                  className={`cv-auto rounded-[4px] border px-2.5 py-1.5 transition-colors ${
                    isViewed
                      ? "border-white/[0.05] bg-card/35 opacity-75 hover:border-white/[0.12] hover:bg-card/70 hover:opacity-100 light:border-slate-900/[0.06] light:bg-slate-100/70 light:hover:border-slate-900/15 light:hover:bg-white"
                      : "border-white/[0.08] bg-card/80 hover:border-white/[0.16] hover:bg-card light:border-slate-900/10 light:bg-white light:hover:border-slate-900/18"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => open(t, 0, visible)}
                      className="group/row flex min-w-0 flex-1 items-center gap-1.5 text-left"
                    >
                      <span
                        className={`w-11 shrink-0 text-center text-[12px] font-semibold tracking-wide ${categoryTextClass(t.type)}`}
                        title={t.type || "未分类"}
                      >
                        {shortTypeLabel(t.type)}
                      </span>
                      {t.hasBest && (
                        <span className="shrink-0 rounded-[3px] bg-amber-500/20 px-1 text-[10px] font-semibold text-amber-300 light:bg-amber-500/15 light:text-amber-700">
                          答案
                        </span>
                      )}
                      {t.hasPan && (
                        <span className="shrink-0 rounded-[3px] bg-emerald-500/20 px-1 text-[10px] font-semibold text-emerald-300 light:bg-emerald-500/15 light:text-emerald-700">
                          网盘
                        </span>
                      )}
                      {t.saleLocked && (
                        <span className="shrink-0 rounded-[3px] bg-rose-500/20 px-1 text-[10px] font-semibold text-rose-300 light:bg-rose-500/15 light:text-rose-700">
                          {t.salePrice || 0}SP
                        </span>
                      )}
                      <h2
                        className={`line-clamp-1 text-[13px] font-medium leading-5 transition-colors group-hover/row:text-foreground sm:text-[14px] ${
                          isViewed ? "text-muted-fg" : "text-foreground/95"
                        }`}
                      >
                        {t.title}
                      </h2>
                    </button>

                    <div className="flex shrink-0 items-center gap-1.5">
                      {t.postTime && (
                        <span
                          className="hidden text-[11px] tabular-nums text-muted-fg/75 md:inline"
                          title={`发帖时间: ${t.postTime}`}
                        >
                          {t.postTime}
                        </span>
                      )}
                      <button
                        type="button"
                        onClick={() => toggleFav(t.tid)}
                        className={`inline-flex size-7 items-center justify-center rounded-[4px] border transition ${
                          favMap[t.tid]
                            ? "border-amber-400/40 bg-amber-500/15 text-amber-300"
                            : "border-white/[0.08] bg-white/[0.04] text-muted-fg hover:border-amber-400/40 hover:text-amber-300 light:border-slate-900/10 light:bg-slate-100"
                        }`}
                        title={favMap[t.tid] ? "取消收藏" : "加入收藏"}
                        aria-label={favMap[t.tid] ? "取消收藏" : "加入收藏"}
                      >
                        <Star className={`size-3.5 ${favMap[t.tid] ? "fill-amber-400 text-amber-400" : ""}`} />
                      </button>
                      {all.length > 0 && (
                        <span className="inline-flex items-center gap-1 rounded-full border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 text-[11px] tabular-nums text-muted-fg light:border-slate-900/10 light:bg-slate-100">
                          <Images className="size-3" />
                          {all.length}
                        </span>
                      )}
                      {links.length > 0 && (
                        <button
                          type="button"
                          onClick={() => handleCopy(formatResourceCopy(links) || links[0].url)}
                          className="inline-flex items-center gap-1 rounded-full border border-emerald-400/25 bg-emerald-500/12 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300 transition hover:border-emerald-400/50 hover:bg-emerald-500/20 light:border-emerald-600/25 light:bg-emerald-500/10 light:text-emerald-700 light:hover:border-emerald-600/45 light:hover:bg-emerald-500/18"
                          title="复制首条资源链接"
                        >
                          <Copy className="size-3" />
                          <span className="hidden sm:inline">复制资源</span>
                          <span className="sm:hidden">{links.length}</span>
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={Boolean(refetchingTids[t.tid])}
                        onClick={() => refetchThread(t.tid, true)}
                        className="inline-flex items-center gap-1 rounded-full border border-white/[0.08] bg-white/[0.04] px-2 py-0.5 text-[11px] font-medium text-muted-fg transition hover:border-sky-400/40 hover:bg-sky-500/15 hover:text-sky-200 disabled:opacity-60 light:border-slate-900/10 light:bg-slate-100 light:hover:border-sky-500/40 light:hover:bg-sky-500/10 light:hover:text-sky-700"
                        title="走原帖链接重新抓取"
                      >
                        <RefreshCw
                          className={`size-3 ${refetchingTids[t.tid] ? "animate-spin text-sky-500" : ""}`}
                        />
                        <span className="hidden sm:inline">
                          {refetchingTids[t.tid] ? "重抓中" : "重抓"}
                        </span>
                      </button>
                    </div>
                  </div>

                  {all.length > 0 && (
                  <div className="no-scrollbar mt-1.5 flex snap-x gap-1 overflow-x-auto pb-0.5">
                    {all.slice(0, 14).map((u, i) => (
                      <button
                        key={`${u}-${i}-${imgBust[t.tid] ?? 0}`}
                        type="button"
                        className="group/thumb relative size-12 shrink-0 snap-start overflow-hidden rounded-[4px] border border-white/10 bg-muted transition hover:border-sky-400/70 active:scale-95 sm:size-14 light:border-slate-900/10"
                        onClick={() => open(t, i, visible)}
                        onPointerEnter={(e) => {
                          if (e.pointerType !== "mouse") return;
                          hoverRef.current?.show(
                            {
                              url: u,
                              title: t.title,
                              index: i,
                              total: all.length,
                              version: imgBust[t.tid],
                            },
                            e.clientX,
                            e.clientY,
                          );
                        }}
                        onPointerMove={(e) => {
                          if (e.pointerType !== "mouse") return;
                          hoverRef.current?.move(e.clientX, e.clientY);
                        }}
                        onPointerLeave={(e) => {
                          if (e.pointerType !== "mouse") return;
                          hoverRef.current?.hide();
                        }}
                      >
                        <FrostImg
                          src={imgSrc(u, imgBust[t.tid], {
                            w: blur ? 96 : 180,
                            fit: "cover",
                          })}
                          alt=""
                          className="h-full w-full"
                          imgClassName={`transition duration-300 ${
                            !blur ? "group-hover/thumb:scale-105" : ""
                          } ${
                            isViewed
                              ? "opacity-65 saturate-[0.65] group-hover/thumb:opacity-100 group-hover/thumb:saturate-100"
                              : ""
                          }`}
                          frost={blur}
                          onFail={() => refetchThread(t.tid, false)}
                        />
                        {isAnimUrl(u) && (
                          <span className="pointer-events-none absolute right-1 bottom-1 rounded bg-black/75 px-1 text-[9px] font-medium text-white/90">
                            GIF
                          </span>
                        )}
                      </button>
                    ))}
                    {all.length > 14 && (
                      <button
                        type="button"
                        onClick={() => open(t, 14, visible)}
                        className="flex size-12 shrink-0 snap-start flex-col items-center justify-center rounded-[4px] border border-dashed border-white/15 bg-white/[0.03] text-xs font-medium text-muted-fg transition hover:border-sky-400/40 hover:bg-sky-500/10 hover:text-sky-200 sm:size-14 light:border-slate-900/15 light:bg-slate-50 light:hover:border-sky-500/40 light:hover:bg-sky-500/10 light:hover:text-sky-700"
                      >
                        <span className="text-sm font-semibold tabular-nums">
                          +{all.length - 14}
                        </span>
                        <span className="text-[10px]">查看更多</span>
                      </button>
                    )}
                  </div>
                  )}
                </article>
              );
            })}
          </div>
        ) : view === "poster" ? (
          <div className="poster-grid">
            {rendered.map((t) => (
              <PosterCard
                key={t.tid}
                thread={t}
                blur={blur}
                viewed={Boolean(viewedMap[t.tid])}
                starred={Boolean(favMap[t.tid])}
                imgVersion={imgBust[t.tid]}
                refetching={Boolean(refetchingTids[t.tid])}
                onImageFail={() => refetchThread(t.tid, false)}
                onRefetch={() => refetchThread(t.tid, true)}
                onOpen={(thread) => open(thread, 0, visible)}
                onCopy={handleCopy}
                onToggleFav={() => toggleFav(t.tid)}
              />
            ))}
          </div>
        ) : (
          <div className="masonry">
            {rendered.map((t) => {
              const all = imgs(t);
              const links = t.links || [];
              const cover = coverOf(t);
              const isViewed = Boolean(viewedMap[t.tid]);
              return (
                <button
                  key={t.tid}
                  type="button"
                  onClick={() => open(t, 0, visible)}
                  className={`group masonry-item block w-full overflow-hidden rounded-2xl border text-left shadow-[0_12px_28px_-12px_rgba(0,0,0,0.65)] transition-all duration-300 ease-out hover:-translate-y-1 hover:border-white/25 hover:shadow-[0_20px_44px_-12px_rgba(0,0,0,0.8)] active:scale-[0.985] light:shadow-[0_6px_20px_-10px_rgba(15,23,42,0.12)] light:hover:border-slate-900/20 light:hover:shadow-[0_14px_30px_-10px_rgba(15,23,42,0.18)] ${
                    isViewed
                      ? "border-white/[0.04] bg-card/55 opacity-75 hover:opacity-100 light:border-slate-900/[0.06] light:bg-slate-100/80"
                      : "border-white/[0.08] bg-card light:border-slate-900/10"
                  }`}
                >
                  <div className="relative overflow-hidden bg-muted">
                    {cover ? (
                      <FrostImg
                        src={imgSrc(cover, imgBust[t.tid], {
                          w: blur ? 96 : 480,
                        })}
                        alt={t.title}
                        className={`min-h-36 w-full transition duration-300 ${
                          isViewed
                            ? "opacity-70 saturate-[0.6] group-hover:opacity-95 group-hover:saturate-100"
                            : ""
                        }`}
                        frost={blur}
                        zoomOnHover={!blur}
                        retrying={Boolean(refetchingTids[t.tid])}
                        onFail={() => refetchThread(t.tid, false)}
                      />
                    ) : (
                      <div className="flex h-36 items-center justify-center text-xs text-muted-fg/60">
                        无图
                      </div>
                    )}

                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleFav(t.tid);
                      }}
                      className={`absolute top-2 left-2 z-10 flex size-7 items-center justify-center rounded-full border backdrop-blur-md ${
                        favMap[t.tid]
                          ? "border-amber-400/40 bg-black/55 text-amber-300"
                          : "border-white/15 bg-black/45 text-white/80"
                      }`}
                      aria-label="收藏"
                    >
                      <Star className={`size-3.5 ${favMap[t.tid] ? "fill-amber-400 text-amber-400" : ""}`} />
                    </button>
                    {(all.length > 0 || links.length > 0 || isViewed) && (
                      <div className="pointer-events-none absolute top-2 right-2 flex items-center gap-1">
                        {isViewed && (
                          <span className="inline-flex items-center gap-0.5 rounded-full border border-white/15 bg-black/65 px-1.5 py-0.5 text-[10px] font-medium text-zinc-300 backdrop-blur-md">
                            <Check className="size-2.5 text-emerald-400/80" />
                            已看
                          </span>
                        )}
                        {all.length > 0 && (
                          <span className="inline-flex items-center gap-1 rounded-full border border-white/15 bg-black/55 px-2 py-0.5 text-[10px] font-medium tabular-nums text-white/85 backdrop-blur-md">
                            <Images className="size-2.5" />
                            {all.length}
                          </span>
                        )}
                        {links.length > 0 && (
                          <span className="inline-flex items-center rounded-full border border-emerald-400/30 bg-emerald-500/20 p-1 text-emerald-200 backdrop-blur-md">
                            <Link2 className="size-2.5" />
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  <div className="px-3 py-2.5">
                    <div className="flex items-center justify-between gap-2 text-[11px] text-muted-fg">
                      <span className="inline-flex min-w-0 items-center gap-1.5 text-foreground/75">
                        <span
                          className={`size-1.5 shrink-0 rounded-full ${categoryDotClass(t.type)}`}
                        />
                        <span className="truncate">{t.type || "未分类"}</span>
                      </span>
                      {t.author && (
                        <span className="max-w-[45%] shrink-0 truncate text-[10px] text-muted-fg/80">
                          {t.author}
                        </span>
                      )}
                    </div>
                    <div
                      className={`mt-1 line-clamp-2 text-[13px] font-medium leading-snug group-hover:text-foreground ${
                        isViewed ? "text-muted-fg" : "text-foreground/95"
                      }`}
                    >
                      {t.title}
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        )}
        {(renderLimit < visible.length || hasMore) && (
          <div ref={loadMoreRef} className="h-6 w-full" />
        )}
        {visible.length > 0 && (
          <div className="mt-4 flex flex-col items-center justify-center gap-2 text-xs text-muted-fg">
            {loadingMore ? (
              <span className="inline-flex items-center gap-1.5">
                <LoaderCircle className="size-3.5 animate-spin text-sky-500" />
                正在加载更多帖子…
              </span>
            ) : hasMore || renderLimit < visible.length ? (
              <button
                type="button"
                onClick={() => {
                  if (renderLimit < visible.length) {
                    setRenderLimit((n) => Math.min(n + PAGE_BATCH, visible.length));
                  } else {
                    void loadMore();
                  }
                }}
                className="rounded-full border border-white/10 bg-white/[0.04] px-4 py-1.5 text-xs font-medium text-foreground/85 transition hover:border-sky-400/40 hover:bg-sky-500/12 hover:text-sky-300 light:border-slate-900/12 light:bg-white light:hover:border-sky-500/40 light:hover:text-sky-700"
              >
                加载更多（已加载 {items.length} / {count}）
              </button>
            ) : (
              <span className="text-[11px] text-muted-fg/70">
                已加载全部 {count} 帖
              </span>
            )}
          </div>
        )}
      </main>

      {/* Floating Scroll-to-Top Button */}
      {showScrollTop && (
        <button
          type="button"
          onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
          className="fixed right-3.5 bottom-6 z-30 flex size-10 items-center justify-center rounded-full border border-white/15 bg-[#131622]/85 text-white/85 shadow-xl backdrop-blur-xl transition-all hover:border-sky-400/40 hover:bg-sky-500/20 hover:text-white active:scale-90 animate-[fadeUp_160ms_ease-out] md:right-6 md:bottom-6 light:border-slate-900/12 light:bg-white/95 light:text-slate-700 light:shadow-lg light:hover:border-sky-500/40 light:hover:bg-sky-50 light:hover:text-sky-700"
          aria-label="回到顶部"
          title="回到顶部"
        >
          <ArrowUp className="size-4" />
        </button>
      )}

      {/* Toast Notification */}
      {toast && (
        <div className="pointer-events-none fixed top-16 left-1/2 z-50 -translate-x-1/2 rounded-full border border-white/15 bg-[#131622]/95 px-4 py-1.5 text-xs font-medium text-white shadow-[0_12px_32px_rgba(0,0,0,0.65)] backdrop-blur-xl animate-[popIn_150ms_ease-out] light:border-slate-900/12 light:bg-white/95 light:text-slate-900 light:shadow-[0_12px_32px_rgba(15,23,42,0.16)]">
          {toast}
        </div>
      )}

      {/* Desktop Hover Image Preview */}
      <HoverPreview ref={hoverRef} blur={blur} />

      {/* Lightbox */}
      {active && (
        <Lightbox
          thread={active}
          prevThread={prevThread}
          nextThread={nextThread}
          idx={idx}
          imgVersion={imgBust[active.tid]}
          prevImgVersion={prevThread ? imgBust[prevThread.tid] : undefined}
          nextImgVersion={nextThread ? imgBust[nextThread.tid] : undefined}
          refetching={Boolean(refetchingTids[active.tid])}
          onImageFail={() => refetchThread(active.tid, false)}
          onRefetch={() => refetchThread(active.tid, true)}
          onIdxChange={setIdx}
          onClose={() => {
            setActive(null);
            setNavQueue([]);
            if (readFilterRef.current === "unread") {
              void load(qRef.current, "unread");
            }
          }}
          hasPrevThread={hasPrevThread}
          hasNextThread={hasNextThread}
          onPrevThread={() => {
            if (hasPrevThread) open(activeList[activeIndexInQueue - 1], 0);
          }}
          onNextThread={() => {
            if (hasNextThread) open(activeList[activeIndexInQueue + 1], 0);
          }}
          onCopy={handleCopy}
          starred={Boolean(favMap[active.tid])}
          onToggleFav={() => toggleFav(active.tid, idx)}
          blur={blur}
          onToggleBlur={() => changeBlur(!blur)}
          titleVisible={titleVisible}
          onToggleTitleVisible={() => {
            setTitleVisible((v) => {
              const n = !v;
              savePrefs({ titleVisible: n ? "1" : "0" });
              return n;
            });
          }}
          linksOpenPref={linksOpenPref}
          onToggleLinksOpen={(next) => {
            setLinksOpenPref(next);
            savePrefs({ linksOpen: next ? "1" : "0" });
          }}
          floorsOpen={floorsOpen}
          onToggleFloorsOpen={() => {
            setFloorsOpen((v) => {
              const n = !v;
              savePrefs({ floorsOpen: n ? "1" : "0" });
              return n;
            });
          }}
          galleryModePref={galleryModePref}
          onChangeGalleryMode={(next) => {
            setGalleryModePref(next);
            savePrefs({ galleryMode: next });
          }}
          buyingPath={buyingPath}
          onBuySale={buySale}
          onOpenTid={openByTid}
        />
      )}

      {/* Settings Modal */}
      {settingsOpen && (
        <SettingsModal
          whitelist={whitelist}
          whitelistEnabled={whitelistEnabled}
          viewedCount={Object.keys(viewedMap).length}
          theme={theme}
          forum={forum}
          onThemeChange={changeTheme}
          onClose={() => setSettingsOpen(false)}
          onSave={saveSettings}
          onClearHistory={clearAllHistory}
        />
      )}
    </div>
  );
}
