import { Check, Gauge, Network, RefreshCw, Upload } from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

type Status = {
  enabled: boolean;
  proxy?: string;
  selected: string;
  nodes: string[];
};
type Command =
  | { action: "import"; url?: string; content?: string }
  | { action: "select" | "delay"; name: string }
  | { action: "clear" };

const field = "w-full rounded-xl border border-border bg-background px-3 py-2 text-xs text-foreground outline-none focus:border-sky-400/60";
const button = "inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl border border-border bg-background px-3 py-2 text-xs font-medium text-foreground hover:border-sky-400/50 disabled:opacity-50";
const primary = `${button} border-sky-500/40 bg-sky-600 text-white hover:bg-sky-500`;
const label = (name: string) => name === "DIRECT" ? "直连" : name === "REJECT" ? "阻止出站" : name;
let unlockedToken = "";

export function ClashPanel() {
  const [status, setStatus] = useState<Status>();
  const [token, setToken] = useState(unlockedToken);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [filter, setFilter] = useState("");
  const [content, setContent] = useState("");
  const [subscription, setSubscription] = useState("");
  const [byURL, setByURL] = useState(true);
  const [delays, setDelays] = useState<Record<string, number>>({});

  function request(command?: Command) {
    setBusy(true);
    setError("");
    setMessage("");
    return fetchStatus(command);
  }

  async function fetchStatus(command?: Command, signal?: AbortSignal) {
    try {
      const response = await fetch("/api/clash", {
        method: command ? "POST" : "GET",
        headers: { Authorization: `Bearer ${token.trim()}`, "Content-Type": "application/json" },
        body: command && JSON.stringify(command),
        signal,
      });
      const data = await response.json();
      if (signal?.aborted) return;
      if (response.status === 401) {
        unlockedToken = "";
        setStatus(undefined);
        if (token) setError(data.error);
        return;
      }
      if (!response.ok) throw new Error(data.error || "操作未完成，请刷新重试");
      if (command?.action === "delay") {
        setDelays((previous) => ({ ...previous, [command.name]: data.delay }));
        return;
      }
      unlockedToken = token.trim();
      setStatus(data);
      if (command?.action === "import" || command?.action === "clear") {
        setFilter("");
        setContent("");
        setSubscription("");
        setDelays({});
        setMessage(command.action === "import" ? `已导入 ${data.nodes.length - 2} 个节点，请确认当前出口。` : "节点已清空，已阻止出站。");
      } else if (command?.action === "select") {
        setMessage(`已切换到${label(data.selected)}，选择已保存。`);
      }
    } catch (err) {
      if (!signal?.aborted) setError(err instanceof Error ? err.message : "连接失败");
    } finally {
      if (!signal?.aborted) setBusy(false);
    }
  }

  const load = useEffectEvent((signal: AbortSignal) => fetchStatus(undefined, signal));
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, []);

  if (status && !status.enabled) {
    return (
      <section className="space-y-2 rounded-2xl border border-border bg-muted/35 p-4 text-xs leading-5 text-muted-fg">
        <h3 className="font-semibold text-foreground">GoClashCore 未启用</h3>
        <p>当前出口为 {status.proxy || "直连"}。使用 Docker Compose 启动，或将后端环境变量 <code>SHT_CLASH_BIN</code> 设为 Mihomo 可执行文件路径后重启。</p>
      </section>
    );
  }
  if (!status && busy) return <p className="text-xs text-muted-fg">正在连接 GoClashCore…</p>;
  if (!status) {
    return (
      <form className="space-y-3 rounded-2xl border border-border bg-muted/35 p-4 text-xs" onSubmit={(event) => {
        event.preventDefault();
        void request();
      }}>
        <h3 className="flex items-center gap-2 font-semibold text-foreground"><Network className="size-4 text-sky-500" />解锁 GoClashCore</h3>
        <p className="leading-5 text-muted-fg">输入 SHT_CLASH_TOKEN，或在部署目录运行以下命令读取自动生成的密钥。</p>
        <code className="block break-all rounded-lg bg-background p-2">docker compose exec board cat /app/data/clash/admin-token</code>
        <div className="flex gap-2">
          <input className={field} aria-label="管理密钥" placeholder="管理密钥" type="password" autoComplete="off" required value={token} onChange={(event) => setToken(event.target.value)} />
          <button className={primary} type="submit">解锁</button>
        </div>
        {error && <p role="alert" className="text-rose-400">{error}</p>}
      </form>
    );
  }

  const count = status.nodes.length - 2;
  return (
    <div className="space-y-3 text-xs">
      <section className="flex items-center justify-between gap-2 rounded-2xl border border-border bg-muted/35 p-4">
        <div className="min-w-0">
          <div className="flex items-center gap-2 text-muted-fg"><Network className="size-4 text-sky-500" />GoClashCore · Mihomo</div>
          <h3 className="mt-1 break-all text-sm font-semibold text-foreground">{label(status.selected)}</h3>
          <p className="mt-1 text-[11px] text-muted-fg">同步、正文与图片共用此出口，点击节点立即生效。</p>
        </div>
        <button type="button" className={button} disabled={busy} onClick={() => void request()} aria-label="刷新节点">
          <RefreshCw className={`size-3.5 ${busy ? "animate-spin" : ""}`} />
        </button>
      </section>
      {error && <p role="alert" className="break-words text-rose-400">{error}</p>}
      {message && <p role="status" className="break-words text-sky-500">{message}</p>}
      <details open={!count} className="rounded-2xl border border-border bg-muted/25 p-3">
        <summary className="cursor-pointer font-medium text-foreground">导入 Clash 配置{count > 0 && "（替换现有节点）"}</summary>
        <div className="mt-3 space-y-2">
          <div className="flex gap-4">
            {["订阅地址", "YAML 文件或文本"].map((title, index) => (
              <button key={title} type="button" className={byURL === (index === 0) ? "text-sky-500" : "text-muted-fg"} onClick={() => setByURL(index === 0)}>{title}</button>
            ))}
          </div>
          {byURL ? (
            <input className={field} type="password" aria-label="HTTPS 订阅地址" autoComplete="off" placeholder="https://…" value={subscription} onChange={(event) => setSubscription(event.target.value)} />
          ) : (
            <>
              <input className="w-full text-muted-fg" aria-label="选择 YAML 文件" type="file" accept=".yaml,.yml,.json" onChange={async (event) => {
                const file = event.target.files?.[0];
                if (!file) return;
                if (file.size > 2 * 1024 * 1024) {
                  setContent("");
                  setError("文件不能超过 2 MiB");
                  return;
                }
                setContent(await file.text());
              }} />
              <textarea className={`${field} font-mono`} aria-label="Clash YAML" placeholder="proxies: …" rows={4} spellCheck={false} value={content} onChange={(event) => setContent(event.target.value)} />
            </>
          )}
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] leading-4 text-muted-fg">{byURL && "后端直连下载一次，不保存订阅地址。"}只读取 proxies，最多 2 MiB。原节点消失时阻止出站。</p>
            <button type="button" disabled={busy || !(byURL ? subscription : content).trim()} className={primary} onClick={() => void request(byURL ? { action: "import", url: subscription.trim() } : { action: "import", content })}>
              <Upload className="size-3.5" />导入节点
            </button>
          </div>
        </div>
      </details>
      <div className="flex items-center gap-2">
        <span className="shrink-0 font-medium text-foreground">可选节点 · {count}</span>
        {count > 0 && <input type="search" className={field} placeholder="搜索节点" aria-label="搜索节点" value={filter} onChange={(event) => setFilter(event.target.value)} />}
      </div>
      <div className="space-y-1.5">
        {status.nodes.filter((name) => label(name).toLowerCase().includes(filter.trim().toLowerCase())).map((name) => (
          <div key={name} className={`flex items-center rounded-xl border ${name === status.selected ? "border-sky-500/40 bg-sky-500/10 text-sky-500" : "border-border text-foreground hover:bg-muted/40"}`}>
            <button type="button" className="flex min-w-0 flex-1 items-center gap-2 p-3 text-left" disabled={busy || status.selected === name} aria-pressed={status.selected === name} onClick={() => void request({ action: "select", name })}>
              <Check className={`size-3.5 shrink-0 ${status.selected === name ? "" : "invisible"}`} />
              <span className="break-all">{label(name)}</span>
            </button>
            {name !== "REJECT" && (
              <button type="button" className="flex shrink-0 items-center gap-1 p-3 text-[11px] text-muted-fg hover:text-sky-500" disabled={busy} title="通过该出口测试 www.gstatic.com" onClick={() => void request({ action: "delay", name })}>
                <Gauge className="size-3.5" />{typeof delays[name] === "number" ? `${delays[name]} ms` : "测速"}
              </button>
            )}
          </div>
        ))}
      </div>
      {count > 0 && (
        <button type="button" className="p-1 text-muted-fg hover:text-rose-400" disabled={busy} onClick={() => {
          if (window.confirm("清空所有导入的节点并阻止后端出站？")) void request({ action: "clear" });
        }}>清空节点</button>
      )}
    </div>
  );
}
