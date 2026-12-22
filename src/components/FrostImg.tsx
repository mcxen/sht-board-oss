import { ImageOff, LoaderCircle } from "lucide-react";
import { useState } from "react";

type FrostImgProps = {
  src: string;
  alt?: string;
  className?: string;
  imgClassName?: string;
  frost?: boolean;
  zoomOnHover?: boolean;
  retrying?: boolean;
  onFail?: () => void;
};

export function FrostImg({
  src,
  alt = "",
  className = "",
  imgClassName = "",
  frost = false,
  zoomOnHover = false,
  retrying = false,
  onFail,
}: FrostImgProps) {
  const [imgState, setImgState] = useState<{
    src: string;
    status: "loading" | "loaded" | "error";
  }>({
    src,
    status: "loading",
  });

  const status = imgState.src === src ? imgState.status : "loading";
  const loaded = status === "loaded";
  const failed = status === "error";

  if (!src || (failed && !retrying)) {
    return (
      <div
        className={`relative flex items-center justify-center overflow-hidden bg-gradient-to-br from-muted to-surface text-muted-fg/50 ${className}`}
      >
        <ImageOff className="size-6" />
      </div>
    );
  }

  return (
    <div className={`relative overflow-hidden bg-muted ${className}`}>
      {(!loaded || retrying) && (
        <div className="skeleton-shimmer absolute inset-0 flex flex-col items-center justify-center gap-1.5 text-sky-300/80">
          {retrying && (
            <>
              <LoaderCircle className="size-5 animate-spin" />
              <span className="text-[11px] font-medium text-foreground/80">
                重抓中…
              </span>
            </>
          )}
        </div>
      )}
      {!failed && (
        <img
          key={src}
          src={src}
          alt={alt}
          loading="lazy"
          decoding="async"
          onLoad={() => setImgState({ src, status: "loaded" })}
          onError={() => {
            setImgState({ src, status: "error" });
            onFail?.();
          }}
          className={`h-full w-full object-cover transition-[opacity,transform,filter] duration-500 ease-out ${
            loaded && !retrying ? "opacity-100" : "opacity-0"
          } ${
            frost
              ? "scale-125 blur-[26px] saturate-[0.65] brightness-[0.82]"
              : zoomOnHover
                ? "group-hover:scale-[1.06]"
                : ""
          } ${imgClassName}`}
        />
      )}
      {frost && (
        <div className="pointer-events-none absolute inset-0 bg-black/15" />
      )}
    </div>
  );
}
