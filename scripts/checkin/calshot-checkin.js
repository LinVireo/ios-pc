/**
 * Upstream: https://github.com/ZenmoFeiShi/Qx/blob/main/CalShot.js
 * Ported to cross-platform (Loon / Quantumult X / Node) via shared/shim.js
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
installQXBridge("CalShot");

(function () {
const ckKey = "calshot_checkin_headers";

if (globalThis.$request) {
  const headers = $request.headers;

  const auth = headers["Authorization"] || headers["authorization"] || "";

  if (!auth) {
    $done({});
  } else {
    const ckObj = {
      "User-Agent": headers["User-Agent"] || headers["user-agent"] || "Dart/3.11 (dart:io)",
      "Authorization": auth
    };

    $prefs.setValueForKey(JSON.stringify(ckObj), ckKey);

    console.log("【CalShot】请求头已安全保存（已脱敏）");

    $notify("CalShot 打卡", "请求头获取成功", "已保存，详情见日志");
    $done({});
  }
} else {
  const headersRaw = $prefs.valueForKey(ckKey);

  if (!headersRaw) {
    $notify("CalShot 打卡", "⚠️ 未获取到请求头", "请先手动打开App触发获取");
    console.log("【CalShot】未获取到请求头，无法执行打卡");
    $done();
    return;
  }

  const ckObj = JSON.parse(headersRaw);

  const request = {
    url: "https://calshotapi.sdtsdt.net/api/v1/check-ins",
    method: "POST",
    headers: {
      "User-Agent": ckObj["User-Agent"],
      "Authorization": ckObj["Authorization"],
      "Content-Type": "application/json",
      "Accept-Encoding": "gzip"
    },
    body: JSON.stringify({ "checkInType": "daily" })
  };

  $task.fetch(request).then(res => {
    console.log(`【CalShot】打卡响应：\n状态码：${res.statusCode}\n返回内容：\n${res.body}`);

    try {
      const data = JSON.parse(res.body);

      if (data.code === 0) {
        const date = data.data?.checkInDate || "";
        $notify("CalShot 打卡成功", "", `已完成 ${date} 每日打卡 +5 共建积分`);
      } else {
        $notify("CalShot 打卡提示", "", data.message || res.body);
      }
    } catch (e) {
      console.log(`【CalShot】解析失败，异常信息：${e}\n原始响应：${res.body}`);
      $notify("CalShot 打卡", "⚠️ 解析失败", "详情见日志");
    }
    $done();
  }, err => {
    console.log(`【CalShot】请求失败，错误信息：${err.error}`);
    $notify("CalShot 打卡", "⚠️ 请求失败", err.error || "");
    $done();
  });
}
})();
