import { LoaderCircle } from "lucide-react";
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from "react";
import { imgSrc, type HoverPayload } from "../types";

export type HoverPreviewHandle = {
  show: (payload: HoverPayload, x: number, y: number) => void;
  move: (x: number, y: number) => void;
  hide: () => void;
};

type HoverPreviewProps = {
  blur?: boolean;
};

export const HoverPreview = forwardRef<HoverPreviewHandle, HoverPreviewProps>(
  function HoverPreview({ blur = false }, ref) {
  const [payload, setPayload] = useState<HoverPayload | null>(null);
  const [imgLoaded, setImgLoaded] = useState(false);
  const boxRef = useRef<HTMLDivElement | null>(null);
  const posRef = useRef({ x: 0, y: 0 });
  const timerRef = useRef<number | null>(null);

  const applyPosition = useCallback((x: number, y: number) => {
    posRef.current = { x, y };
    const el = boxRef.current;
    if (!el || typeof window === "undefined") return;
    const w = el.offsetWidth || 368;
    const h = el.offsetHeight || 420;
    const margin = 16;
    const gap = 22;

    let left = x + gap;
    if (left + w > window.innerWidth - margin) {
      left = x - w - gap;
    }
    left = Math.max(margin, Math.min(left, window.innerWidth - w - margin));

    const top = Math.max(
      margin,
      Math.min(y - h * 0.35, window.innerHeight - h - margin),
    );

    el.style.transform = `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`;
  }, []);

  const hide = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setPayload(null);
  }, []);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      show(next: HoverPayload, x: number, y: number) {
        if (
          typeof window !== "undefined" &&
          !window.matchMedia("(hover: hover) and (pointer: fine)").matches
        ) {
          return;
        }
        posRef.current = { x, y };
        if (timerRef.current !== null) {
          window.clearTimeout(timerRef.current);
        }
        timerRef.current = window.setTimeout(() => {
          timerRef.current = null;
          setImgLoaded(false);
          setPayload(next);
          requestAnimationFrame(() =>
            applyPosition(posRef.current.x, posRef.current.y),
          );
        }, 80);
      },
      move(x: number, y: number) {
        applyPosition(x, y);
      },
      hide,
    }),
    [applyPosition, hide],
  );

  useEffect(() => {
    if (!payload) return;
    applyPosition(posRef.current.x, posRef.current.y);
    const onScrollOrBlur = () => setPayload(null);
    window.addEventListener("scroll", onScrollOrBlur, {
      capture: true,
      passive: true,
    });
    window.addEventListener("blur", onScrollOrBlur);
    return () => {
      window.removeEventListener("scroll", onScrollOrBlur, { capture: true });
      window.removeEventListener("blur", onScrollOrBlur);
    };
  }, [payload, applyPosition]);

  if (!payload) return null;

  return (
    <div
      ref={boxRef}
      className="pointer-events-none fixed top-0 left-0 z-40 hidden md:block will-change-transform"
      style={{ transform: "translate3d(-9999px, -9999px, 0)" }}
    >
      <div className="w-[368px] overflow-hidden rounded-2xl border border-white/15 bg-[#0c0e15]/95 shadow-[0_28px_75px_rgba(0,0,0,0.88)] backdrop-blur-xl animate-[popIn_140ms_ease-out] light:border-slate-900/12 light:bg-white/95 light:shadow-[0_24px_60px_rgba(15,23,42,0.18)]">
        <div className="relative flex min-h-[200px] max-h-[380px] w-full items-center justify-center overflow-hidden bg-black/60 light:bg-slate-100/90">
          {!imgLoaded && (
            <LoaderCircle className="absolute size-6 animate-spin text-sky-400/70 light:text-sky-600/80" />
          )}
          <img
            key={`${payload.url}-${payload.version ?? 0}-${blur ? "b" : "c"}`}
            src={imgSrc(payload.url, payload.version, { w: blur ? 96 : 480 })}
            alt=""
            decoding="async"
            onLoad={() => {
              setImgLoaded(true);
              requestAnimationFrame(() =>
                applyPosition(posRef.current.x, posRef.current.y),
              );
            }}
            className={`max-h-[380px] w-full object-contain transition-[opacity,filter,transform] duration-200 ${
              imgLoaded ? "opacity-100" : "opacity-0"
            } ${blur ? "scale-110 blur-[22px] saturate-[0.65] brightness-[0.82]" : ""}`}
          />
        </div>
        <div className="flex items-center justify-between gap-3 border-t border-white/10 bg-white/[0.03] px-3.5 py-2.5 text-xs light:border-slate-900/10 light:bg-slate-50/90">
          <span className="min-w-0 flex-1 truncate font-medium text-white/90 light:text-slate-900">
            {payload.title}
          </span>
          <span className="shrink-0 rounded-full bg-white/10 px-2 py-0.5 text-[11px] font-medium tabular-nums text-sky-300 light:bg-sky-500/12 light:text-sky-700">
            {payload.index + 1} / {payload.total}
          </span>
        </div>
      </div>
    </div>
  );
});
