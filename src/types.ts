export type LinkItem = {
  type: string;
  url: string;
  password?: string;
  code?: string;
};

export function formatResourceCopy(links: LinkItem[] | null | undefined): string {
  if (!links?.length) return "";
  return links
    .filter((l) => l?.url)
    .map((l) => {
      let block = l.url;
      const code = (l.code || "").trim();
      const pw = (l.password || "").trim();
      if (code && !l.url.toLowerCase().includes(`pwd=${code.toLowerCase()}`)) {
        block += `\n提取码: ${code}`;
      }
      if (pw) block += `\n解压密码: ${pw}`;
      return block;
    })
    .join("\n\n");
}

export type SaleBox = {
  price: number;
  buyers?: number;
  summary: string;
  buyUrl?: string;
  locked?: boolean;
};

export type Post = {
  pid: string;
  floor: string;
  author: string;
  time?: string;
  text: string;
  images?: string[] | null;
  links?: LinkItem[] | null;
  sale?: SaleBox | null;
  latest?: boolean;
  best?: boolean;
};

export type Thread = {
  tid: string;
  title: string;
  type: string;
  href: string;
  author: string;
  images?: string[] | null;
  links?: LinkItem[] | null;
  posts?: Post[] | null;
  postTime?: string;
  fetchedAt: number;
  listPage: number;
  hasPan?: boolean;
  hasBest?: boolean;
  hasAnswer?: boolean;
  salePrice?: number;
  saleLocked?: boolean;
};

export type Hist = {
  tid: string;
  title: string;
  type: string;
  cover: string;
  viewedAt: number;
  lastIdx: number;
};

export type ViewMode = "waterfall" | "poster" | "list";

export type ReadFilter = "all" | "unread" | "read" | "fav";

export function parseWhitelist(raw: string): string[] {
  if (!raw.trim()) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[\n\r,，]+/)) {
    const kw = part.trim();
    const key = kw.toLowerCase();
    if (kw && !seen.has(key)) {
      seen.add(key);
      out.push(kw);
    }
  }
  return out;
}

export type HoverPayload = {
  url: string;
  title: string;
  index: number;
  total: number;
  version?: number;
};

export type ImgOpts = {
  w?: 96 | 180 | 480 | 1280;
  fit?: "cover" | "w";
  q?: number;
  orig?: boolean;
};

export function isAnimUrl(url?: string): boolean {
  return !!url && /\.gif(\?|$)/i.test(url);
}

export function imgs(t?: Thread | null): string[] {
  return (t?.images || []).filter(
    (u) => Boolean(u) && !/\/static\/image\/filetype\//i.test(u),
  );
}

export function imgSrc(
  url?: string,
  cacheBust?: number,
  opts?: ImgOpts,
): string {
  if (!url) return "";
  const params = new URLSearchParams({ u: url });
  if (!opts?.orig && opts?.w) {
    params.set("w", String(opts.w));
    if (opts.fit) params.set("fit", opts.fit);
    if (opts.q) params.set("q", String(opts.q));
  }
  if (cacheBust && cacheBust > 0) {
    params.set("refresh", "1");
    params.set("v", String(cacheBust));
  }
  return `/api/img?${params.toString()}`;
}

export function coverOf(t: Thread): string {
  const all = imgs(t);
  return all.find((u) => !isAnimUrl(u)) || all[0] || "";
}

const DOT_PALETTE = [
  "bg-sky-400",
  "bg-violet-400",
  "bg-emerald-400",
  "bg-amber-400",
  "bg-rose-400",
  "bg-cyan-400",
] as const;

const TEXT_PALETTE = [
  "text-sky-400 light:text-sky-600",
  "text-violet-400 light:text-violet-600",
  "text-emerald-400 light:text-emerald-600",
  "text-amber-400 light:text-amber-600",
  "text-rose-400 light:text-rose-600",
  "text-cyan-400 light:text-cyan-600",
] as const;

function categoryHash(type?: string): number {
  const s = (type || "").trim();
  let h = 0;
  for (let i = 0; i < s.length; i++) {
    h = (h * 31 + s.charCodeAt(i)) >>> 0;
  }
  return h;
}

export function categoryDotClass(type?: string): string {
  const s = (type || "").trim();
  if (!s) return "bg-zinc-400";
  return DOT_PALETTE[categoryHash(s) % DOT_PALETTE.length];
}

export function categoryTextClass(type?: string): string {
  const s = (type || "").trim();
  if (!s) return "text-zinc-400";
  return TEXT_PALETTE[categoryHash(s) % TEXT_PALETTE.length];
}

export function shortTypeLabel(type?: string): string {
  const raw = (type || "未分类").trim() || "未分类";
  const board = raw.split("·")[0].trim().replace(/[\[\]]/g, "");
  const chars = Array.from(board.replace(/\s+/g, ""));
  if (chars.length <= 3) return chars.join("") || "未分类";
  return chars.slice(0, 3).join("");
}

export async function copyText(text: string): Promise<boolean> {
  if (!text) return false;
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below for non-HTTPS LAN / FRP contexts
    }
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.top = "-9999px";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}
