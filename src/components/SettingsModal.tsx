import {
  Filter,
  History,
  Moon,
  Network,
  Plus,
  RefreshCw,
  Settings,
  SlidersHorizontal,
  Sun,
  Trash2,
  X,
} from "lucide-react";
import { useEffect, useState } from "react";
import { parseWhitelist } from "../types";
import { ClashPanel } from "./ClashPanel";

type SyncItem = { tid: string; title: string };
type SyncEvent = {
  id: number;
  forum: string;
  kind: string;
  title: string;
  detail: string;
  time: number;
};

type SettingsTab = "whitelist" | "sync" | "clash" | "general";

type SettingsModalProps = {
  whitelist: string;
  whitelistEnabled: boolean;
  viewedCount: number;
  theme: "dark" | "light";
  forum: "sht" | "sp";
  onThemeChange: (theme: "dark" | "light") => void;
  onClose: () => void;
  onSave: (whitelist: string, whitelistEnabled: boolean) => Promise<void> | void;
  onClearHistory: () => Promise<void> | void;
};

function formatTime(ms?: number) {
  if (!ms) return "—";
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "—";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

const KIND_LABEL: Record<string, string> = {
  list: "拉列表",
  detail: "读正文",
  buy: "免费购买",
  sync: "手动同步",
};

export function SettingsModal({
  whitelist,
  whitelistEnabled,
  viewedCount,
  theme,
  forum,
  onThemeChange,
  onClose,
  onSave,
  onClearHistory,
}: SettingsModalProps) {
  const [activeTab, setActiveTab] = useState<SettingsTab>("whitelist");
  const [draftText, setDraftText] = useState(whitelist);
  const [draftEnabled, setDraftEnabled] = useState(whitelistEnabled);
  const [newKeyword, setNewKeyword] = useState("");
  const [saving, setSaving] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [syncStatus, setSyncStatus] = useState("—");
  const [lastSync, setLastSync] = useState(0);
  const [queued, setQueued] = useState(0);
  const [queue, setQueue] = useState<SyncItem[]>([]);
  const [history, setHistory] = useState<SyncEvent[]>([]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  useEffect(() => {
    let cancelled = false;
    async function loadSync() {
      try {
        const res = await fetch(`/api/sync-log?forum=${forum}`);
        if (!res.ok) return;
        const data = await res.json();
        if (cancelled) return;
        setSyncStatus(data.status || "—");
        setLastSync(typeof data.lastSync === "number" ? data.lastSync : 0);
        setQueued(typeof data.queued === "number" ? data.queued : 0);
        setQueue(Array.isArray(data.queue) ? data.queue : []);
        setHistory(Array.isArray(data.history) ? data.history : []);
      } catch {
        // ignore
      }
    }
    void loadSync();
    const timer = window.setInterval(loadSync, 4000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [forum]);

  const keywords = parseWhitelist(draftText);

  function addKeyword() {
    const kw = newKeyword.trim();
    if (!kw) return;
    const exists = keywords.some((k) => k.toLowerCase() === kw.toLowerCase());
    if (!exists) {
      setDraftText((prev) => (prev.trim() ? `${prev.trim()}\n${kw}` : kw));
      if (!draftEnabled && keywords.length === 0) {
        setDraftEnabled(true);
      }
    }
    setNewKeyword("");
  }

  function removeKeyword(target: string) {
    const next = keywords.filter((k) => k.toLowerCase() !== target.toLowerCase());
    setDraftText(next.join("\n"));
  }

  async function handleSave() {
    setSaving(true);
    try {
      await onSave(draftText, draftEnabled);
      onClose();
    } finally {
      setSaving(false);
    }
  }

  const navItems: {
    id: SettingsTab;
    label: string;
    Icon: typeof Filter;
    badge?: string | number;
    badgeActive?: boolean;
  }[] = [
    {
      id: "whitelist",
      label: "白名单过滤",
      Icon: Filter,
      badge: keywords.length > 0 ? keywords.length : undefined,
      badgeActive: draftEnabled,
    },
    {
      id: "sync",
      label: "后台同步",
      Icon: RefreshCw,
      badge: queued > 0 ? queued : undefined,
      badgeActive: queued > 0,
    },
    {
      id: "clash",
      label: "Clash 代理",
      Icon: Network,
    },
    {
      id: "general",
      label: "外观与记录",
      Icon: SlidersHorizontal,
    },
  ];

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 p-0 backdrop-blur-md sm:items-center sm:p-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="设置"
        onClick={(e) => e.stopPropagation()}
        className="flex h-[88vh] max-h-[88vh] w-full flex-col overflow-hidden rounded-t-3xl border border-border bg-card shadow-[0_24px_80px_rgba(0,0,0,0.35)] sm:h-[600px] sm:max-h-[88vh] sm:rounded-3xl md:max-w-3xl lg:max-w-4xl"
      >
        {/* Modal Header */}
        <div className="flex shrink-0 items-center justify-between border-b border-border px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex size-8 items-center justify-center rounded-xl border border-sky-400/25 bg-sky-500/15 text-sky-500">
              <Settings className="size-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-foreground">看板设置</h2>
              <p className="text-[11px] text-muted-fg">
                白名单过滤、后台同步、代理与外观偏好
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="flex size-8 items-center justify-center rounded-full border border-border bg-muted text-muted-fg transition hover:text-foreground"
            aria-label="关闭设置"
          >
            <X className="size-4" />
          </button>
        </div>

        {/* Mobile Top Nav Tabs (< md) */}
        <div className="no-scrollbar flex shrink-0 items-center gap-1.5 overflow-x-auto border-b border-border bg-muted/25 px-4 py-2.5 md:hidden">
          {navItems.map(({ id, label, Icon, badge, badgeActive }) => {
            const active = activeTab === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-3 py-1.5 text-xs font-medium transition ${
                  active
                    ? "border-sky-500/40 bg-sky-500/15 text-sky-300 light:text-sky-700"
                    : "border-transparent text-muted-fg hover:bg-muted/60 hover:text-foreground"
                }`}
              >
                <Icon className="size-3.5" />
                {label}
                {badge !== undefined && (
                  <span
                    className={`rounded-full px-1.5 py-0.2 text-[10px] tabular-nums ${
                      badgeActive
                        ? "bg-sky-500/25 text-sky-200 light:text-sky-700"
                        : "bg-muted text-muted-fg"
                    }`}
                  >
                    {badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Body: Desktop Sidebar + Content Pane */}
        <div className="flex min-h-0 flex-1 overflow-hidden">
          {/* Desktop Left Sidebar (>= md) */}
          <aside className="hidden w-52 shrink-0 flex-col gap-1 border-r border-border bg-muted/20 p-3 md:flex lg:w-56">
            {navItems.map(({ id, label, Icon, badge, badgeActive }) => {
              const active = activeTab === id;
              return (
                <button
                  key={id}
                  type="button"
                  onClick={() => setActiveTab(id)}
                  className={`flex items-center justify-between gap-2 rounded-xl px-3 py-2.5 text-left text-xs font-medium transition ${
                    active
                      ? "bg-sky-500/15 text-sky-300 shadow-[inset_0_0_0_1px_rgba(56,189,248,0.28)] light:bg-sky-500/12 light:text-sky-700"
                      : "text-muted-fg hover:bg-muted/60 hover:text-foreground"
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <Icon className="size-4 shrink-0" />
                    {label}
                  </span>
                  {badge !== undefined && (
                    <span
                      className={`rounded-full px-1.5 py-0.5 text-[10px] tabular-nums ${
                        badgeActive
                          ? "bg-sky-500/25 text-sky-200 light:text-sky-700"
                          : "bg-muted text-muted-fg"
                      }`}
                    >
                      {badge}
                    </span>
                  )}
                </button>
              );
            })}
          </aside>

          {/* Right Content Pane */}
          <div className="min-w-0 flex-1 overflow-y-auto p-4 sm:p-6">
            {activeTab === "clash" && <ClashPanel />}
            {activeTab === "whitelist" && (
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-muted/35 p-4">
                  <div className="flex items-center gap-2.5">
                    <Filter className="size-4 shrink-0 text-sky-500" />
                    <div>
                      <div className="text-xs font-semibold text-foreground">
                        启用默认白名单过滤
                      </div>
                      <div className="text-[11px] text-muted-fg">
                        开启后首页只显示标题、分类或作者命中以下关键词的帖子
                      </div>
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={draftEnabled}
                    onClick={() => setDraftEnabled((v) => !v)}
                    className={`relative inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border transition-colors ${
                      draftEnabled
                        ? "border-sky-400/50 bg-sky-500/80"
                        : "border-border bg-muted"
                    }`}
                  >
                    <span
                      className={`inline-block size-4.5 rounded-full bg-white shadow transition-transform ${
                        draftEnabled ? "translate-x-5.5" : "translate-x-0.5"
                      }`}
                    />
                  </button>
                </div>

                <div className="space-y-3 rounded-2xl border border-border bg-muted/35 p-4">
                  <div className="flex items-center gap-2">
                    <input
                      value={newKeyword}
                      onChange={(e) => setNewKeyword(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") {
                          e.preventDefault();
                          addKeyword();
                        }
                      }}
                      placeholder="输入白名单关键词，按回车添加…"
                      className="h-9 flex-1 rounded-xl border border-border bg-background px-3 text-xs text-foreground placeholder:text-muted-fg/70 outline-none transition focus:border-sky-400/50 focus:ring-2 focus:ring-sky-400/15"
                    />
                    <button
                      type="button"
                      onClick={addKeyword}
                      className="inline-flex h-9 shrink-0 items-center gap-1 rounded-xl border border-sky-400/40 bg-sky-500/20 px-3 text-xs font-medium text-sky-200 transition hover:bg-sky-500/30 light:border-sky-500/40 light:bg-sky-500/12 light:text-sky-700 light:hover:bg-sky-500/20"
                    >
                      <Plus className="size-3.5" />
                      添加
                    </button>
                  </div>

                  {keywords.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {keywords.map((kw) => (
                        <span
                          key={kw}
                          className="inline-flex items-center gap-1 rounded-full border border-sky-400/30 bg-sky-500/12 px-2.5 py-0.5 text-[11px] font-medium text-sky-200 light:border-sky-500/30 light:bg-sky-500/10 light:text-sky-700"
                        >
                          {kw}
                          <button
                            type="button"
                            onClick={() => removeKeyword(kw)}
                            className="rounded-full p-0.5 text-sky-300/70 transition hover:bg-sky-400/20 hover:text-foreground light:text-sky-600/80"
                            aria-label={`移除 ${kw}`}
                          >
                            <X className="size-3" />
                          </button>
                        </span>
                      ))}
                    </div>
                  )}

                  <div>
                    <div className="mb-1.5 flex items-center justify-between text-[11px] text-muted-fg">
                      <span>批量编辑（每行一个或用逗号分隔，留空表示不限制）</span>
                      <span className="tabular-nums">{keywords.length} 个词</span>
                    </div>
                    <textarea
                      rows={7}
                      value={draftText}
                      onChange={(e) => setDraftText(e.target.value)}
                      placeholder={"例如：\n旅行\n摄影\n高清"}
                      className="w-full rounded-xl border border-border bg-background px-3 py-2 text-xs leading-relaxed text-foreground placeholder:text-muted-fg/60 outline-none transition focus:border-sky-400/50 focus:ring-2 focus:ring-sky-400/15"
                    />
                  </div>
                </div>
              </div>
            )}

            {activeTab === "sync" && (
              <div className="space-y-4">
                <div className="flex items-start justify-between gap-3 rounded-2xl border border-border bg-muted/35 p-4">
                  <div className="flex items-center gap-2.5">
                    <RefreshCw className="size-4 shrink-0 text-sky-500" />
                    <div>
                      <div className="text-xs font-semibold text-foreground">
                        {forum === "sp" ? "站点 B" : "站点 A"} 后台同步状态
                      </div>
                      <div className="text-[11px] text-muted-fg">
                        {syncStatus || "就绪"}
                      </div>
                    </div>
                  </div>
                  <div className="text-right text-[11px] tabular-nums text-muted-fg">
                    <div>等待队列：{queued}</div>
                    <div>最近更新：{formatTime(lastSync)}</div>
                  </div>
                </div>

                {queue.length > 0 ? (
                  <div className="space-y-1 rounded-2xl border border-border bg-muted/25 p-3">
                    <div className="px-1 text-[11px] font-medium text-muted-fg">
                      正在处理 ({queue.length})
                    </div>
                    {queue.map((item) => (
                      <div
                        key={item.tid}
                        className="truncate rounded-lg px-2 py-1 text-xs text-foreground"
                      >
                        {item.title}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="rounded-2xl border border-border bg-muted/25 px-4 py-3 text-xs text-muted-fg">
                    当前没有等待中的同步任务
                  </div>
                )}

                <div className="space-y-1 rounded-2xl border border-border bg-muted/25 p-3">
                  <div className="px-1 pb-1 text-[11px] font-medium text-muted-fg">
                    历史进度
                  </div>
                  {history.length === 0 ? (
                    <div className="px-1 py-4 text-center text-xs text-muted-fg">
                      还没有同步记录
                    </div>
                  ) : (
                    <div className="max-h-72 space-y-1 overflow-y-auto pr-1">
                      {history.map((ev) => (
                        <div
                          key={ev.id}
                          className="flex items-start justify-between gap-3 rounded-lg px-2 py-1.5 hover:bg-muted/50"
                        >
                          <div className="min-w-0">
                            <div className="truncate text-xs text-foreground">
                              {ev.title}
                            </div>
                            <div className="truncate text-[10px] text-muted-fg">
                              {KIND_LABEL[ev.kind] || ev.kind}
                              {ev.detail ? ` · ${ev.detail}` : ""}
                            </div>
                          </div>
                          <div className="shrink-0 tabular-nums text-[10px] text-muted-fg">
                            {formatTime(ev.time)}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {activeTab === "general" && (
              <div className="space-y-4">
                <a className="block text-xs text-sky-500 hover:underline" href="https://github.com/mcxen/sht-board-oss" target="_blank" rel="noreferrer">
                  SHT Board · AGPL-3.0 · 获取源代码
                </a>
                <section className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-muted/35 p-4">
                  <div className="flex items-center gap-2.5">
                    {theme === "light" ? (
                      <Sun className="size-4 shrink-0 text-amber-500" />
                    ) : (
                      <Moon className="size-4 shrink-0 text-sky-400" />
                    )}
                    <div>
                      <div className="text-xs font-semibold text-foreground">
                        界面外观
                      </div>
                      <div className="text-[11px] text-muted-fg">
                        浅色模式适合白天浏览，深色模式适合夜间护眼
                      </div>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center rounded-full border border-border bg-background p-0.5">
                    <button
                      type="button"
                      onClick={() => onThemeChange("light")}
                      className={`inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-medium transition ${
                        theme === "light"
                          ? "bg-sky-500/15 text-sky-700"
                          : "text-muted-fg hover:text-foreground"
                      }`}
                    >
                      <Sun className="size-3.5" />
                      浅色
                    </button>
                    <button
                      type="button"
                      onClick={() => onThemeChange("dark")}
                      className={`inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-xs font-medium transition ${
                        theme === "dark"
                          ? "bg-sky-500/20 text-sky-300"
                          : "text-muted-fg hover:text-foreground"
                      }`}
                    >
                      <Moon className="size-3.5" />
                      深色
                    </button>
                  </div>
                </section>

                <section className="flex items-center justify-between gap-3 rounded-2xl border border-border bg-muted/35 p-4">
                  <div className="flex items-center gap-2.5">
                    <History className="size-4 shrink-0 text-sky-500" />
                    <div>
                      <div className="text-xs font-semibold text-foreground">
                        浏览记录
                      </div>
                      <div className="text-[11px] text-muted-fg">
                        当前已记录 {viewedCount} 篇看过的帖子
                      </div>
                    </div>
                  </div>
                  {confirmClear ? (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={async () => {
                          await onClearHistory();
                          setConfirmClear(false);
                        }}
                        className="rounded-full border border-rose-400/50 bg-rose-500/25 px-3 py-1.5 text-xs font-medium text-rose-200 light:border-rose-500/40 light:bg-rose-500/12 light:text-rose-700"
                      >
                        确认清空
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmClear(false)}
                        className="rounded-full border border-border bg-background px-2.5 py-1.5 text-xs text-muted-fg"
                      >
                        取消
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={viewedCount === 0}
                      onClick={() => setConfirmClear(true)}
                      className="inline-flex items-center gap-1.5 rounded-full border border-border bg-background px-3 py-1.5 text-xs font-medium text-muted-fg transition hover:border-rose-400/40 hover:text-rose-400 disabled:opacity-40"
                    >
                      <Trash2 className="size-3.5" />
                      清空记录
                    </button>
                  )}
                </section>
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="flex shrink-0 items-center justify-end gap-2 border-t border-border px-5 py-3.5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-full border border-border bg-background px-4 py-2 text-xs font-medium text-muted-fg transition hover:text-foreground"
          >
            {activeTab === "clash" ? "完成" : "取消"}
          </button>
          {activeTab !== "clash" && (
            <button
              type="button"
              disabled={saving}
              onClick={handleSave}
              className="rounded-full border border-sky-400/50 bg-sky-600 px-5 py-2 text-xs font-semibold text-white transition hover:bg-sky-500 disabled:opacity-60"
            >
              {saving ? "保存中…" : "保存设置"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
