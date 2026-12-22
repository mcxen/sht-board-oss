import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Copy,
  Eye,
  EyeOff,
  ImageOff,
  Link2,
  LoaderCircle,
  RefreshCw,
  Rows3,
  Square,
  Star,
  X,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  categoryDotClass,
  formatResourceCopy,
  imgSrc,
  imgs,
  isAnimUrl,
  type Post,
  type SaleBox,
  type Thread,
} from "../types";

type LightboxProps = {
  thread: Thread;
  prevThread?: Thread | null;
  nextThread?: Thread | null;
  idx: number;
  imgVersion?: number;
  prevImgVersion?: number;
  nextImgVersion?: number;
  refetching?: boolean;
  onImageFail?: () => void;
  onRefetch?: () => void;
  onIdxChange: (nextIdx: number) => void;
  onClose: () => void;
  onPrevThread?: () => void;
  onNextThread?: () => void;
  hasPrevThread: boolean;
  hasNextThread: boolean;
  onCopy: (text: string) => void;
  starred?: boolean;
  onToggleFav?: () => void;
  blur?: boolean;
  onToggleBlur?: () => void;
  titleVisible?: boolean;
  onToggleTitleVisible?: () => void;
  linksOpenPref?: boolean | null;
  onToggleLinksOpen?: (next: boolean) => void;
  floorsOpen?: boolean;
  onToggleFloorsOpen?: () => void;
  galleryModePref?: "single" | "list" | null;
  onChangeGalleryMode?: (next: "single" | "list") => void;
  buyingPath?: string;
  onBuySale?: (sale: SaleBox) => void;
  onOpenTid?: (tid: string) => void;
};

const prewarmedUrls = new Set<string>();

function preloadImage(src: string): Promise<void> {
  if (!src || prewarmedUrls.has(src)) return Promise.resolve();
  return new Promise((resolve) => {
    const img = new Image();
    const done = () => {
      prewarmedUrls.add(src);
      resolve();
    };
    img.onload = done;
    img.onerror = () => resolve();
    img.src = src;
  });
}

function formatShortTime(ms: number): string {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function Lightbox({
  thread,
  prevThread = null,
  nextThread = null,
  idx,
  imgVersion = 0,
  prevImgVersion = 0,
  nextImgVersion = 0,
  refetching = false,
  onImageFail,
  onRefetch,
  onIdxChange,
  onClose,
  onPrevThread,
  onNextThread,
  hasPrevThread,
  hasNextThread,
  onCopy,
  starred = false,
  onToggleFav,
  blur = false,
  onToggleBlur,
  titleVisible: titleVisibleProp,
  onToggleTitleVisible,
  linksOpenPref = null,
  onToggleLinksOpen,
  floorsOpen: floorsOpenProp,
  onToggleFloorsOpen,
  galleryModePref = null,
  onChangeGalleryMode,
  buyingPath = "",
  onBuySale,
  onOpenTid,
}: LightboxProps) {
  const images = imgs(thread);
  const links = thread.links || [];
  const posts = thread.posts || [];
  const isSP = thread.tid.startsWith("sp:");
  const hasFloors = isSP && posts.length > 0;
  const safeIdx = images.length > 0 ? Math.min(idx, images.length - 1) : 0;
  const curImgUrl = images[safeIdx] || "";
  const curKey = `${curImgUrl}|${imgVersion}`;

  const [localLinksOpen, setLocalLinksOpen] = useState(() => {
    if (typeof window === "undefined") return false;
    return window.innerWidth >= 768 && links.length > 0;
  });
  const [localFloorsOpen, setLocalFloorsOpen] = useState(true);
  const [localGalleryMode, setLocalGalleryMode] = useState<"single" | "list">(() =>
    isSP && posts.length > 0 ? "list" : "single",
  );
  const [listOrig, setListOrig] = useState(false);
  const [localTitleVisible, setLocalTitleVisible] = useState(true);

  const linksOpen = linksOpenPref ?? localLinksOpen;
  const floorsOpen = floorsOpenProp ?? localFloorsOpen;
  const galleryMode = galleryModePref ?? localGalleryMode;
  const titleVisible = titleVisibleProp ?? localTitleVisible;

  const setLinksOpenNext = (next: boolean) => {
    setLocalLinksOpen(next);
    onToggleLinksOpen?.(next);
  };
  const toggleFloorsOpen = () => {
    if (onToggleFloorsOpen) onToggleFloorsOpen();
    else setLocalFloorsOpen((v) => !v);
  };
  const setGalleryModeNext = (next: "single" | "list") => {
    setLocalGalleryMode(next);
    onChangeGalleryMode?.(next);
  };
  const toggleTitleVisible = () => {
    if (onToggleTitleVisible) onToggleTitleVisible();
    else setLocalTitleVisible((v) => !v);
  };

  const publishTime = thread.postTime || posts[0]?.time || "";
  const fetchedTime = thread.fetchedAt ? formatShortTime(thread.fetchedAt) : "";
  const timeParts: string[] = [];
  if (publishTime) timeParts.push(`发帖 ${publishTime}`);
  if (fetchedTime) timeParts.push(`拉取 ${fetchedTime}`);
  const timeLabel = timeParts.join(" · ");
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const [origKey, setOrigKey] = useState<string | null>(null);
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null);

  const isImgFailed = Boolean(curImgUrl) && failedKey === curKey;
  const showOrig = Boolean(curImgUrl) && origKey === curKey;
  const isGif = isAnimUrl(curImgUrl);
  const placeholderSrc = curImgUrl
    ? imgSrc(curImgUrl, imgVersion, { w: 480 })
    : "";
  const mainSrc = curImgUrl
    ? isGif || showOrig
      ? imgSrc(curImgUrl, imgVersion, { orig: true })
      : imgSrc(curImgUrl, imgVersion, { w: 1280 })
    : "";
  const loaded = Boolean(mainSrc) && loadedSrc === mainSrc;

  const mainImgRef = useRef<HTMLImageElement | null>(null);
  const listScrollRef = useRef<HTMLDivElement | null>(null);
  const thumbRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    if (listScrollRef.current) {
      listScrollRef.current.scrollTop = 0;
    }
  }, [thread.tid]);

  useEffect(() => {
    const el = mainImgRef.current;
    if (el && el.complete && el.naturalWidth > 0 && mainSrc) {
      setLoadedSrc(mainSrc);
    }
  }, [mainSrc]);

  useEffect(() => {
    if (images.length > 0 && !loaded) return;

    const queue: string[] = [];
    const seen = new Set<string>();
    const enqueue = (src: string) => {
      if (!src || seen.has(src) || prewarmedUrls.has(src)) return;
      seen.add(src);
      queue.push(src);
    };

    // 1. Current thread remaining images, ordered by proximity (+1, -1, +2, +3...)
    const order: number[] = [];
    for (let d = 1; d < images.length; d++) {
      if (safeIdx + d < images.length) order.push(safeIdx + d);
      if (safeIdx - d >= 0) order.push(safeIdx - d);
    }
    for (const i of order) {
      const u = images[i];
      if (!u) continue;
      if (isAnimUrl(u)) {
        if (Math.abs(i - safeIdx) <= 1) {
          enqueue(imgSrc(u, imgVersion, { orig: true }));
        }
      } else {
        enqueue(imgSrc(u, imgVersion, { w: 1280 }));
      }
    }

    // 2. Next thread (up to first 4 images + first cover placeholder)
    if (nextThread) {
      const nextImgs = imgs(nextThread);
      if (nextImgs[0] && !isAnimUrl(nextImgs[0])) {
        enqueue(imgSrc(nextImgs[0], nextImgVersion, { w: 480 }));
      }
      for (const u of nextImgs.slice(0, 4)) {
        enqueue(
          isAnimUrl(u)
            ? imgSrc(u, nextImgVersion, { orig: true })
            : imgSrc(u, nextImgVersion, { w: 1280 }),
        );
      }
    }

    // 3. Previous thread (up to first 3 images)
    if (prevThread) {
      const prevImgs = imgs(prevThread);
      if (prevImgs[0] && !isAnimUrl(prevImgs[0])) {
        enqueue(imgSrc(prevImgs[0], prevImgVersion, { w: 480 }));
      }
      for (const u of prevImgs.slice(0, 3)) {
        enqueue(
          isAnimUrl(u)
            ? imgSrc(u, prevImgVersion, { orig: true })
            : imgSrc(u, prevImgVersion, { w: 1280 }),
        );
      }
    }

    if (queue.length === 0) return;

    let cancelled = false;
    let cursor = 0;
    const workers = Math.min(2, queue.length);

    async function worker() {
      while (!cancelled && cursor < queue.length) {
        const src = queue[cursor++];
        await preloadImage(src);
      }
    }

    for (let w = 0; w < workers; w++) {
      void worker();
    }

    return () => {
      cancelled = true;
    };
  }, [
    loaded,
    images,
    safeIdx,
    imgVersion,
    nextThread,
    prevThread,
    nextImgVersion,
    prevImgVersion,
  ]);

  useEffect(() => {
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = prevOverflow;
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    };
  }, []);

  useEffect(() => {
    const el = thumbRefs.current[safeIdx];
    if (el) {
      el.scrollIntoView({
        behavior: "smooth",
        inline: "center",
        block: "nearest",
      });
    }
  }, [safeIdx, thread.tid]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLTextAreaElement
      ) {
        return;
      }
      if (e.key === "Escape") {
        onClose();
        return;
      }
      const n = images.length;
      if (n > 1 && e.key === "ArrowRight") {
        onIdxChange((safeIdx + 1) % n);
      } else if (n > 1 && e.key === "ArrowLeft") {
        onIdxChange((safeIdx - 1 + n) % n);
      } else if (e.key === "ArrowUp" && hasPrevThread && onPrevThread) {
        e.preventDefault();
        onPrevThread();
      } else if (e.key === "ArrowDown" && hasNextThread && onNextThread) {
        e.preventDefault();
        onNextThread();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [
    images.length,
    safeIdx,
    hasPrevThread,
    hasNextThread,
    onClose,
    onIdxChange,
    onPrevThread,
    onNextThread,
  ]);

  function markCopied(key: string, value: string) {
    onCopy(value);
    setCopiedKey(key);
    if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => setCopiedKey(null), 1600);
  }

  function handleTouchStart(e: React.TouchEvent) {
    if (e.touches.length !== 1) return;
    touchStartRef.current = {
      x: e.touches[0].clientX,
      y: e.touches[0].clientY,
    };
  }

  function handleTouchEnd(e: React.TouchEvent) {
    if (!touchStartRef.current || images.length <= 1) return;
    const dx = e.changedTouches[0].clientX - touchStartRef.current.x;
    const dy = e.changedTouches[0].clientY - touchStartRef.current.y;
    touchStartRef.current = null;
    if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.2) {
      if (dx < 0) {
        onIdxChange((safeIdx + 1) % images.length);
      } else {
        onIdxChange((safeIdx - 1 + images.length) % images.length);
      }
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex flex-col bg-[#06070b]/95 text-white backdrop-blur-xl animate-[popIn_160ms_ease-out] light:bg-[#f4f6fa]/98 light:text-slate-900"
      role="dialog"
      aria-modal="true"
      aria-label={thread.title}
    >
      {/* Top Bar */}
      <div className="flex items-center justify-between gap-1.5 border-b border-white/[0.08] bg-black/50 px-2.5 pb-1.5 pt-[max(0.35rem,env(safe-area-inset-top))] sm:gap-3 sm:px-5 sm:py-2.5 light:border-slate-900/10 light:bg-white/90">
        <span className="hidden shrink-0 items-center gap-1.5 rounded-full border border-white/15 bg-white/[0.06] px-2.5 py-1 text-[11px] font-medium text-white/85 sm:inline-flex light:border-slate-900/10 light:bg-slate-100 light:text-slate-700">
          <span
            className={`size-1.5 rounded-full ${categoryDotClass(thread.type)}`}
          />
          {thread.type || "未分类"}
        </span>

        <div className="hidden min-w-0 flex-1 sm:block">
          <h2 className="line-clamp-1 text-sm font-medium text-white/95 light:text-slate-900">
            {thread.title}
          </h2>
        </div>

        <span className="shrink-0 rounded-full border border-white/15 bg-white/[0.07] px-2 py-1 text-[11px] font-medium tabular-nums text-sky-300 sm:px-2.5 light:border-sky-500/25 light:bg-sky-500/10 light:text-sky-700">
          {images.length
            ? galleryMode === "list"
              ? `共 ${images.length} 图`
              : `${safeIdx + 1} / ${images.length}`
            : "暂无图"}
        </span>

        <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
          {images.length > 0 && (
            <button
              type="button"
              onClick={() =>
                setGalleryModeNext(galleryMode === "list" ? "single" : "list")
              }
              className={`flex size-8 shrink-0 items-center justify-center rounded-full border transition sm:size-9 ${
                galleryMode === "list"
                  ? "border-sky-400/50 bg-sky-500/20 text-sky-200 light:border-sky-500/45 light:bg-sky-500/12 light:text-sky-700"
                  : "border-white/15 bg-white/[0.06] text-white/85 hover:border-white/30 hover:bg-white/15 hover:text-white light:border-slate-900/12 light:bg-white light:text-slate-700 light:hover:border-slate-900/25 light:hover:bg-slate-100 light:hover:text-slate-900"
              }`}
              title={galleryMode === "list" ? "切换单张大图" : "切换大图列表"}
              aria-label={galleryMode === "list" ? "切换单张大图" : "切换大图列表"}
            >
              {galleryMode === "list" ? (
                <Square className="size-3.5" />
              ) : (
                <Rows3 className="size-3.5" />
              )}
            </button>
          )}

          {curImgUrl &&
            (isGif && galleryMode === "single" ? (
              <span className="shrink-0 rounded-full border border-white/15 bg-white/[0.06] px-2 py-1 text-[11px] font-medium text-white/75 sm:px-2.5 light:border-slate-900/10 light:bg-slate-100 light:text-slate-700">
                GIF
              </span>
            ) : (
              <button
                type="button"
                onClick={() => {
                  if (galleryMode === "list") {
                    setListOrig((v) => !v);
                  } else {
                    setOrigKey((prev) => (prev === curKey ? null : curKey));
                  }
                }}
                className={`flex h-8 shrink-0 items-center rounded-full border px-2.5 text-[11px] font-medium transition sm:h-9 ${
                  (galleryMode === "list" ? listOrig : showOrig)
                    ? "border-sky-400/50 bg-sky-500/20 text-sky-200 light:border-sky-500/45 light:bg-sky-500/12 light:text-sky-700"
                    : "border-white/15 bg-white/[0.06] text-white/85 hover:border-white/30 hover:bg-white/15 hover:text-white light:border-slate-900/12 light:bg-white light:text-slate-700 light:hover:border-slate-900/25 light:hover:bg-slate-100 light:hover:text-slate-900"
                }`}
                title="切换原图 / 省流压缩"
              >
                原图
              </button>
            ))}

          {onToggleBlur && (
            <button
              type="button"
              onClick={onToggleBlur}
              className={`flex size-8 shrink-0 items-center justify-center rounded-full border transition sm:size-9 ${
                blur
                  ? "border-sky-400/50 bg-sky-500/20 text-sky-200 light:border-sky-500/45 light:bg-sky-500/12 light:text-sky-700"
                  : "border-white/15 bg-white/[0.06] text-white/85 hover:border-white/30 hover:bg-white/15 hover:text-white light:border-slate-900/12 light:bg-white light:text-slate-700 light:hover:border-slate-900/25 light:hover:bg-slate-100 light:hover:text-slate-900"
              }`}
              title={blur ? "关闭磨砂" : "开启磨砂"}
              aria-label={blur ? "关闭磨砂" : "开启磨砂"}
            >
              {blur ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
            </button>
          )}

          {onToggleFav && (
            <button
              type="button"
              onClick={onToggleFav}
              className={`flex size-8 shrink-0 items-center justify-center rounded-full border transition sm:size-9 ${
                starred
                  ? "border-amber-400/50 bg-amber-500/20 text-amber-200 light:text-amber-700"
                  : "border-white/15 bg-white/[0.06] text-white/85 hover:border-amber-400/40 hover:text-amber-200 light:border-slate-900/12 light:bg-white light:text-slate-700"
              }`}
              title={starred ? "取消收藏" : "加入收藏"}
              aria-label={starred ? "取消收藏" : "加入收藏"}
            >
              <Star className={`size-3.5 ${starred ? "fill-amber-400 text-amber-400" : ""}`} />
            </button>
          )}

          {onRefetch && (
            <button
              type="button"
              disabled={refetching}
              onClick={onRefetch}
              className="flex size-8 shrink-0 items-center justify-center rounded-full border border-white/15 bg-white/[0.06] text-white/85 transition hover:border-sky-400/50 hover:bg-sky-500/20 hover:text-sky-200 disabled:opacity-60 sm:size-9 light:border-slate-900/12 light:bg-white light:text-slate-700 light:hover:border-sky-500/40 light:hover:bg-sky-50 light:hover:text-sky-700"
              title={refetching ? "重新抓取中…" : "走原帖链接重新抓取图片与资源"}
              aria-label="重新抓取"
            >
              <RefreshCw
                className={`size-3.5 ${refetching ? "animate-spin text-sky-400 light:text-sky-600" : ""}`}
              />
            </button>
          )}

          <button
            type="button"
            disabled={!hasPrevThread}
            onClick={onPrevThread}
            className="flex size-8 items-center justify-center rounded-full border border-white/15 bg-white/[0.06] text-white/80 transition hover:border-white/30 hover:bg-white/15 hover:text-white disabled:cursor-not-allowed disabled:opacity-30 sm:size-9 light:border-slate-900/12 light:bg-white light:text-slate-700 light:hover:border-slate-900/25 light:hover:bg-slate-100 light:hover:text-slate-900"
            title="上一帖 (↑)"
            aria-label="上一帖"
          >
            <ChevronUp className="size-4" />
          </button>
          <button
            type="button"
            disabled={!hasNextThread}
            onClick={onNextThread}
            className="flex size-8 items-center justify-center rounded-full border border-white/15 bg-white/[0.06] text-white/80 transition hover:border-white/30 hover:bg-white/15 hover:text-white disabled:cursor-not-allowed disabled:opacity-30 sm:size-9 light:border-slate-900/12 light:bg-white light:text-slate-700 light:hover:border-slate-900/25 light:hover:bg-slate-100 light:hover:text-slate-900"
            title="下一帖 (↓)"
            aria-label="下一帖"
          >
            <ChevronDown className="size-4" />
          </button>
          <button
            type="button"
            onClick={onClose}
            className="ml-0.5 flex size-8 items-center justify-center rounded-full border border-white/15 bg-white/[0.08] text-white/90 transition hover:border-white/35 hover:bg-white/20 hover:text-white sm:size-9 light:border-slate-900/12 light:bg-slate-100 light:text-slate-700 light:hover:border-slate-900/25 light:hover:bg-slate-200 light:hover:text-slate-900"
            title="关闭 (Esc)"
            aria-label="关闭"
          >
            <X className="size-4" />
          </button>
        </div>
      </div>

      {/* Main Content Area: Split on Desktop when Floor Posts + Images exist */}
      <div
        className={`flex min-h-0 flex-1 flex-col overflow-hidden ${
          hasFloors && images.length > 0 ? "lg:flex-row" : ""
        }`}
      >
        {/* Left / Primary Image Area */}
        {!(hasFloors && !curImgUrl) && (
          <div
            className={`flex min-h-0 flex-col overflow-hidden ${
              hasFloors
                ? "flex-1 lg:w-[58%] lg:flex-none xl:w-[62%]"
                : "flex-1"
            }`}
          >
            {galleryMode === "list" && images.length > 0 ? (
              <div
                ref={listScrollRef}
                className="relative min-h-0 flex-1 overflow-y-auto px-2.5 py-3 sm:px-5 sm:py-4 light:bg-slate-200/50"
              >
                <div className="mx-auto flex max-w-4xl flex-col gap-3">
                  {images.map((u, i) => {
                    const src =
                      isAnimUrl(u) || listOrig
                        ? imgSrc(u, imgVersion, { orig: true })
                        : imgSrc(u, imgVersion, { w: 1280 });
                    return (
                      <div
                        key={`${u}-${i}-${imgVersion}`}
                        className="group/item relative overflow-hidden rounded-2xl border border-white/10 bg-black/30 light:border-slate-900/10 light:bg-white/70"
                      >
                        <img
                          src={src}
                          alt=""
                          loading={i < 3 ? "eager" : "lazy"}
                          decoding="async"
                          onClick={() => {
                            onIdxChange(i);
                            setGalleryModeNext("single");
                          }}
                          onError={() => onImageFail?.()}
                          className={`w-full cursor-zoom-in object-contain transition-[filter,transform] duration-300 ${
                            blur ? "scale-[1.03] blur-[28px] saturate-[0.65] brightness-[0.82]" : ""
                          }`}
                          title="点击切换到单张全屏模式"
                        />
                        <span className="pointer-events-none absolute top-2.5 left-2.5 rounded-full border border-white/15 bg-black/60 px-2 py-0.5 text-[11px] font-medium tabular-nums text-white/90 backdrop-blur-sm">
                          {i + 1} / {images.length}
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : (
              <>
                <div
                  className="group/stage relative flex min-h-0 flex-1 items-center justify-center overflow-hidden select-none light:bg-slate-200/50"
                  onTouchStart={handleTouchStart}
                  onTouchEnd={handleTouchEnd}
                >
                  {curImgUrl && !isImgFailed && !refetching ? (
                    <div className="relative h-full w-full">
                      {!loaded && (
                        <img
                          src={placeholderSrc}
                          alt=""
                          decoding="async"
                          className={`pointer-events-none absolute inset-0 h-full w-full object-contain p-1 sm:p-4 ${
                            blur ? "scale-[1.03] blur-[28px] saturate-[0.65] brightness-[0.82]" : ""
                          }`}
                        />
                      )}
                      <img
                        ref={mainImgRef}
                        key={mainSrc}
                        src={mainSrc}
                        alt=""
                        decoding="async"
                        onLoad={() => setLoadedSrc(mainSrc)}
                        onError={() => {
                          setFailedKey(curKey);
                          onImageFail?.();
                        }}
                        onClick={() => {
                          if (images.length > 1) {
                            onIdxChange((safeIdx + 1) % images.length);
                          }
                        }}
                        className={`relative h-full w-full cursor-pointer object-contain p-1 transition-[opacity,filter,transform] duration-200 sm:p-4 ${
                          loaded ? "opacity-100" : "opacity-0"
                        } ${blur ? "scale-[1.03] blur-[28px] saturate-[0.65] brightness-[0.82]" : ""}`}
                      />
                      {!loaded && (
                        <div className="pointer-events-none absolute top-3 right-3 flex items-center gap-1.5 rounded-full border border-white/15 bg-black/65 px-3 py-1 text-xs text-white/85 backdrop-blur sm:right-5">
                          <LoaderCircle className="size-3.5 animate-spin text-sky-300" />
                          {isGif
                            ? "动图加载中…"
                            : showOrig
                              ? "原图加载中…"
                              : "高清加载中…"}
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="flex flex-col items-center justify-center gap-3 px-4 text-center text-white/60 light:text-slate-500">
                      {refetching ? (
                        <>
                          <LoaderCircle className="size-8 animate-spin text-sky-400 light:text-sky-600" />
                          <span className="text-sm text-white/80 light:text-slate-700">
                            正在通过原帖链接重新抓取…
                          </span>
                        </>
                      ) : (
                        <>
                          <ImageOff className="size-8 text-white/40 light:text-slate-400" />
                          <span className="text-sm">
                            {curImgUrl
                              ? "图片加载失败"
                              : posts.length
                                ? "本帖没有图片，正文在楼层中"
                                : "这帖还没有缓存到图片"}
                          </span>
                          {onRefetch && (
                            <button
                              type="button"
                              onClick={onRefetch}
                              className="inline-flex items-center gap-1.5 rounded-full border border-sky-400/40 bg-sky-500/20 px-4 py-1.5 text-xs font-medium text-sky-100 transition hover:bg-sky-500/30 light:border-sky-500/40 light:bg-sky-500/12 light:text-sky-700 light:hover:bg-sky-500/20"
                            >
                              <RefreshCw className="size-3.5" />
                              重新抓取原帖
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  )}

                  {images.length > 1 && (
                    <>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onIdxChange((safeIdx - 1 + images.length) % images.length);
                        }}
                        className="absolute top-1/2 left-2.5 flex size-10 -translate-y-1/2 items-center justify-center rounded-full border border-white/15 bg-black/55 text-white/80 backdrop-blur-md transition-all hover:scale-105 hover:border-white/35 hover:bg-black/80 hover:text-white sm:left-4 sm:size-11 sm:opacity-60 sm:group-hover/stage:opacity-100"
                        title="上一张 (←)"
                        aria-label="上一张"
                      >
                        <ChevronLeft className="size-5" />
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onIdxChange((safeIdx + 1) % images.length);
                        }}
                        className="absolute top-1/2 right-2.5 flex size-10 -translate-y-1/2 items-center justify-center rounded-full border border-white/15 bg-black/55 text-white/80 backdrop-blur-md transition-all hover:scale-105 hover:border-white/35 hover:bg-black/80 hover:text-white sm:right-4 sm:size-11 sm:opacity-60 sm:group-hover/stage:opacity-100"
                        title="下一张 (→)"
                        aria-label="下一张"
                      >
                        <ChevronRight className="size-5" />
                      </button>
                    </>
                  )}

                  {/* Bottom Floating Transparent Title Bar (Click to hide/show) */}
                  {titleVisible ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleTitleVisible();
                      }}
                      className="absolute inset-x-2.5 bottom-2.5 z-10 mx-auto flex max-w-3xl items-start justify-between gap-2.5 rounded-2xl border border-white/12 bg-black/40 px-3.5 py-2 text-left text-white backdrop-blur-md transition hover:bg-black/55 sm:inset-x-5 light:border-slate-900/10 light:bg-white/75 light:text-slate-900 light:hover:bg-white/90"
                      title="点击隐藏标题"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="mb-0.5 flex items-center gap-1.5 text-[10px] text-white/70 light:text-slate-600">
                          <span
                            className={`size-1.5 rounded-full ${categoryDotClass(thread.type)}`}
                          />
                          <span>{thread.type || "未分类"}</span>
                          {thread.author && <span className="truncate">· {thread.author}</span>}
                        </div>
                        <div className="line-clamp-2 text-xs font-medium leading-snug sm:text-[13px]">
                          {thread.title}
                        </div>
                        {timeLabel && (
                          <div className="mt-0.5 text-[10px] tabular-nums text-white/60 light:text-slate-500">
                            {timeLabel}
                          </div>
                        )}
                      </div>
                      <EyeOff className="mt-0.5 size-3.5 shrink-0 text-white/55 light:text-slate-500" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleTitleVisible();
                      }}
                      className="absolute bottom-2.5 left-2.5 z-10 inline-flex items-center gap-1 rounded-full border border-white/12 bg-black/35 px-2.5 py-1 text-[10px] font-medium text-white/70 backdrop-blur-md transition hover:bg-black/55 hover:text-white sm:left-5 light:border-slate-900/10 light:bg-white/75 light:text-slate-600 light:hover:bg-white light:hover:text-slate-900"
                      title="显示标题"
                    >
                      <Eye className="size-3" />
                      标题
                    </button>
                  )}
                </div>

                {/* Filmstrip */}
                {images.length > 1 && (
                  <div className="border-t border-white/[0.06] bg-black/55 px-3 py-2 backdrop-blur-md light:border-slate-900/10 light:bg-white/90">
                    <div className="no-scrollbar mx-auto flex max-w-5xl items-center gap-2 overflow-x-auto px-1 py-0.5">
                      {images.map((u, i) => {
                        const active = i === safeIdx;
                        return (
                          <button
                            key={u + i}
                            type="button"
                            ref={(el) => {
                              thumbRefs.current[i] = el;
                            }}
                            onClick={() => onIdxChange(i)}
                            className={`size-11 shrink-0 overflow-hidden rounded-xl border transition-all sm:size-13 ${
                              active
                                ? "scale-105 border-sky-400 ring-2 ring-sky-400/50 light:border-sky-500 light:ring-sky-500/40"
                                : "border-white/15 opacity-60 hover:border-white/40 hover:opacity-100 light:border-slate-900/15 light:hover:border-slate-900/35"
                            }`}
                          >
                            <img
                              src={imgSrc(u, imgVersion, { w: blur ? 96 : 180, fit: "cover" })}
                              alt=""
                              loading="lazy"
                              decoding="async"
                              className={`h-full w-full object-cover transition ${
                                blur ? "scale-110 blur-[10px] saturate-[0.65] brightness-[0.82]" : ""
                              }`}
                            />
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {/* Right / Bottom SiteB Floors */}
        {hasFloors && (
          <div
            className={`flex flex-col border-t border-white/10 bg-[#0b0d14]/95 text-xs light:border-slate-900/10 light:bg-white ${
              images.length > 0
                ? "lg:min-h-0 lg:w-[42%] lg:border-t-0 lg:border-l xl:w-[38%]"
                : "min-h-0 flex-1"
            }`}
          >
            <div
              className={`flex min-h-0 flex-1 flex-col px-3 pt-2 sm:px-4 ${
                images.length === 0 ? "mx-auto w-full max-w-4xl" : ""
              }`}
            >
              <div className="flex shrink-0 items-center justify-between gap-2 pb-1.5">
                <button
                  type="button"
                  onClick={toggleFloorsOpen}
                  className="flex items-center gap-2 py-1 text-left text-white/75 transition hover:text-white light:text-slate-700 light:hover:text-slate-900"
                >
                  <span className="font-semibold">
                    楼层正文 · {posts.length} 层
                  </span>
                  <span className="lg:hidden">
                    {floorsOpen ? (
                      <ChevronDown className="size-3.5 text-white/50 light:text-slate-400" />
                    ) : (
                      <ChevronUp className="size-3.5 text-white/50 light:text-slate-400" />
                    )}
                  </span>
                </button>
                {onRefetch && (
                  <button
                    type="button"
                    disabled={refetching}
                    onClick={onRefetch}
                    className="inline-flex items-center gap-1 rounded-full border border-white/15 bg-white/[0.06] px-2.5 py-1 text-[11px] font-medium text-white/80 transition hover:border-sky-400/40 hover:bg-sky-500/20 hover:text-sky-200 disabled:opacity-60 light:border-slate-900/12 light:bg-slate-100 light:text-slate-700 light:hover:border-sky-500/40 light:hover:bg-sky-50 light:hover:text-sky-700"
                  >
                    <RefreshCw
                      className={`size-3 ${refetching ? "animate-spin text-sky-400 light:text-sky-600" : ""}`}
                    />
                    拉取最新评论
                  </button>
                )}
              </div>
              {floorsOpen && (
                <div
                  className={`space-y-1.5 overflow-y-auto pr-0.5 pb-2.5 ${
                    images.length > 0
                      ? "max-h-[34vh] lg:min-h-0 lg:max-h-none lg:flex-1"
                      : "min-h-0 flex-1"
                  }`}
                >
                  {posts.map((p, i) => (
                    <FloorCard
                      key={`${p.pid}-${i}`}
                      post={p}
                      imgVersion={imgVersion}
                      blur={blur}
                      copiedKey={copiedKey}
                      markCopied={markCopied}
                      buyingPath={buyingPath}
                      onBuySale={onBuySale}
                      onOpenTid={onOpenTid}
                    />
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Collapsible Resource Drawer */}
      <div className="border-t border-white/10 bg-[#0b0d14]/95 px-3 pb-[max(0.65rem,env(safe-area-inset-bottom))] pt-2 text-xs sm:px-5 light:border-slate-900/10 light:bg-white">
        <div className="mx-auto max-w-5xl">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => links.length > 0 && setLinksOpenNext(!linksOpen)}
              className="flex items-center gap-2 py-1 text-left text-white/75 transition hover:text-white light:text-slate-700 light:hover:text-slate-900"
            >
              <Link2 className="size-3.5 text-sky-400 light:text-sky-600" />
              <span className="font-medium">
                {links.length > 0
                  ? `资源链接 (${links.length})`
                  : "本帖暂未解析到网盘 / 磁力"}
              </span>
              {links.length > 0 &&
                (linksOpen ? (
                  <ChevronDown className="size-3.5 text-white/50 light:text-slate-400" />
                ) : (
                  <ChevronUp className="size-3.5 text-white/50 light:text-slate-400" />
                ))}
            </button>

            {links.length > 1 && (
              <button
                type="button"
                onClick={() =>
                  markCopied(
                    "all",
                    formatResourceCopy(links),
                  )
                }
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                  copiedKey === "all"
                    ? "border-emerald-400/50 bg-emerald-500/20 text-emerald-200 light:border-emerald-600/40 light:bg-emerald-500/12 light:text-emerald-700"
                    : "border-white/15 bg-white/[0.06] text-white/80 hover:border-sky-400/40 hover:bg-sky-500/20 hover:text-sky-200 light:border-slate-900/12 light:bg-slate-100 light:text-slate-700 light:hover:border-sky-500/40 light:hover:bg-sky-50 light:hover:text-sky-700"
                }`}
              >
                {copiedKey === "all" ? (
                  <>
                    <Check className="size-3" />
                    已复制全部
                  </>
                ) : (
                  <>
                    <Copy className="size-3" />
                    复制全部
                  </>
                )}
              </button>
            )}
          </div>

          {linksOpen && links.length > 0 && (
            <div className="mt-2 max-h-[20vh] space-y-1.5 overflow-y-auto pr-0.5">
              {links.map((l, i) => {
                const rowKey = `${l.url}-${i}`;
                const isCopied = copiedKey === rowKey;
                return (
                  <div
                    key={rowKey}
                    className="flex items-center gap-2 rounded-xl border border-white/[0.08] bg-white/[0.04] p-2 transition hover:border-white/15 light:border-slate-900/10 light:bg-slate-50 light:hover:border-slate-900/20"
                  >
                    <span className="shrink-0 rounded-md bg-sky-500/15 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-sky-300 light:bg-sky-500/12 light:text-sky-700">
                      {l.type}
                    </span>
                    <div className="min-w-0 flex-1">
                      <code className="block break-all text-[11px] text-sky-100/90 sm:text-xs light:text-slate-800">
                        {l.url}
                      </code>
                      {(l.code || l.password) && (
                        <div className="mt-0.5 text-[10px] text-amber-200/90 light:text-amber-700">
                          {l.code ? `提取码 ${l.code}` : ""}
                          {l.code && l.password ? " · " : ""}
                          {l.password ? `解压密码 ${l.password}` : ""}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() => markCopied(rowKey, formatResourceCopy([l]))}
                      className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                        isCopied
                          ? "border-emerald-400/50 bg-emerald-500/20 text-emerald-200 light:border-emerald-600/40 light:bg-emerald-500/12 light:text-emerald-700"
                          : "border-white/15 bg-white/[0.07] text-white/80 hover:border-sky-400/40 hover:bg-sky-500/20 hover:text-sky-200 light:border-slate-900/12 light:bg-white light:text-slate-700 light:hover:border-sky-500/40 light:hover:bg-sky-50 light:hover:text-sky-700"
                      }`}
                    >
                      {isCopied ? (
                        <>
                          <Check className="size-3" />
                          已复制
                        </>
                      ) : (
                        <>
                          <Copy className="size-3" />
                          复制
                        </>
                      )}
                    </button>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}


function FloorCard({
  post,
  imgVersion,
  blur = false,
  copiedKey,
  markCopied,
  buyingPath,
  onBuySale,
  onOpenTid,
}: {
  post: Post;
  imgVersion?: number;
  blur?: boolean;
  copiedKey: string | null;
  markCopied: (key: string, value: string) => void;
  buyingPath?: string;
  onBuySale?: (sale: SaleBox) => void;
  onOpenTid?: (tid: string) => void;
}) {
  const sale = post.sale;
  const postLinks = post.links || [];
  const postImgs = (post.images || []).filter(Boolean);
  const [armed, setArmed] = useState(false);
  return (
    <article className="rounded-xl border border-white/[0.08] bg-white/[0.04] p-2.5 light:border-slate-900/10 light:bg-slate-50">
      <div className="mb-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-white/55 light:text-slate-500">
        <span className="rounded-md bg-sky-500/15 px-1.5 py-0.5 font-semibold text-sky-300 light:bg-sky-500/12 light:text-sky-700">
          {post.floor || (post.pid === "tpc" ? "楼主" : post.pid)}
        </span>
        <span className="text-white/80 light:text-slate-800">{post.author || "匿名"}</span>
        {post.time && <span>{post.time}</span>}
        {post.best && (
          <span className="rounded-md bg-amber-500/20 px-1.5 py-0.5 font-semibold text-amber-200 light:bg-amber-500/15 light:text-amber-700">
            最佳答案
          </span>
        )}
        {post.latest && (
          <span className="rounded-md bg-amber-500/15 px-1.5 py-0.5 text-amber-200 light:bg-amber-500/12 light:text-amber-700">
            最新页
          </span>
        )}
        {sale && (
          <span
            className={`rounded-md px-1.5 py-0.5 ${
              sale.locked
                ? sale.price === 0
                  ? "bg-emerald-500/15 text-emerald-200 light:bg-emerald-500/12 light:text-emerald-700"
                  : "bg-rose-500/15 text-rose-200 light:bg-rose-500/12 light:text-rose-700"
                : "bg-white/10 text-white/70 light:bg-slate-200 light:text-slate-700"
            }`}
          >
            {sale.locked
              ? sale.price === 0
                ? "免费可买"
                : `售价 ${sale.price} SP`
              : sale.summary || "已购买"}
          </span>
        )}
      </div>
      {sale?.locked && sale.buyUrl && (
        <div className="mb-2 flex flex-wrap items-center gap-2">
          <span className="text-[11px] text-rose-200/90 light:text-rose-700">
            {sale.summary || `此帖售价 ${sale.price} SP币`}
          </span>
          {onBuySale && (
            <button
              type="button"
              disabled={buyingPath === sale.buyUrl}
              onClick={() => {
                if (!armed) {
                  setArmed(true);
                  window.setTimeout(() => setArmed(false), 2500);
                  return;
                }
                setArmed(false);
                onBuySale(sale);
              }}
              className={`inline-flex items-center rounded-full border px-3 py-1 text-[11px] font-semibold transition disabled:opacity-60 ${
                armed
                  ? "border-amber-400/60 bg-amber-500/25 text-amber-100 light:border-amber-500/50 light:bg-amber-500/15 light:text-amber-800"
                  : "border-rose-400/50 bg-rose-500/20 text-rose-100 hover:bg-rose-500/30 light:border-rose-500/40 light:bg-rose-500/12 light:text-rose-700"
              }`}
            >
              {buyingPath === sale.buyUrl
                ? "购买中…"
                : armed
                  ? "再点一次确认"
                  : sale.price > 0
                    ? `购买 ${sale.price} SP`
                    : "免费购买"}
            </button>
          )}
        </div>
      )}
      {post.text && (
        <p className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-white/90 light:text-slate-800">
          <LinkifiedText text={post.text} onOpenTid={onOpenTid} />
        </p>
      )}
      {postImgs.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {postImgs.slice(0, 8).map((u) => (
            <div key={u} className="size-16 overflow-hidden rounded-lg">
              <img
                src={imgSrc(u, imgVersion, { w: blur ? 96 : 180, fit: "cover" })}
                alt=""
                className={`h-full w-full object-cover transition ${
                  blur ? "scale-110 blur-[12px] saturate-[0.65] brightness-[0.82]" : ""
                }`}
              />
            </div>
          ))}
        </div>
      )}
      {postLinks.length > 0 && (
        <div className="mt-2 space-y-1">
          {postLinks.map((l, i) => {
            const key = `${post.pid}-${l.url}-${i}`;
            return (
              <div key={key} className="flex items-center gap-2 text-[11px]">
                <span className="shrink-0 text-white/45">{l.type}</span>
                {l.type === "thread" && onOpenTid && (l.code || parseSiteBTid(l.url)) ? (
                  <button
                    type="button"
                    onClick={() => onOpenTid(l.code || parseSiteBTid(l.url) || "")}
                    className="min-w-0 flex-1 truncate text-left text-sky-300 underline decoration-sky-300/30 hover:text-sky-200 light:text-sky-700"
                  >
                    帖子 {l.code || parseSiteBTid(l.url)} · 点击跳转
                  </button>
                ) : (
                <a
                  href={l.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="min-w-0 flex-1 truncate text-sky-300 underline decoration-sky-300/30 hover:text-sky-200 light:text-sky-700"
                  onClick={(e) => {
                    const tid = parseSiteBTid(l.url);
                    if (tid && onOpenTid) {
                      e.preventDefault();
                      onOpenTid(tid);
                    }
                  }}
                >
                  {l.url}
                </a>
                )}
                <button
                  type="button"
                  onClick={() => markCopied(key, formatResourceCopy([l]))}
                  className="shrink-0 text-white/60 hover:text-white"
                >
                  {copiedKey === key ? "已复制" : "复制"}
                </button>
              </div>
            );
          })}
        </div>
      )}
    </article>
  );
}


const BODY_LINK_RE =
  /(https?:\/\/[^\s<>"'\]]+|magnet:\?[^\s<>"']+|ed2k:\/\/[^\s<>"']+|read\.php\?tid-[1-9]\d+(?:-[^\s<>"']+)*\.html)/gi;

function trimBodyUrl(raw: string) {
  return raw.replace(/[),，。.;；!?）】》]+$/g, "");
}

function parseSiteBTid(url: string): string | null {
  const m = url.match(/read\.php\?tid-([1-9]\d+)/i) || url.match(/[?&]tid=([1-9]\d+)/i);
  return m?.[1] || null;
}

function LinkifiedText({
  text,
  onOpenTid,
}: {
  text: string;
  onOpenTid?: (tid: string) => void;
}) {
  const nodes: ReactNode[] = [];
  const re = new RegExp(BODY_LINK_RE.source, "gi");
  let last = 0;
  let match: RegExpExecArray | null;
  let i = 0;
  while ((match = re.exec(text))) {
    const url = trimBodyUrl(match[0]);
    const start = match.index;
    const end = start + url.length;
    if (start > last) nodes.push(text.slice(last, start));
    if (url) {
      const tid = parseSiteBTid(url);
      if (tid && onOpenTid) {
        nodes.push(
          <button
            key={`u-${i++}`}
            type="button"
            onClick={() => onOpenTid(tid)}
            className="break-all text-left text-sky-300 underline decoration-sky-300/40 underline-offset-2 hover:text-sky-200 light:text-sky-700 light:hover:text-sky-800"
          >
            {url.startsWith("http") ? url : `帖子 ${tid}`}
          </button>,
        );
      } else {
        nodes.push(
          <a
            key={`u-${i++}`}
            href={url}
            target="_blank"
            rel="noopener noreferrer"
            className="break-all text-sky-300 underline decoration-sky-300/40 underline-offset-2 hover:text-sky-200 light:text-sky-700 light:hover:text-sky-800"
          >
            {url}
          </a>,
        );
      }
    }
    last = Math.max(end, match.index + match[0].length);
    if (re.lastIndex < last) re.lastIndex = last;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return <>{nodes}</>;
}
