/**
 * IPPure 节点出口纯净度一键检测（Loon generic + Quantumult X event-interaction 双端共用）
 * 数据源：https://my.ippure.com/v1/info（官方公开接口）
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

const env = createEnv("IPPureCheck");

function riskLabel(score) {
  if (typeof score !== "number") return "未知";
  if (score <= 20) return `极佳 (${score})`;
  if (score <= 50) return `良好 (${score})`;
  if (score <= 75) return `偏高 (${score})`;
  return `高危 (${score})`;
}

function localMeta(ip) {
  const u = globalThis.$utils;
  if (!ip || !u) return { cc: "", asn: "", aso: "" };
  let cc = "", asn = "", aso = "";
  try {
    if (typeof u.geoip === "function") cc = String(u.geoip(ip) || "");
    if (typeof u.ipasn === "function") asn = String(u.ipasn(ip) || "").replace(/^AS/i, "");
    if (typeof u.ipaso === "function") aso = String(u.ipaso(ip) || "");
  } catch (_e) {}
  return { cc, asn, aso };
}

function queryDnsHint(domain) {
  const dns = globalThis.$dns;
  if (!dns || typeof dns.query !== "function") return Promise.resolve("");
  return new Promise((resolve) => {
    try {
      dns.query({ domain, timeout: 2500 }, (err, res) => {
        if (err || !res) return resolve(`DNS异常(${err?.code || "ERR"})`);
        const ans = Array.isArray(res.answers) ? res.answers : [];
        const ip = (ans.find((a) => a && a.type === "A") || ans.find((a) => a && a.type === "AAAA") || {}).value || "";
        if (!ip) return resolve("DNS无记录");
        const m = localMeta(ip);
        return resolve(`DNS=${ip}${m.asn ? ` (AS${m.asn})` : ""}`);
      });
    } catch (_e) {
      resolve("");
    }
  });
}

async function fallbackTraceIp(policy) {
  const req = { url: "https://1.1.1.1/cdn-cgi/trace", method: "GET", timeout: 4000 };
  if (env.isQX && policy) req.opts = { policy };
  if (env.isLoon && policy) req.node = policy;
  try {
    const r = await env.http(req);
    const out = {};
    for (const line of String(r.body || "").split("\n")) {
      const i = line.indexOf("=");
      if (i > 0) out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
    }
    return out;
  } catch (_e) {
    return null;
  }
}

async function run() {
  const g = globalThis;
  const rawParam = g.$environment?.params;
  const policy = (
    typeof rawParam === "string"
      ? rawParam
      : (rawParam && typeof rawParam === "object" ? (rawParam.node || rawParam.policy || rawParam.nodeInfo?.name || "") : "")
  ) || (typeof g.$argument === "string" ? g.$argument : "") || "";
  const req = { url: "https://my.ippure.com/v1/info", method: "GET", timeout: 8000 };
  if (env.isQX && policy) req.opts = { policy };
  if (env.isLoon && policy) req.node = policy;

  try {
    const resp = await env.http(req);
    const d = JSON.parse(resp.body || "{}");
    const offline = localMeta(d.ip);
    const loc = [d.countryCode || d.country || offline.cc, d.region, d.city].filter(Boolean).join(" · ") || "未知地区";
    const asnVal = d.asn || offline.asn || "-";
    const orgVal = d.asOrganization || offline.aso || "";
    const ipType = d.isResidential ? "住宅宽带 (Residential)" : "机房/数据中心 (DataCenter)";
    const origin = d.isBroadcast ? "广播 IP (Broadcast)" : "原生 IP (Native)";
    const lines = [
      `IP: ${d.ip || "N/A"}`,
      `地区: ${loc}`,
      `ASN: AS${asnVal} ${orgVal}`.trim(),
      `属性: ${ipType} | ${origin}`,
      `风险: ${riskLabel(d.fraudScore)}`,
    ];
    const title = policy ? `IPPure · ${policy}` : "IPPure 节点纯净度";
    if (env.isQX) {
      return env.done({ title, content: lines.join("\n") });
    }
    return env.done({ title, content: lines.join("\n"), icon: "checkmark.shield.fill", "icon-color": d.fraudScore <= 50 ? "#34C759" : "#FF9500" });
  } catch (err) {
    const msg = err?.error || err?.message || String(err);
    const trace = await fallbackTraceIp(policy);
    if (trace && trace.ip) {
      const m = localMeta(trace.ip);
      const lines = [
        `IPPure 接口暂不可用，已降级离线 ASN`,
        `IP: ${trace.ip}`,
        `地区: ${m.cc || trace.loc || "未知"} · CF-${trace.colo || "-"}`,
        `ASN: ${m.asn ? `AS${m.asn} ${m.aso}`.trim() : "本地库无记录"}`,
        `原因: ${msg}`,
      ];
      const title = policy ? `IPPure(降级) · ${policy}` : "IPPure 离线降级归属";
      if (env.isQX) return env.done({ title, content: lines.join("\n") });
      return env.done({ title, content: lines.join("\n"), icon: "info.circle.fill", "icon-color": "#FF9500" });
    }
    const dnsHint = env.isLoon ? await queryDnsHint("my.ippure.com") : "";
    const content = dnsHint ? `${msg}\n${dnsHint}` : msg;
    return env.done({ title: "IPPure 检测失败", content });
  }
}

run();
