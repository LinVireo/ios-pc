/**
 * ChatGPT 节点可用性三项检测（Loon generic + Quantumult X event-interaction 双端共用）
 * 探测来源：chatgpt.com/cdn-cgi/trace、chatgpt.com/、chatgpt.com/api/auth/session、api.openai.com/v1/models
 * 逻辑参考：zhiaon/Modules (chatgpt-status-panel.js v1.3.0)，适配 Loon/QX 原生节点长按检测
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

const env = createEnv("ChatGPTCheck");

const COUNTRY = {
  US: "美国", JP: "日本", SG: "新加坡", TW: "台湾", KR: "韩国", HK: "香港",
  GB: "英国", DE: "德国", FR: "法国", NL: "荷兰", CA: "加拿大", AU: "澳大利亚",
  IN: "印度", ID: "印尼", MY: "马来西亚", TH: "泰国", VN: "越南", PH: "菲律宾",
  BR: "巴西", AR: "阿根廷", TR: "土耳其", AE: "阿联酋", RU: "俄罗斯", CN: "中国",
  MO: "澳门", SE: "瑞典", CH: "瑞士", IT: "意大利", ES: "西班牙", PL: "波兰",
};

function maskIp(ip) {
  if (!ip) return "未知";
  if (ip.includes(":")) {
    const p = ip.split(":").filter(Boolean);
    return p.length >= 3 ? `${p.slice(0, 3).join(":")}:*` : ip;
  }
  const p = ip.split(".");
  return p.length === 4 ? `${p[0]}.${p[1]}.${p[2]}.*` : ip;
}

function parseTrace(body) {
  const out = {};
  for (const line of String(body || "").split("\n")) {
    const i = line.indexOf("=");
    if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

async function probe(url, policy) {
  const t0 = Date.now();
  const req = {
    url,
    method: "GET",
    timeout: 6000,
    headers: { "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15" },
  };
  if (env.isQX && policy) req.opts = { policy };
  if (env.isLoon && policy) req.node = policy;
  try {
    const r = await env.http(req);
    return { ok: true, status: Number(r.status || 0), body: r.body || "", ms: Date.now() - t0 };
  } catch (e) {
    return { ok: false, status: 0, body: "", ms: Date.now() - t0, err: e?.error || e?.message || String(e) };
  }
}

function probeDnsLoon(domain) {
  const g = globalThis;
  if (!env.isLoon || !g.$dns || typeof g.$dns.query !== "function") return Promise.resolve(null);
  return new Promise((resolve) => {
    const t0 = Date.now();
    try {
      g.$dns.query({ domain, timeout: 3000 }, (err, res) => {
        const ms = Date.now() - t0;
        if (err || !res) return resolve({ ok: false, ms, text: `❌ ${err?.code || "ERR"} (${ms}ms)` });
        const answers = Array.isArray(res.answers) ? res.answers : [];
        const ip = (answers.find((a) => a && a.type === "A") || answers.find((a) => a && a.type === "AAAA") || {}).value || "";
        if (!ip) return resolve({ ok: false, ms, text: `⚠️ 无 A/AAAA (${ms}ms)` });
        const isFake = /^198\.(18|19)\./.test(ip);
        let asnStr = "";
        if (!isFake && g.$utils && typeof g.$utils.ipasn === "function") {
          try {
            const asn = g.$utils.ipasn(ip);
            if (asn) asnStr = ` · AS${String(asn).replace(/^AS/i, "")}`;
          } catch (_e) {}
        }
        const tag = res.fromCache ? "缓存" : `${ms}ms`;
        resolve({ ok: true, ms, text: `${isFake ? "Fake-IP " : ""}${ip}${asnStr} (${tag})` });
      });
    } catch (_e) {
      resolve(null);
    }
  });
}

async function run() {
  const g = globalThis;
  const rawParam = g.$environment?.params;
  const policy = (typeof rawParam === "string" ? rawParam : rawParam?.node)
    || (typeof g.$argument === "string" ? g.$argument : "") || "";

  const [traceR, webR, sessR, apiR, dnsR] = await Promise.all([
    probe("https://chatgpt.com/cdn-cgi/trace", policy),
    probe("https://chatgpt.com/", policy),
    probe("https://chatgpt.com/api/auth/session", policy),
    probe("https://api.openai.com/v1/models", policy),
    probeDnsLoon("chatgpt.com"),
  ]);

  const trace = traceR.ok ? parseTrace(traceR.body) : {};
  const locCode = trace.loc || "";
  const locName = locCode ? `${COUNTRY[locCode] || locCode} (${locCode})` : "未知地区";
  const colo = trace.colo || "-";
  const ip = maskIp(trace.ip || "");

  const webOk = webR.ok && webR.status >= 200 && webR.status < 400;
  const sessOk = sessR.ok && sessR.status === 200;
  const sessBlocked = sessR.ok && (sessR.status === 403 || sessR.status === 451);
  const apiOk = apiR.ok && (apiR.status === 200 || apiR.status === 401);

  let state = "连不上";
  let color = "#8E8E93";
  let icon = "xmark.octagon.fill";
  let tip = "建议切换可用出口节点后重试";

  if (sessBlocked || (webR.ok && webR.status === 403)) {
    state = "地区/风控受限 (403)";
    color = "#FF3B30";
    icon = "exclamationmark.triangle.fill";
    tip = "当前节点被 Cloudflare/OpenAI 拦截，建议换美/日/新/台原生节点";
  } else if (webOk && sessOk) {
    state = "完整可用";
    color = "#34C759";
    icon = "checkmark.circle.fill";
    tip = apiOk ? "网页端、App 会话与 API 均通畅" : "网页与会话正常，API 接口波动";
  } else if (webOk || apiOk) {
    state = "部分可用";
    color = "#FF9500";
    icon = "exclamationmark.circle.fill";
    tip = "网页或 API 仅部分连通，登录可能触发挑战";
  }

  if (!webOk && !sessOk && !apiOk && dnsR && !dnsR.ok) {
    tip = "本机 DNS 解析异常，优先排查 DNS/HostMap 配置而非仅换节点";
  }

  const fmt = (r, ok) => (r.ok ? `${ok ? "✅" : "⚠️"} HTTP ${r.status} (${r.ms}ms)` : `❌ 超时/失败 (${r.ms}ms)`);
  const lines = [
    `状态: ${state}`,
    `出口: ${locName} · CF-${colo} · ${ip}`,
    ...(dnsR ? [`DNS : ${dnsR.text}`] : []),
    `网页: ${fmt(webR, webOk)}`,
    `会话: ${fmt(sessR, sessOk)}`,
    `接口: ${fmt(apiR, apiOk)}`,
    `建议: ${tip}`,
  ];
  const title = policy ? `ChatGPT 检测 · ${policy}` : "ChatGPT 可用性检测";
  if (env.isQX) {
    return env.done({ title, content: lines.join("\n") });
  }
  return env.done({ title, content: lines.join("\n"), icon, "icon-color": color });
}

run();
