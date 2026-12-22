/**
 * 手机运行脉冲定时回传（零快捷指令 · 免 MITM · 跨 Loon / QX）
 *
 * 读取 shared/shim.js reportPulse() 写入本机存储的最近 24 条脚本运行状态，
 * 严格按白名单仅提取 {id, st, ts}（绝不外传 msg/昵称/Cookie/内网探针），
 * 仅在检测到新时间戳（或强制手动触发）时 POST 到私有 GitHub 仓库的专用 Issue 评论。
 */
// === SHIM:BEGIN (single source: shared/shim.js — do not hand-edit inlined copies) ===
function createEnv(name) {
  const g = globalThis;
  const isLoon = g.$loon !== undefined, isSurge = g.$httpClient !== undefined && !isLoon;
  const isQX = !isLoon && !isSurge && g.$task !== undefined;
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

  const get = (key) => isQX ? $prefs.valueForKey(key) : (isLoon || isSurge) ? $persistentStore.read(key) : (key in memStore ? memStore[key] : process.env[key]);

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
      const out = JSON.stringify(Object.fromEntries(Object.entries(data).sort((a, b) => (b[1]?.ts || 0) - (a[1]?.ts || 0)).slice(0, 24)));
      if (out.length <= 4096) set(k, out);
    } catch {}
  };

  const caps = {
    canReadConfig: Boolean(isLoon && g.$config && typeof g.$config.getConfig === "function"),
    canSwitchMode: Boolean((isLoon && g.$config && typeof g.$config.setRunningModel === "function") || (isQX && g.$configuration && typeof g.$configuration.sendMessage === "function")),
    canWritePolicy: Boolean(isLoon && g.$config && typeof g.$config.setSelectPolicy === "function"),
  };

  const done = (val = {}) => typeof g.$done === "function" ? g.$done(val) : console.log(`[DONE:${name}]`, typeof val === "string" ? val : JSON.stringify(val));
  return { name, platform, isQX, isLoon, isSurge, isNode, caps, get, set, arg, http, notify, reportPulse, done };
}

function installQXBridge(name) {
  const env = createEnv(name), g = globalThis;
  if (!env.isQX) {
    g.$prefs = { valueForKey: (k) => env.get(k), setValueForKey: (v, k) => env.set(k, v) };
    g.$notify = (t, s = "", b = "", attach) => env.notify(t, s, b, attach);
    g.$task = { fetch: (req) => env.http(req).then((r) => ({ status: r.status, statusCode: r.status, headers: r.headers, body: r.body }), (err) => Promise.reject({ error: err?.message || String(err) })) };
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

  async function main() {
    const repo = String(env.arg("Repo", "") || env.get("pulse_uploader_repo") || "").trim();
    const issue = Number(env.arg("Issue", "") || env.get("pulse_uploader_issue") || 1);
    const token = String(env.arg("Token", "") || env.get("pulse_uploader_token") || "").trim();
    const watch = String(env.arg("WatchAssets", "") || env.get("pulse_uploader_watch") || "").trim();
    const force = boolArg("ForceUpload", false);
    const notifyOk = boolArg("NotifyOnSuccess", false);
    const isManual = String(globalThis.$script?.type || "").toLowerCase() === "generic";

    if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
      const msg = "未配置有效私有仓 Repo（格式 owner/repo）";
      env.notify("运行脉冲回传", "配置缺失", msg);
      return env.done({ title: "运行脉冲回传", content: msg });
    }
    if (!Number.isInteger(issue) || issue <= 0) {
      const msg = "Issue 编号必须为正整数";
      env.notify("运行脉冲回传", "配置缺失", msg);
      return env.done({ title: "运行脉冲回传", content: msg });
    }
    if (!token) {
      const msg = "未填写最小权限 GitHub PAT（仅授权私有单仓 Issues 写）";
      env.notify("运行脉冲回传", "配置缺失", msg);
      return env.done({ title: "运行脉冲回传", content: msg });
    }

    const items = readMinimalItems(watch);
    if (!items.length) {
      const msg = "本机暂无可上报脉冲（请确认插件已开「持久化存储」且至少有 1 个签到跑过）";
      if (isManual) env.notify("运行脉冲回传", "暂无数据", msg);
      return env.done({ title: "运行脉冲回传", content: msg });
    }

    const sig = items.map((x) => `${x.id}:${x.st}:${x.ts}`).join("|");
    const lastSig = String(env.get(LAST_SIG_KEY) || "");
    if (!force && !isManual && sig === lastSig) {
      return env.done({ title: "运行脉冲回传", content: `无新脉冲变化（${items.length} 条），已跳过重复上传` });
    }

    const payload = {
      ok: true,
      schema: 1,
      ts: Date.now(),
      total: items.length,
      okCount: items.filter((x) => x.st === "ok").length,
      failCount: items.filter((x) => x.st !== "ok").length,
      items,
    };

    const url = `https://api.github.com/repos/${repo}/issues/${issue}/comments`;
    const resp = await env.http({
      method: "POST",
      url,
      timeout: 15000,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "Content-Type": "application/json",
        "User-Agent": "ios-pc-pulse-uploader/1.0",
      },
      body: JSON.stringify({ body: JSON.stringify(payload) }),
    });

    if (resp.status >= 200 && resp.status < 300) {
      env.set(LAST_SIG_KEY, sig);
      const summary = `已上传 ${items.length} 条最小脉冲（ok=${payload.okCount}, 非ok=${payload.failCount}）`;
      if (notifyOk || isManual) env.notify("运行脉冲回传", "上传成功", summary);
      return env.done({ title: "运行脉冲回传", content: summary });
    }

    const errMsg = `GitHub API HTTP ${resp.status}（请核对单仓 Issues 写 PAT 与私有仓名）`;
    env.notify("运行脉冲回传", "上传失败", errMsg);
    return env.done({ title: "运行脉冲回传", content: errMsg });
  }

  main().catch((err) => {
    const m = String((err && err.message) || err).slice(0, 120);
    env.notify("运行脉冲回传", "运行异常", m);
    env.done({ title: "运行脉冲回传", content: m });
  });
})();
