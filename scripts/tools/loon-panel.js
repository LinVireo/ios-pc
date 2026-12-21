/**
 * 随身本地控制面 & 动态快捷指令菜单（http://loon.panel/）
 * Loon request-script（免 MITM）+ Quantumult X script-echo-response / [http_backend] 双端共用
 *
 * 路由（全本地内存响应，零外网流量、零密钥）：
 *   - GET /                 -> 自适应浅/深色大按钮 HTML 控制台（Safari 可「添加到主屏幕」）
 *   - GET /menu.json        -> 动态 JSON 菜单字典（供 iOS 18 控制中心 5 行万能快捷指令实时拉取）
 *   - GET /api/status       -> 当前平台、运行模式与 Wi-Fi SSID 状态 JSON
 *   - GET /api/mode/<mode>  -> 后台静默切换运行模式（direct | filter | proxy，不切 App 前台）
 *
 * 安全边界：
 *   - 仅开放白名单模式切换，无任意执行入口；
 *   - 显式拦截第三方网页 Origin 跨域请求（403），防止恶意网页 CSRF 篡改运行模式。
 */
// === SHIM:BEGIN (single source: shared/shim.js — do not hand-edit inlined copies) ===
function createEnv(name) {
  const g = globalThis;
  const isLoon = g.$loon !== undefined;
  const isSurge = g.$httpClient !== undefined && !isLoon;
  const isQX = !isLoon && !isSurge && g.$task !== undefined;
  const isNode = g.process !== undefined && !!g.process.versions?.node && !isQX && !isLoon && !isSurge;
  let platform = "Unknown";
  if (isLoon) platform = "Loon";
  else if (isQX) platform = "QX";
  else if (isSurge) platform = "Surge";
  else if (isNode) platform = "Node";
  const memStore = Object.create(null);

  const safeDecode = (s) => {
    try { return decodeURIComponent(s.replace(/\+/g, " ")); } catch { return s; }
  };

  const parseArgs = () => {
    const rawArg = g.$argument;
    if (rawArg === undefined || rawArg === null || rawArg === "") return {};
    if (typeof rawArg === "object") return rawArg;
    const raw = String(rawArg).trim();
    if (raw.startsWith("{")) {
      try { return JSON.parse(raw); } catch { return {}; }
    }
    const out = {};
    for (const part of raw.split("&")) {
      const idx = part.indexOf("=");
      if (idx > 0) out[safeDecode(part.slice(0, idx))] = safeDecode(part.slice(idx + 1));
    }
    return out;
  };
  const args = parseArgs();

  const get = (key) => {
    if (isQX) return $prefs.valueForKey(key);
    if (isLoon || isSurge) return $persistentStore.read(key);
    return key in memStore ? memStore[key] : process.env[key];
  };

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

  // 参数降级链: Loon $argument -> KV/BoxJs 持久化 -> Node env -> 默认值
  const arg = (key, fallback = "") => {
    if (args[key] !== undefined && args[key] !== null && args[key] !== "") return args[key];
    const stored = get(key);
    if (stored !== undefined && stored !== null && stored !== "") return stored;
    return fallback;
  };

  // timeout 统一使用毫秒（默认 10000ms）；内部按平台换算：Loon(毫秒，官方文档 §7.2)、Surge(秒)、QX(毫秒)、Node AbortSignal
  const http = (opts) => {
    const base = typeof opts === "string" ? { url: opts, method: "GET" } : { method: "GET", ...opts };
    const method = String(base.method || "GET").toUpperCase();
    const timeoutMs = Number(base.timeout) > 0 ? Number(base.timeout) : 10000;
    const headers = { ...(base.headers || {}) };
    let body = base.body;
    if (body !== undefined && body !== null && typeof body === "object" && !(body instanceof Uint8Array)) {
      body = JSON.stringify(body);
      if (!Object.keys(headers).some((k) => k.toLowerCase() === "content-type")) {
        headers["Content-Type"] = "application/json";
      }
    }
    if (isQX) {
      // 官方 sample.conf L362 / sample-task.js：QX 默认 HTTP 超时 10s 且无公开单次 timeout 字段，
      // 此处保留 timeout 字段透传并以 JS 侧 setTimeout 兜底防止无限挂起；
      // 注意：iOS JSC 下可能无 clearTimeout（见 bili-checkin.js 实锤），必须做 typeof 守卫，
      // 且用 settled 锁避免超时后底层晚到 reject 引发 UnhandledPromiseRejection。
      const qxReq = { url: base.url, method, headers, timeout: timeoutMs };
      if (body !== undefined && body !== null && method !== "GET" && method !== "HEAD") qxReq.body = body;
      if (base.opts) qxReq.opts = base.opts;
      return new Promise((resolve, reject) => {
        let settled = false;
        let timerId = null;
        const clear = () => {
          if (timerId !== null && typeof clearTimeout === "function") {
            try { clearTimeout(timerId); } catch {}
            timerId = null;
          }
        };
        if (typeof setTimeout === "function") {
          timerId = setTimeout(() => {
            if (settled) return;
            settled = true;
            reject(new Error(`QX fetch timeout after ${timeoutMs}ms`));
          }, timeoutMs);
        }
        $task.fetch(qxReq).then(
          (r) => {
            if (settled) return;
            settled = true;
            clear();
            resolve({ status: r.statusCode ?? r.status ?? 0, headers: r.headers || {}, body: r.body || "" });
          },
          (e) => {
            if (settled) return;
            settled = true;
            clear();
            reject(e);
          }
        );
      });
    }
    if (isLoon || isSurge) {
      const fn = $httpClient[method.toLowerCase()];
      if (typeof fn !== "function") {
        return Promise.reject(new Error(`Unsupported HTTP method on ${platform}: ${method}`));
      }
      const req = {
        url: base.url,
        headers,
        timeout: isLoon ? timeoutMs : Math.max(1, Math.ceil(timeoutMs / 1000)),
      };
      if (body !== undefined && body !== null && method !== "GET" && method !== "HEAD") req.body = body;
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
        fn.call($httpClient, req, (err, resp, respBody) => {
          if (err) reject(err);
          else resolve({ status: resp?.status ?? resp?.statusCode ?? 0, headers: resp?.headers || {}, body: respBody ?? resp?.body ?? "" });
        });
      });
    }
    if (isNode && typeof fetch === "function") {
      const init = {
        method,
        headers,
        body: method === "GET" || method === "HEAD" ? undefined : body,
        signal: typeof AbortSignal !== "undefined" && AbortSignal.timeout ? AbortSignal.timeout(timeoutMs) : undefined,
      };
      return fetch(base.url, init)
        .then(async (r) => ({ status: r.status, headers: Object.fromEntries(r.headers.entries()), body: await r.text() }));
    }
    return Promise.reject(new Error(`Unsupported runtime: ${platform}`));
  };

  const notify = (title, subtitle = "", body = "", attach) => {
    if (isQX) {
      if (attach && typeof attach === "object") {
        const opt = {};
        for (const [k, v] of Object.entries(attach)) {
          if (v === undefined || v === null || v === "") continue;
          if (k === "openUrl") opt["open-url"] = v;
          else if (k === "mediaUrl") opt["media-url"] = v;
          else if (k === "clipboard") opt["update-pasteboard"] = v;
          else opt[k] = v;
        }
        $notify(title, subtitle, body, Object.keys(opt).length ? opt : undefined);
      } else if (attach) {
        $notify(title, subtitle, body, attach);
      } else {
        $notify(title, subtitle, body);
      }
    } else if (isLoon || isSurge) {
      if (attach && typeof attach === "object") {
        const media = attach["media-url"] || attach.mediaUrl;
        const open = attach["open-url"] || attach.openUrl;
        const clip = attach.clipboard || attach["update-pasteboard"];
        const opt = {};
        if (media) opt.mediaUrl = media;
        if (open) opt.openUrl = open;
        if (clip) opt.clipboard = clip;
        $notification.post(title, subtitle, body, Object.keys(opt).length ? opt : undefined);
      } else {
        $notification.post(title, subtitle, body);
      }
    } else {
      console.log(`[NOTIFY:${name}] ${[title, subtitle, body].filter(Boolean).join(" | ")}`);
    }
  };

  const done = (val = {}) => {
    if (typeof g.$done === "function") g.$done(val);
    else console.log(`[DONE:${name}]`, typeof val === "string" ? val : JSON.stringify(val));
  };

  return { name, platform, isQX, isLoon, isSurge, isNode, get, set, arg, http, notify, done };
}

function installQXBridge(name) {
  const env = createEnv(name);
  const g = globalThis;
  if (!env.isQX) {
    g.$prefs = {
      valueForKey: (k) => env.get(k),
      setValueForKey: (v, k) => env.set(k, v),
    };
    g.$notify = (t, s = "", b = "", attach) => env.notify(t, s, b, attach);
    g.$task = {
      fetch: (req) => env.http(req).then(
        (r) => ({ status: r.status, statusCode: r.status, headers: r.headers, body: r.body }),
        (err) => Promise.reject({ error: err?.message || String(err) })
      ),
    };
  }
  return env;
}
// === SHIM:END ===

const env = createEnv("LoonPanel");

const MODE_MAP = {
  direct: { loon: 0, qx: "all_direct", name: "全局直连" },
  filter: { loon: 1, qx: "filter", name: "自动分流" },
  proxy: { loon: 2, qx: "all_proxy", name: "全局代理" },
};
const LOON_MODE_NAMES = { 0: "全局直连", 1: "自动分流", 2: "全局代理" };

function isAllowedOrigin(origin) {
  if (!origin) return true;
  return /^http:\/\/(?:loon\.panel|(?:127\.0\.0\.1|localhost):9999)$/i.test(origin);
}

function escapeHtml(s) {
  return String(s ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function getHeader(headers, name) {
  if (!headers || typeof headers !== "object") return "";
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (String(k).toLowerCase() === target) return String(v ?? "").trim();
  }
  return "";
}

function parsePath(rawUrl, rawPath) {
  if (typeof rawPath === "string" && rawPath.startsWith("/")) {
    return rawPath.split("?")[0].split("#")[0];
  }
  const m = String(rawUrl || "").match(/^https?:\/\/[^/?#]+(\/[^?#]*)?/i);
  return (m && m[1]) ? m[1] : "/";
}

function parseCustomLinks(raw) {
  const out = [];
  if (!raw) return out;
  for (const seg of String(raw).split(/[\n;]+/)) {
    const s = seg.trim();
    if (!s) continue;
    const sep = s.indexOf("|");
    if (sep <= 0) continue;
    const label = s.slice(0, sep).trim();
    const url = s.slice(sep + 1).trim();
    if (!label || !/^(?:https?|loon|quantumult-x|shortcuts):\/\/\S+$/i.test(url)) continue;
    out.push({ label, url });
    if (out.length >= 8) break;
  }
  return out;
}

function buildMenuDict(customLinks) {
  const menu = {
    "🚀 自动分流 (默认)": "loon://flowmodel=filter",
    "💳 全局直连 (银行/刷卡)": "loon://flowmodel=direct",
    "🛡️ 临时断 VPN (过活体检测)": "loon://off",
    "🌐 全局代理": "loon://flowmodel=proxy",
    "🔄 更新全部订阅与插件": "loon://update?sub=all",
    "🎛️ 打开本地大按钮控制台": "http://loon.panel/",
  };
  for (const item of customLinks) {
    if (!Object.prototype.hasOwnProperty.call(menu, item.label)) {
      menu[item.label] = item.url;
    }
  }
  return menu;
}

function readLoonSnapshot() {
  const cfg = globalThis.$config;
  if (!env.isLoon || !cfg || typeof cfg.getConfig !== "function") {
    return { available: false, mode: -1, modeName: "未知", ssid: "" };
  }
  try {
    const obj = JSON.parse(cfg.getConfig() || "{}");
    const mode = typeof obj.running_model === "number" ? obj.running_model : -1;
    return {
      available: true,
      mode,
      modeName: LOON_MODE_NAMES[mode] || "未知",
      ssid: typeof obj.ssid === "string" ? obj.ssid.trim() : "",
    };
  } catch (_e) {
    return { available: false, mode: -1, modeName: "读取受限", ssid: "" };
  }
}

async function switchMode(modeKey) {
  const spec = MODE_MAP[modeKey];
  if (!spec) {
    return { status: 400, payload: { ok: false, message: `未知模式: ${modeKey}` } };
  }

  if (env.isLoon) {
    const cfg = globalThis.$config;
    if (!cfg || typeof cfg.setRunningModel !== "function") {
      return {
        status: 200,
        payload: {
          ok: false,
          platform: "loon",
          mode: modeKey,
          message: "未开启 Loon 配置权限，请到插件权限开启「访问 Loon 配置」或改用 loon:// 按钮",
        },
      };
    }
    try {
      const accepted = cfg.setRunningModel(spec.loon);
      const after = readLoonSnapshot();
      const matched = after.available ? after.mode === spec.loon : Boolean(accepted);
      return {
        status: 200,
        payload: {
          ok: Boolean(accepted && matched),
          platform: "loon",
          mode: modeKey,
          modeName: spec.name,
          currentMode: after.modeName,
          message: accepted && matched
            ? `已静默切换为：${spec.name}`
            : `切换未生效（当前仍为 ${after.modeName}），请检查插件「访问 Loon 配置」权限`,
        },
      };
    } catch (e) {
      return {
        status: 200,
        payload: { ok: false, platform: "loon", mode: modeKey, message: String(e?.message || e) },
      };
    }
  }

  if (env.isQX) {
    const confApi = globalThis.$configuration;
    if (confApi && typeof confApi.sendMessage === "function") {
      try {
        const res = await confApi.sendMessage({
          action: "set_running_mode",
          content: { running_mode: spec.qx },
        });
        const ok = !res || res.ret !== false;
        return {
          status: 200,
          payload: {
            ok,
            platform: "qx",
            mode: modeKey,
            modeName: spec.name,
            message: ok ? `QX 已静默切换为：${spec.name}` : "QX 模式切换返回失败",
          },
        };
      } catch (e) {
        return {
          status: 200,
          payload: { ok: false, platform: "qx", mode: modeKey, message: String(e?.message || e) },
        };
      }
    }
    return {
      status: 200,
      payload: {
        ok: false,
        platform: "qx",
        mode: modeKey,
        message: "QX 静默切模式需将本脚本挂载至 [http_backend] (127.0.0.1:9999)",
      },
    };
  }

  return {
    status: 200,
    payload: { ok: true, platform: env.platform, mode: modeKey, modeName: spec.name, message: `Mock 切换为 ${spec.name}` },
  };
}

function buildHtml(snap, customLinks) {
  const netLabel = snap.available
    ? `${snap.modeName}${snap.ssid ? ` · Wi-Fi: ${snap.ssid}` : " · 蜂窝/无SSID"}`
    : `${env.platform.toUpperCase()} 本地控制面`;

  const customHtml = customLinks.length
    ? `<div class="sec">自定义快捷入口</div><div class="grid">${customLinks
        .map(
          (it) =>
            `<a class="btn ghost" href="${escapeHtml(it.url)}"><span>${escapeHtml(it.label)}</span></a>`
        )
        .join("")}</div>`
    : "";

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="Loon 控制台">
<title>随身代理控制台</title>
<style>
:root{color-scheme:light dark;--bg:#f5f5f7;--card:#fff;--fg:#1d1d1f;--muted:#6e6e73;--accent:#007aff;--ok:#34c759;--warn:#ff9500;--bad:#ff3b30;--bd:rgba(60,60,67,.14)}
@media(prefers-color-scheme:dark){:root{--bg:#000;--card:#1c1c1e;--fg:#f5f5f7;--muted:#98989d;--bd:rgba(255,255,255,.14)}}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
body{margin:0;padding:20px 16px 36px;font-family:-apple-system,BlinkMacSystemFont,sans-serif;background:var(--bg);color:var(--fg)}
.wrap{max-width:520px;margin:0 auto}
.head{background:var(--card);border:1px solid var(--bd);border-radius:18px;padding:16px 18px;margin-bottom:14px}
.head h1{margin:0 0 6px;font-size:20px;letter-spacing:-.2px}
.meta{font-size:13px;color:var(--muted)}
.sec{font-size:12px;font-weight:600;color:var(--muted);margin:14px 4px 8px;text-transform:uppercase}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.btn{display:flex;flex-direction:column;justify-content:center;align-items:flex-start;gap:3px;min-height:66px;padding:12px 14px;border-radius:15px;border:1px solid var(--bd);background:var(--card);color:var(--fg);text-decoration:none;font-size:15px;font-weight:600;cursor:pointer;text-align:left;width:100%}
.btn small{font-size:11px;font-weight:400;color:var(--muted)}
.btn:active{transform:scale(.98);opacity:.85}
.btn.ok{border-color:rgba(52,199,89,.45)}
.btn.warn{border-color:rgba(255,149,0,.45)}
.btn.bad{border-color:rgba(255,59,48,.45)}
.toast{position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:#1c1c1e;color:#fff;padding:10px 16px;border-radius:999px;font-size:13px;opacity:0;transition:opacity .2s;pointer-events:none;max-width:90%;text-align:center}
.toast.show{opacity:.95}
.foot{margin-top:18px;font-size:12px;color:var(--muted);text-align:center;line-height:1.5}
</style>
</head>
<body>
<div class="wrap">
  <div class="head">
    <h1>🎛️ 随身代理控制台</h1>
    <div class="meta" id="status">${escapeHtml(netLabel)}</div>
  </div>
  <div class="sec">后台静默切换（不弹 App 前台）</div>
  <div class="grid">
    <button class="btn ok" onclick="setMode('filter')"><span>🚀 自动分流</span><small>日常默认规则</small></button>
    <button class="btn warn" onclick="setMode('direct')"><span>💳 全局直连</span><small>银行 / 券商 / 刷卡</small></button>
    <button class="btn" onclick="setMode('proxy')"><span>🌐 全局代理</span><small>全流量走主力节点</small></button>
    <button class="btn" onclick="refreshStatus()"><span>🔍 刷新状态</span><small>读取当前运行模式</small></button>
  </div>
  <div class="sec">Loon 原生操作（URL Scheme）</div>
  <div class="grid">
    <a class="btn bad" href="loon://off"><span>🛡️ 临时断 VPN</span><small>过活体 / VPN 检测</small></a>
    <a class="btn ok" href="loon://on"><span>⚡ 恢复开启 VPN</span><small>重新拉起隧道</small></a>
    <a class="btn" href="loon://update?sub=all"><span>🔄 更新全部资源</span><small>同步订阅 / 规则 / 插件</small></a>
    <a class="btn" href="loon://editconfig"><span>⚙️ 编辑配置文件</span><small>快速进入 Loon 配置</small></a>
  </div>
  ${customHtml}
  <div class="foot">本地内存响应 · 零外网流量 · 免 MITM<br>Safari 可点底部「分享 → 添加到主屏幕」当原生 App 使用</div>
</div>
<div class="toast" id="toast"></div>
<script>
function showToast(msg){var t=document.getElementById('toast');t.textContent=msg;t.classList.add('show');clearTimeout(window._tt);window._tt=setTimeout(function(){t.classList.remove('show')},2400);}
async function setMode(m){try{var r=await fetch('/api/mode/'+m);var d=await r.json();showToast(d.message||('结果: '+d.ok));if(d.ok)refreshStatus();}catch(e){showToast('切换失败: '+e);}}
async function refreshStatus(){try{var r=await fetch('/api/status');var d=await r.json();document.getElementById('status').textContent=(d.modeName||d.platform)+(d.ssid?' · Wi-Fi: '+d.ssid:'');}catch(e){}}
</script>
</body>
</html>`;
}

function respond(statusCode, contentType, body) {
  const statusText = statusCode === 200 ? "OK" : statusCode === 403 ? "Forbidden" : statusCode === 404 ? "Not Found" : "Bad Request";
  const headers = {
    "Content-Type": contentType,
    "Cache-Control": "no-store, max-age=0",
  };
  if (env.isQX) {
    return env.done({
      status: `HTTP/1.1 ${statusCode} ${statusText}`,
      headers,
      body,
    });
  }
  if (env.isLoon) {
    return env.done({
      response: {
        status: statusCode,
        headers,
        body,
      },
    });
  }
  return env.done({ status: statusCode, headers, body });
}

async function main() {
  const req = typeof $request !== "undefined" && $request ? $request : { url: "http://loon.panel/", headers: {} };
  const route = parsePath(req.url, req.path);
  const origin = getHeader(req.headers, "Origin");
  const customLinks = parseCustomLinks(env.arg("CustomLinks", "") || env.get("loon_panel_custom_links") || "");

  if (route === "/menu.json") {
    return respond(200, "application/json; charset=utf-8", JSON.stringify(buildMenuDict(customLinks), null, 2));
  }

  if (route === "/api/status") {
    if (!isAllowedOrigin(origin)) {
      return respond(403, "application/json; charset=utf-8", JSON.stringify({ ok: false, message: "Forbidden Origin" }));
    }
    const snap = readLoonSnapshot();
    return respond(
      200,
      "application/json; charset=utf-8",
      JSON.stringify({ ok: true, platform: env.platform, ...snap })
    );
  }

  const modeMatch = route.match(/^\/api\/mode\/([a-z]+)\/?$/i);
  if (modeMatch) {
    if (!isAllowedOrigin(origin)) {
      return respond(403, "application/json; charset=utf-8", JSON.stringify({ ok: false, message: "Forbidden Origin" }));
    }
    const out = await switchMode(modeMatch[1].toLowerCase());
    return respond(out.status, "application/json; charset=utf-8", JSON.stringify(out.payload));
  }

  if (route === "/" || route === "/index.html" || route === "/panel" || route === "/panel/") {
    const snap = readLoonSnapshot();
    return respond(200, "text/html; charset=utf-8", buildHtml(snap, customLinks));
  }

  return respond(404, "application/json; charset=utf-8", JSON.stringify({ ok: false, message: "Not Found", route }));
}

main();
