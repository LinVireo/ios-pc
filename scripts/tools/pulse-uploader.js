/**
 * 手机运行脉冲定时回传（零快捷指令 · 免手动粘贴 · 跨 Loon / QX）
 *
 * 1) 定时 / 手动模式：读取 shared/shim.js reportPulse() 写入本机存储的最近 24 条脚本状态，
 *    严格按白名单仅提取 {id, st, ts}（绝不外传 msg/昵称/Cookie/内网探针），
 *    仅在检测到新时间戳（或手动触发）时 POST 到私有 GitHub 仓库的专用 Issue 评论。
 * 2) 一键配对模式（响应拦截电脑 Tailscale / 局域网一次性地址 http://<ip>:<port>/pair/<nonce>）：
 *    不依赖虚拟域名（彻底绕开 bypass-tun 192.0.2.0/24 黑洞）；手机 Safari 直接点开电脑配对页的
 *    绿色按钮，本脚本在响应返回浏览器前截取一次性 JSON，把 {repo, issue, token} 写入本机
 *    持久化存储并立刻试传一次，再把响应体替换为不含任何明文 PAT 的状态页。
 */
// === SHIM:BEGIN (single source: shared/shim.js — do not hand-edit inlined copies) ===
function createEnv(name) {
  const g = globalThis;
  const isLoon = g.$loon !== undefined, isSurge = g.$httpClient !== undefined && !isLoon;
  const isQX = !isLoon && !isSurge && g.$task !== undefined && !g.$task.__envBridge;
  const isNode = g.process !== undefined && !!g.process.versions?.node && !isQX && !isLoon && !isSurge;
  const platform = isLoon ? "Loon" : isQX ? "QX" : isSurge ? "Surge" : isNode ? "Node" : "Unknown";
  const memStore = Object.create(null);
  const safeDecode = (s) => { try { return decodeURIComponent(s.replace(/\+/g, " ")); } catch { return s; } };

  const args = (() => {
    const rawArg = g.$argument;
    if (rawArg == null || rawArg === "") return {};
    if (typeof rawArg === "object") return rawArg;
    const raw = String(rawArg).trim();
    if (raw.startsWith("{")) { try { return JSON.parse(raw); } catch { return {}; } }
    const out = {};
    for (const part of raw.split("&")) {
      const idx = part.indexOf("=");
      if (idx > 0) out[safeDecode(part.slice(0, idx))] = safeDecode(part.slice(idx + 1));
    }
    return out;
  })();

  const get = (key) => isQX ? $prefs.valueForKey(key) : (isLoon || isSurge) ? $persistentStore.read(key) : (key in memStore ? memStore[key] : (g.process && g.process.env ? g.process.env[key] : undefined));

  const set = (key, val) => {
    if (val == null) {
      if (isQX) return typeof $prefs.removeValueForKey === "function" ? $prefs.removeValueForKey(key) : $prefs.setValueForKey("", key);
      if (isLoon) return $persistentStore.write(undefined, key);
      if (isSurge) return $persistentStore.write("", key);
      delete memStore[key];
      return true;
    }
    const s = String(val);
    if (isQX) return $prefs.setValueForKey(s, key);
    if (isLoon || isSurge) return $persistentStore.write(s, key);
    memStore[key] = s;
    return true;
  };

  const arg = (key, fallback = "") => {
    if (args[key] != null && args[key] !== "") return args[key];
    const stored = get(key);
    return stored != null && stored !== "" ? stored : fallback;
  };

  // timeout 统一毫秒：Loon(ms)、Surge(s)、QX(ms+JS兜底)、Node(AbortSignal)
  const http = (opts) => {
    const base = typeof opts === "string" ? { url: opts, method: "GET" } : { method: "GET", ...opts };
    const method = String(base.method || "GET").toUpperCase();
    const timeoutMs = Number(base.timeout) > 0 ? Number(base.timeout) : 10000;
    const headers = { ...(base.headers || {}) };
    let body = base.body;
    if (body != null && typeof body === "object" && !(body instanceof Uint8Array)) {
      body = JSON.stringify(body);
      if (!Object.keys(headers).some((k) => k.toLowerCase() === "content-type")) headers["Content-Type"] = "application/json";
    }
    if (isQX) {
      const qxReq = { url: base.url, method, headers, timeout: timeoutMs };
      if (body != null && method !== "GET" && method !== "HEAD") qxReq.body = body;
      if (base.opts) qxReq.opts = base.opts;
      return new Promise((resolve, reject) => {
        let settled = false, tid = null;
        const clr = () => { if (tid !== null && typeof clearTimeout === "function") { try { clearTimeout(tid); } catch {} tid = null; } };
        if (typeof setTimeout === "function") tid = setTimeout(() => { if (!settled) { settled = true; reject(new Error(`QX fetch timeout after ${timeoutMs}ms`)); } }, timeoutMs);
        $task.fetch(qxReq).then(
          (r) => { if (!settled) { settled = true; clr(); resolve({ status: r.statusCode ?? r.status ?? 0, headers: r.headers || {}, body: r.body || "" }); } },
          (e) => { if (!settled) { settled = true; clr(); reject(e); } }
        );
      });
    }
    if (isLoon || isSurge) {
      const fn = $httpClient[method.toLowerCase()];
      if (typeof fn !== "function") return Promise.reject(new Error(`Unsupported HTTP method on ${platform}: ${method}`));
      const req = { url: base.url, headers, timeout: isLoon ? timeoutMs : Math.max(1, Math.ceil(timeoutMs / 1000)) };
      if (body != null && method !== "GET" && method !== "HEAD") req.body = body;
      if (base.node) req.node = base.node;
      else if (isLoon && base.opts?.policy) req.node = base.opts.policy;
      if (base.policy) req.policy = base.policy;
      if (isLoon) {
        if (typeof base["auto-cookie"] === "boolean") req["auto-cookie"] = base["auto-cookie"];
        else if (typeof base.opts?.["auto-cookie"] === "boolean") req["auto-cookie"] = base.opts["auto-cookie"];
        if (typeof base["auto-redirect"] === "boolean") req["auto-redirect"] = base["auto-redirect"];
        else if (typeof base.opts?.redirection === "boolean") req["auto-redirect"] = base.opts.redirection;
        if (typeof base["binary-mode"] === "boolean") req["binary-mode"] = base["binary-mode"];
        if (typeof base.insecure === "boolean") req.insecure = base.insecure;
        if (base.alpn) req.alpn = base.alpn;
      }
      return new Promise((resolve, reject) => {
        fn.call($httpClient, req, (err, resp, respBody) => err ? reject(err) : resolve({ status: resp?.status ?? resp?.statusCode ?? 0, headers: resp?.headers || {}, body: respBody ?? resp?.body ?? "" }));
      });
    }
    if (isNode && typeof fetch === "function") {
      return fetch(base.url, {
        method, headers, body: method === "GET" || method === "HEAD" ? undefined : body,
        signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined,
      }).then(async (r) => ({ status: r.status, headers: Object.fromEntries(r.headers.entries()), body: await r.text() }));
    }
    return Promise.reject(new Error(`Unsupported runtime: ${platform}`));
  };

  const notify = (title, subtitle = "", body = "", attach) => {
    if (isQX) {
      if (attach && typeof attach === "object") {
        const opt = {};
        for (const [k, v] of Object.entries(attach)) {
          if (v == null || v === "") continue;
          opt[k === "openUrl" ? "open-url" : k === "mediaUrl" ? "media-url" : k === "clipboard" ? "update-pasteboard" : k] = v;
        }
        $notify(title, subtitle, body, Object.keys(opt).length ? opt : undefined);
      } else $notify(title, subtitle, body, attach || undefined);
    } else if (isLoon || isSurge) {
      if (attach && typeof attach === "object") {
        const opt = {}, m = attach["media-url"] || attach.mediaUrl, o = attach["open-url"] || attach.openUrl, c = attach.clipboard || attach["update-pasteboard"];
        if (m) opt.mediaUrl = m;
        if (o) opt.openUrl = o;
        if (c) opt.clipboard = c;
        $notification.post(title, subtitle, body, Object.keys(opt).length ? opt : undefined);
      } else $notification.post(title, subtitle, body);
    } else console.log(`[NOTIFY:${name}] ${[title, subtitle, body].filter(Boolean).join(" | ")}`);
  };

  const reportPulse = (id, status, brief = "") => {
    try {
      const k = "iospc.pulse.v1";
      let data = {};
      try { data = JSON.parse(get(k) || "{}") || {}; } catch {}
      if (typeof data !== "object" || Array.isArray(data)) data = {};
      data[String(id || name || "unknown").slice(0, 32)] = {
        st: status === "warn" || status === "fail" || status === "expired" ? status : "ok",
        msg: String(brief || "").replace(/[\r\n]+/g, " ").slice(0, 64),
        ts: Date.now(),
      };
      const sorted = Object.entries(data).sort((a, b) => (b[1]?.ts || 0) - (a[1]?.ts || 0)).slice(0, 40);
      let out = JSON.stringify(Object.fromEntries(sorted));
      while (out.length > 4096 && sorted.length > 1) { sorted.pop(); out = JSON.stringify(Object.fromEntries(sorted)); }
      if (out.length <= 4096) set(k, out);
    } catch {}
  };

  const caps = {
    canReadConfig: Boolean(isLoon && g.$config && typeof g.$config.getConfig === "function"),
    canSwitchMode: Boolean((isLoon && g.$config && typeof g.$config.setRunningModel === "function") || (isQX && g.$configuration && typeof g.$configuration.sendMessage === "function")),
    canWritePolicy: Boolean(isLoon && g.$config && typeof g.$config.setSelectPolicy === "function"),
  };

  const log = (...a) => console.log(`[${name}]`, ...a);
  const done = (val = {}) => typeof g.$done === "function" ? g.$done(val) : console.log(`[DONE:${name}]`, typeof val === "string" ? val : JSON.stringify(val));
  return { name, platform, isQX, isLoon, isSurge, isNode, caps, get, set, arg, http, notify, log, reportPulse, done };
}

function installQXBridge(name) {
  const env = createEnv(name), g = globalThis;
  if (!env.isQX) {
    g.$prefs = { valueForKey: (k) => env.get(k), setValueForKey: (v, k) => env.set(k, v) };
    g.$notify = (t, s = "", b = "", attach) => env.notify(t, s, b, attach);
    g.$task = { __envBridge: true, fetch: (req) => env.http(req).then((r) => ({ status: r.status, statusCode: r.status, headers: r.headers, body: r.body }), (err) => Promise.reject({ error: err?.message || String(err) })) };
  }
  return env;
}
// === SHIM:END ===

(() => {
  const env = createEnv("PulseUploader");
  const PULSE_KEY = "iospc.pulse.v1";
  const LAST_SIG_KEY = "ios_pulse_uploader_last_sig";
  const ALLOWED_ST = new Set(["ok", "warn", "fail", "expired"]);

  function readMinimalItems(watchRaw) {
    let raw = {};
    try {
      raw = JSON.parse(env.get(PULSE_KEY) || "{}") || {};
    } catch {
      raw = {};
    }
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
    const watch = new Set(
      String(watchRaw || "")
        .split(/[\n,;]+/)
        .map((x) => x.trim())
        .filter(Boolean)
    );
    const items = [];
    for (const [id, v] of Object.entries(raw)) {
      if (!v || typeof v !== "object") continue;
      if (watch.size > 0 && !watch.has(id)) continue;
      const st = ALLOWED_ST.has(v.st) ? v.st : "warn";
      const ts = Number(v.ts) || 0;
      if (!id || ts <= 0) continue;
      items.push({ id: String(id).slice(0, 48), st, ts });
    }
    items.sort((a, b) => a.ts - b.ts || a.id.localeCompare(b.id));
    return items.slice(-24);
  }

  function boolArg(name, fallback) {
    const v = env.arg(name, "");
    if (v === "" || v === null || v === undefined) return fallback;
    if (typeof v === "boolean") return v;
    return /^(1|true|yes|on)$/i.test(String(v).trim());
  }

  function isPrivateOrTailscaleUrl(rawUrl) {
    const m = /^http:\/\/(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3}):(\d{2,5})(\/pair\/[A-Za-z0-9_-]{16,128})$/.exec(
      String(rawUrl || "").trim()
    );
    if (!m) return false;
    const o = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
    const port = Number(m[5]);
    if (o.some((x) => x < 0 || x > 255) || port < 1024 || port > 65535) return false;
    const isTailscale = o[0] === 100 && o[1] >= 64 && o[1] <= 127;
    const isLan =
      o[0] === 10 ||
      (o[0] === 192 && o[1] === 168) ||
      (o[0] === 172 && o[1] >= 16 && o[1] <= 31);
    return isTailscale || isLan;
  }

  function escHtml(s) {
    return String(s || "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  function renderHtml(title, lines, ok) {
    const color = ok ? "#16a34a" : "#dc2626";
    return (
      `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
      `<title>${escHtml(title)}</title><style>body{font-family:-apple-system,sans-serif;padding:24px;background:#0f172a;color:#e2e8f0;line-height:1.6}` +
      `.card{max-width:460px;margin:16px auto;padding:20px;border-radius:16px;background:#1e293b;border:1px solid #334155}` +
      `h1{margin:0 0 12px;font-size:20px;color:${color}}p{margin:8px 0;font-size:15px}code{background:#0f172a;padding:2px 6px;border-radius:6px}</style>` +
      `<div class="card"><h1>${escHtml(title)}</h1>${lines.map((x) => `<p>${escHtml(x)}</p>`).join("")}</div>`
    );
  }

  function finishHtml(status, title, lines, ok, isResponseHook) {
    const body = renderHtml(title, lines, ok);
    const headers = { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" };
    if (isResponseHook) {
      return env.done({ status: env.isQX ? `HTTP/1.1 ${status} OK` : status, headers, body });
    }
    return env.done({ response: { status, headers, body } });
  }

  async function uploadPulse({ repo, issue, token, watch, force, notifyOk, isManual }) {
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
      return { ok: false, stage: "config", msg: "未配置有效私有仓 Repo（格式 owner/repo）" };
    }
    if (!Number.isInteger(issue) || issue <= 0) {
      return { ok: false, stage: "config", msg: "Issue 编号必须为正整数" };
    }
    if (!token) {
      return { ok: false, stage: "config", msg: "未配置最小权限 GitHub PAT（可扫码一键配对免手动粘贴）" };
    }

    const items = readMinimalItems(watch);
    const hasRealItems = items.length > 0;
    const sendItems = hasRealItems
      ? items
      : isManual
      ? [{ id: "pulse-uploader-selfcheck", st: "ok", ts: Date.now() }]
      : [];

    console.log(
      `[PulseUploader] repo=${repo}#${issue} | token=已配置(${token.length}字符) | 本机脉冲=${items.length}条` +
        (hasRealItems ? ` [${items.map((x) => `${x.id}:${x.st}`).join(", ")}]` : isManual ? " (手动触发：附带自检心跳)" : "")
    );

    if (!sendItems.length) {
      return { ok: true, stage: "empty", msg: "凭据已就绪，但本机暂无可上报脉冲（请先跑任意一个签到脚本，明天 09:30 将自动上报）" };
    }

    const sig = sendItems.map((x) => `${x.id}:${x.st}:${x.ts}`).join("|");
    const lastSig = String(env.get(LAST_SIG_KEY) || "");
    if (!force && !isManual && sig === lastSig) {
      console.log(`[PulseUploader] 无新脉冲变化（${sendItems.length} 条），跳过重复上传`);
      return { ok: true, stage: "skip", msg: `无新脉冲变化（${sendItems.length} 条），已跳过重复上传` };
    }

    const payload = {
      ok: true,
      schema: 1,
      ts: Date.now(),
      total: sendItems.length,
      okCount: sendItems.filter((x) => x.st === "ok").length,
      failCount: sendItems.filter((x) => x.st !== "ok").length,
      items: sendItems,
    };

    const resp = await env.http({
      method: "POST",
      url: `https://api.github.com/repos/${repo}/issues/${issue}/comments`,
      timeout: 15000,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "Content-Type": "application/json",
        "User-Agent": "ios-pc-pulse-uploader/1.3",
      },
      body: JSON.stringify({ body: JSON.stringify(payload) }),
    });

    if (resp.status >= 200 && resp.status < 300) {
      if (hasRealItems) env.set(LAST_SIG_KEY, sig);
      const summary = hasRealItems
        ? `已上传 ${sendItems.length} 条最小脉冲（ok=${payload.okCount}, 非ok=${payload.failCount}）`
        : "连通性自检上传成功（本机暂无签到脉冲，已发 1 条自检心跳）";
      console.log(`[PulseUploader] ✅ HTTP ${resp.status} · ${summary}`);
      if (notifyOk || isManual) env.notify("运行脉冲回传", "上传成功", summary);
      return { ok: true, stage: "uploaded", msg: summary };
    }

    const errMsg = `GitHub API HTTP ${resp.status}（请核对单仓 Issues 写 PAT 与私有仓名）`;
    console.log(`[PulseUploader] ❌ ${errMsg}`);
    return { ok: false, stage: "http", msg: errMsg };
  }

  async function handlePairResponse(reqUrl, respBody) {
    if (!isPrivateOrTailscaleUrl(reqUrl)) {
      return finishHtml(400, "配对被安全拦截", ["仅允许从本机 Tailscale / 局域网一次性地址配对。"], false, true);
    }

    let data = null;
    try {
      data = JSON.parse(String(respBody || "{}"));
    } catch {
      data = null;
    }
    const repo = String(data?.repo || "").trim();
    const issue = Number(data?.issue || 1);
    const token = String(data?.token || "").trim();
    const watch = String(data?.watch || "").trim();
    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo) || !Number.isInteger(issue) || issue <= 0 || !token) {
      return finishHtml(400, "配对链接已失效或数据不完整", ["请让电脑重新生成一次性配对二维码后再试。"], false, true);
    }

    const okRepo = env.set("pulse_uploader_repo", repo);
    const okIssue = env.set("pulse_uploader_issue", String(issue));
    const okTok = env.set("pulse_uploader_token", token);
    if (watch) env.set("pulse_uploader_watch", watch);
    if (!okRepo || !okIssue || !okTok) {
      return finishHtml(500, "写入本机存储失败", ["请在 Loon 插件详情页开启「持久化存储」后再重新点一次。"], false, true);
    }

    const testRes = await uploadPulse({ repo, issue, token, watch, force: true, notifyOk: true, isManual: true });
    return finishHtml(
      testRes.ok ? 200 : 502,
      testRes.ok ? "✅ 一键配对成功" : "⚠️ 凭据已存，首次试传失败",
      [
        `目标仓库：${repo} #${issue}`,
        "PAT 已安全写入本机 Loon 持久化存储（页面已擦除明文）",
        `首次试传结果：${testRes.msg}`,
        "之后每天 09:30 自动上报，无需任何手动操作，可关闭本页面。",
      ],
      testRes.ok,
      true
    );
  }

  async function main() {
    const reqUrl = String(globalThis.$request?.url || "");
    if (typeof globalThis.$response !== "undefined" && reqUrl) {
      return handlePairResponse(reqUrl, globalThis.$response?.body || "");
    }

    const repo = String(env.arg("Repo", "") || env.get("pulse_uploader_repo") || "").trim();
    const issue = Number(env.arg("Issue", "") || env.get("pulse_uploader_issue") || 1);
    const token = String(env.arg("Token", "") || env.get("pulse_uploader_token") || "").trim();
    const watch = String(env.arg("WatchAssets", "") || env.get("pulse_uploader_watch") || "").trim();
    const force = boolArg("ForceUpload", false);
    const notifyOk = boolArg("NotifyOnSuccess", false);
    const scriptName = String(globalThis.$script?.name || "");
    const scriptType = String(globalThis.$script?.type || "").toLowerCase();
    const isManual = force || scriptType === "generic" || /立即上传|manual/i.test(scriptName);

    if (!repo || !token) {
      console.log(
        `[PulseUploader] ❌ 缺少本机凭据: repo=${repo || "(空)"} | issue=${issue} | token=${token ? "已配置" : "(空)"}`
      );
    }

    const res = await uploadPulse({ repo, issue, token, watch, force, notifyOk, isManual });
    if (!res.ok) {
      console.log(`[PulseUploader] 失败: ${res.msg}`);
      env.notify("运行脉冲回传", res.stage === "config" ? "配置缺失" : "上传失败", res.msg);
    } else if (res.stage === "empty" && isManual) {
      env.notify("运行脉冲回传", "暂无数据", res.msg);
    }
    return env.done({ title: "运行脉冲回传", content: res.msg });
  }

  main().catch((err) => {
    const m = String((err && err.message) || err).slice(0, 120);
    if (typeof globalThis.$response !== "undefined") {
      return finishHtml(500, "配对运行异常", [m], false, true);
    }
    env.notify("运行脉冲回传", "运行异常", m);
    env.done({ title: "运行脉冲回传", content: m });
  });
})();
