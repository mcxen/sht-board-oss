import {
  ArrowUpRight,
  Check,
  Copy,
  EyeOff,
  ImageOff,
  Images,
  Link2,
  LoaderCircle,
  RefreshCw,
  Star,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  categoryDotClass,
  coverOf,
  imgSrc,
  imgs,
  type Thread,
} from "../types";
import { FrostImg } from "./FrostImg";

type PosterCardProps = {
  thread: Thread;
  blur: boolean;
  viewed?: boolean;
  imgVersion?: number;
  refetching?: boolean;
  onImageFail?: () => void;
  onRefetch?: () => void;
  onOpen: (t: Thread) => void;
  onCopy: (url: string) => void;
  starred?: boolean;
  onToggleFav?: () => void;
};

export function PosterCard({
  thread,
  blur,
  viewed = false,
  imgVersion = 0,
  refetching = false,
  onImageFail,
  onRefetch,
  onOpen,
  onCopy,
  starred = false,
  onToggleFav,
}: PosterCardProps) {
  const [copied, setCopied] = useState(false);
  const [failedKey, setFailedKey] = useState<string | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  const all = imgs(thread);
  const cover = coverOf(thread);
  const links = thread.links || [];
  const primaryLink = links[0]?.url || "";
  const currentKey = `${cover}|${imgVersion}`;
  const isCoverFailed = Boolean(cover) && failedKey === currentKey;

  function handleQuickCopy(e: React.MouseEvent) {
    e.stopPropagation();
    if (!primaryLink) return;
    onCopy(primaryLink);
    setCopied(true);
    if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => setCopied(false), 1600);
  }

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={() => onOpen(thread)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen(thread);
        }
      }}
      className={`cv-poster group relative flex flex-col overflow-hidden rounded-2xl border text-left shadow-[0_14px_34px_-14px_rgba(0,0,0,0.65)] transition-all duration-300 ease-out hover:-translate-y-1.5 hover:border-white/25 hover:shadow-[0_28px_60px_-14px_rgba(0,0,0,0.85),0_0_0_1px_rgba(56,189,248,0.18),0_0_32px_-8px_rgba(56,189,248,0.18)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400/70 active:scale-[0.985] sm:rounded-[24px] light:shadow-[0_10px_28px_-12px_rgba(15,23,42,0.18)] light:hover:border-slate-900/20 light:hover:shadow-[0_20px_44px_-12px_rgba(15,23,42,0.24),0_0_0_1px_rgba(2,132,199,0.22)] ${
        viewed
          ? "border-white/[0.04] bg-card/55 opacity-75 hover:opacity-100 light:border-slate-900/[0.06]"
          : "border-white/[0.08] bg-card light:border-slate-900/10"
      }`}
    >
      <div className="relative aspect-[3/4] w-full overflow-hidden bg-muted">
        {onToggleFav && (
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              onToggleFav();
            }}
            className={`absolute top-2 left-2 z-10 flex size-8 items-center justify-center rounded-full border backdrop-blur-md ${
              starred
                ? "border-amber-400/40 bg-black/55 text-amber-300"
                : "border-white/15 bg-black/45 text-white/85"
            }`}
            aria-label={starred ? "取消收藏" : "加入收藏"}
          >
            <Star className={`size-4 ${starred ? "fill-amber-400 text-amber-400" : ""}`} />
          </button>
        )}
        {cover ? (
          <FrostImg
            src={imgSrc(cover, imgVersion, { w: blur ? 96 : 480 })}
            alt={thread.title}
            className={`h-full w-full transition duration-300 ${
              viewed ? "opacity-70 saturate-[0.6] group-hover:opacity-95 group-hover:saturate-100" : ""
            }`}
            frost={blur}
            zoomOnHover={!blur}
            retrying={refetching}
            onFail={() => {
              setFailedKey(currentKey);
              onImageFail?.();
            }}
          />
        ) : (
          <div className="flex h-full w-full flex-col items-center justify-center gap-2 bg-gradient-to-br from-muted via-surface to-card text-muted-fg/60">
            {refetching ? (
              <>
                <LoaderCircle className="size-6 animate-spin text-sky-400 light:text-sky-600" />
                <span className="text-[11px] text-foreground/80">重抓中…</span>
              </>
            ) : (
              <>
                <ImageOff className="size-7" />
                <span className="text-[11px]">暂无封面</span>
              </>
            )}
          </div>
        )}

        {/* Manual Re-fetch Action when cover missing or failed */}
        {(!cover || isCoverFailed) && !refetching && onRefetch && (
          <div className="absolute inset-x-0 top-1/2 z-30 flex -translate-y-1/2 justify-center px-3">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onRefetch();
              }}
              className="inline-flex items-center gap-1.5 rounded-full border border-white/20 bg-black/70 px-3 py-1.5 text-[11px] font-medium text-white/90 shadow-lg backdrop-blur-md transition hover:border-sky-400/50 hover:bg-sky-500/25 hover:text-sky-100"
            >
              <RefreshCw className="size-3" />
              重新抓取
            </button>
          </div>
        )}

        {/* Luminous top rim hairline on hover */}
        <div className="pointer-events-none absolute inset-x-6 top-0 z-10 h-px bg-gradient-to-r from-transparent via-sky-300/70 to-transparent opacity-0 transition-opacity duration-300 group-hover:opacity-100" />

        {/* Subtle diagonal hover sheen */}
        <div className="pointer-events-none absolute inset-0 z-10 bg-gradient-to-tr from-sky-400/0 via-white/0 to-white/[0.08] opacity-0 transition-opacity duration-300 group-hover:opacity-100" />

        {/* Top readability vignette */}
        <div className="pointer-events-none absolute inset-x-0 top-0 z-10 h-20 bg-gradient-to-b from-black/60 to-transparent" />

        {/* Top Floating Glass HUD */}
        <div className="pointer-events-none absolute inset-x-2.5 top-2.5 z-20 flex items-start justify-between gap-1.5 sm:inset-x-3 sm:top-3">
          <span className="inline-flex max-w-[62%] items-center gap-1.5 rounded-full border border-white/15 bg-black/50 px-2 py-0.5 text-[10px] font-medium text-white/90 backdrop-blur-md sm:px-2.5 sm:py-1 sm:text-[11px]">
            <span
              className={`size-1.5 shrink-0 rounded-full ${categoryDotClass(thread.type)}`}
            />
            <span className="truncate">{thread.type || "未分类"}</span>
          </span>

          <div className="flex shrink-0 items-center gap-1">
            {viewed && (
              <span className="inline-flex items-center gap-0.5 rounded-full border border-white/15 bg-black/65 px-1.5 py-0.5 text-[10px] font-medium text-zinc-300 backdrop-blur-md sm:px-2 sm:py-1 sm:text-[11px]">
                <Check className="size-2.5 text-emerald-400/80" />
                已看
              </span>
            )}
            {all.length > 0 && (
              <span className="inline-flex items-center gap-1 rounded-full border border-white/15 bg-black/50 px-2 py-0.5 text-[10px] font-medium tabular-nums text-white/85 backdrop-blur-md sm:py-1 sm:text-[11px]">
                <Images className="size-3 text-white/70" />
                {all.length}
              </span>
            )}
            {links.length > 0 && (
              <span
                className="inline-flex items-center gap-0.5 rounded-full border border-emerald-400/30 bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-medium text-emerald-200 backdrop-blur-md sm:px-2 sm:py-1 sm:text-[11px]"
                title={`${links.length} 条资源`}
              >
                <Link2 className="size-3" />
                <span className="hidden sm:inline">{links.length}</span>
              </span>
            )}
          </div>
        </div>

        {/* Tasteful Privacy Frost Emblem */}
        {blur && cover && !isCoverFailed && !refetching && (
          <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center">
            <div className="flex size-9 items-center justify-center rounded-full border border-white/15 bg-black/30 text-white/65 backdrop-blur-md transition-all duration-300 group-hover:scale-110 group-hover:border-white/25 group-hover:text-white/90 sm:size-10">
              <EyeOff className="size-4" />
            </div>
          </div>
        )}

        {/* Bottom Cinematic Scrim & Metadata */}
        <div className="absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-black/95 via-black/75 via-55% to-transparent px-3 pt-12 pb-3 sm:px-4 sm:pt-16 sm:pb-4">
          <h3
            className={`line-clamp-2 text-[13px] font-semibold leading-snug tracking-tight transition-colors group-hover:text-white sm:text-[15px] ${
              viewed ? "text-white/55" : "text-white/95"
            }`}
          >
            {thread.title}
          </h3>

          <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-white/60 sm:mt-2">
            <span className="min-w-0 truncate">
              {thread.author || (all.length ? `${all.length} 张图片` : "抓取中")}
            </span>

            <div className="flex shrink-0 items-center gap-1.5">
              {links.length > 0 && (
                <button
                  type="button"
                  onClick={handleQuickCopy}
                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium transition-all sm:text-[11px] ${
                    copied
                      ? "border-emerald-400/50 bg-emerald-500/25 text-emerald-200"
                      : "border-white/15 bg-white/10 text-white/80 hover:border-sky-400/40 hover:bg-sky-500/20 hover:text-sky-200"
                  }`}
                  title="复制首条资源链接"
                >
                  {copied ? (
                    <>
                      <Check className="size-3" />
                      已复制
                    </>
                  ) : (
                    <>
                      <Copy className="size-3" />
                      资源
                    </>
                  )}
                </button>
              )}

              <span className="hidden items-center gap-0.5 text-[11px] font-medium text-sky-300 opacity-0 translate-y-1 transition-all duration-200 group-hover:translate-y-0 group-hover:opacity-100 sm:inline-flex">
                查看
                <ArrowUpRight className="size-3.5" />
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
