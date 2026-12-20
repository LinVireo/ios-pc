/**
 * 大肥鱼 (apikey.casa · Sub2API) 自动签到（Loon / Quantumult X / 青龙 Node 三端共用）
 * 特性：
 * - 免 MITM、零验证码：邮箱+密码登录，自动持久化 access_token/refresh_token，优先静默续期减少高频登录
 * - 双账号物理隔离：支持为不同账号指定独立出口节点/策略（Loon node / QX opts.policy）与独立错峰非整点 Cron
 * - 随机抖动延迟（Jitter）：避免整点并发与固定秒数特征
 *
 * 参数降级链：
 * 1. Loon 插件 [Argument]（无需 BoxJs）：由两条独立 Cron 分别传入 {email1,password1,node1,...} 与 {email2,password2,node2,...}
 * 2. QX / BoxJs 持久化 KV：
 *    - apikey_casa_accounts: JSON 数组 [{"email":"a@x.com","password":"...","node":"🇯🇵 日本节点"}, ...]
 *    - 或分项键 apikey_casa_email1 / apikey_casa_password1 / apikey_casa_node1（及 2）
 * 3. Node / 青龙环境变量：APIKEY_CASA_ACCOUNTS（同上 JSON 数组）或 APIKEY_CASA_EMAIL1 / APIKEY_CASA_PASSWORD1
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

const env = createEnv("ApikeyCasa");
const BASE = "https://apikey.casa/api/v1";
const TZ = "Asia/Shanghai";

function sleep(ms) {
  return ms > 0 ? new Promise((r) => setTimeout(r, ms)) : Promise.resolve();
}

function maskEmail(email) {
  const s = String(email || "").trim();
  const at = s.indexOf("@");
  if (at <= 1) return s ? "***" : "未知账号";
  const head = s.slice(0, Math.min(2, at));
  return `${head}***${s.slice(at)}`;
}

function keyHash(str) {
  let h = 2166136261;
  const s = String(str || "").toLowerCase();
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function parseBool(v, def = true) {
  if (v === undefined || v === null || v === "") return def;
  if (typeof v === "boolean") return v;
  const s = String(v).trim().toLowerCase();
  return s !== "false" && s !== "0" && s !== "off" && s !== "no";
}

function normalizeNode(v) {
  const s = String(v || "").trim();
  if (!s || s === "默认规则" || s.toLowerCase() === "default" || s.toLowerCase() === "auto") return "";
  return s;
}

function loadConfig() {
  const g = globalThis;
  const rawArg = (g.$argument && typeof g.$argument === "object") ? g.$argument : null;
  const jitterRaw = Number(env.arg("jitter_max", env.isNode ? "60" : "25"));
  const maxCap = env.isNode ? 300 : 45;
  const jitterMax = Number.isFinite(jitterRaw) && jitterRaw >= 0 ? Math.min(jitterRaw, maxCap) : 25;
  const notifyOn = parseBool(env.arg("notify", "true"), true);

  const accounts = [];

  // 1) Loon 独立 Cron 槽位传参（仅触发本条 Cron 对应的那一个账号，实现天然错峰隔离）
  if (rawArg && ("email1" in rawArg || "password1" in rawArg)) {
    const email = String(rawArg.email1 || "").trim();
    const password = String(rawArg.password1 || "");
    const node = normalizeNode(rawArg.node1);
    if (email && password) accounts.push({ label: "账号1", email, password, node });
    return { accounts, jitterMax, notifyOn, slotMode: "账号1" };
  }
  if (rawArg && ("email2" in rawArg || "password2" in rawArg)) {
    const email = String(rawArg.email2 || "").trim();
    const password = String(rawArg.password2 || "");
    const node = normalizeNode(rawArg.node2);
    if (email && password) accounts.push({ label: "账号2", email, password, node });
    return { accounts, jitterMax, notifyOn, slotMode: "账号2" };
  }

  // 2) QX / BoxJs / Node JSON 数组配置
  const jsonStr = env.arg("apikey_casa_accounts", "") || env.get("APIKEY_CASA_ACCOUNTS") || "";
  if (jsonStr && String(jsonStr).trim().startsWith("[")) {
    try {
      const arr = JSON.parse(String(jsonStr).trim());
      if (Array.isArray(arr)) {
        arr.forEach((it, idx) => {
          if (it && it.email && it.password) {
            accounts.push({
              label: String(it.label || `账号${idx + 1}`),
              email: String(it.email).trim(),
              password: String(it.password),
              node: String(it.node || it.policy || "").trim(),
            });
          }
        });
      }
    } catch (e) {
      console.log(`[ApikeyCasa] JSON 解析失败: ${e?.message || e}`);
    }
  }

  // 3) 分项 KV / 环境变量兜底（兼容无 JSON 手填）
  if (!accounts.length) {
    for (let i = 1; i <= 5; i += 1) {
      const email = String(env.arg(`apikey_casa_email${i}`, "") || env.get(`APIKEY_CASA_EMAIL${i}`) || "").trim();
      const password = String(env.arg(`apikey_casa_password${i}`, "") || env.get(`APIKEY_CASA_PASSWORD${i}`) || "");
      const node = String(env.arg(`apikey_casa_node${i}`, "") || env.get(`APIKEY_CASA_NODE${i}`) || "").trim();
      if (email && password) accounts.push({ label: `账号${i}`, email, password, node });
    }
  }

  return { accounts, jitterMax, notifyOn, slotMode: "" };
}

async function apiReq(path, { method = "GET", token = "", body, node = "" } = {}) {
  const url = path.startsWith("http") ? path : `${BASE}${path}`;
  const headers = {
    Accept: "application/json, text/plain, */*",
    "Accept-Language": "zh-CN,zh;q=0.9",
    "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.7 Mobile/15E148 Safari/604.1",
  };
  if (token) headers.Authorization = `Bearer ${token}`;
  const req = { url, method, headers, timeout: 15000 };
  if (body !== undefined) req.body = body;
  if (node) {
    if (env.isLoon) req.node = node;
    else if (env.isSurge) req.policy = node;
    else if (env.isQX) req.opts = { policy: node };
  }
  const resp = await env.http(req);
  let data = null;
  try { data = JSON.parse(resp.body || "{}"); } catch { data = null; }
  return { status: Number(resp.status || 0), json: data, raw: resp.body || "" };
}

function loadTokenCache(email) {
  const raw = env.get(`apikey_casa_tok_${keyHash(email)}`);
  if (!raw) return null;
  try {
    const obj = JSON.parse(raw);
    return obj && typeof obj === "object" ? obj : null;
  } catch {
    return null;
  }
}

function saveTokenCache(email, tok) {
  if (!tok || !tok.access_token) return;
  const expiresIn = Number(tok.expires_in || 3600);
  const rec = {
    access_token: tok.access_token,
    refresh_token: tok.refresh_token || "",
    expires_at: Date.now() + Math.max(60, expiresIn - 60) * 1000,
  };
  env.set(`apikey_casa_tok_${keyHash(email)}`, JSON.stringify(rec));
}

async function ensureToken(acc, forceRelogin = false) {
  const cached = !forceRelogin ? loadTokenCache(acc.email) : null;
  if (cached && cached.access_token && Number(cached.expires_at || 0) > Date.now()) {
    return { token: cached.access_token, source: "cache" };
  }
  if (cached && cached.refresh_token) {
    const r = await apiReq("/auth/refresh", {
      method: "POST",
      body: { refresh_token: cached.refresh_token },
      node: acc.node,
    });
    if (r.status === 200 && r.json && r.json.code === 0 && r.json.data?.access_token) {
      saveTokenCache(acc.email, r.json.data);
      return { token: r.json.data.access_token, source: "refresh" };
    }
  }
  const login = await apiReq("/auth/login", {
    method: "POST",
    body: { email: acc.email, password: acc.password },
    node: acc.node,
  });
  if (login.status === 200 && login.json && login.json.code === 0 && login.json.data?.access_token) {
    saveTokenCache(acc.email, login.json.data);
    return { token: login.json.data.access_token, source: "login" };
  }
  const msg = login.json?.message || `HTTP ${login.status}`;
  throw new Error(`登录失败 (${msg})`);
}

async function checkinOne(acc) {
  const masked = maskEmail(acc.email);
  const routeTag = acc.node ? `[${acc.node}]` : "[默认路由]";
  let { token, source } = await ensureToken(acc, false);

  let statusRes = await apiReq(`/redeem/checkin?timezone=${encodeURIComponent(TZ)}`, {
    method: "GET",
    token,
    node: acc.node,
  });

  if (statusRes.status === 401) {
    ({ token, source } = await ensureToken(acc, true));
    statusRes = await apiReq(`/redeem/checkin?timezone=${encodeURIComponent(TZ)}`, {
      method: "GET",
      token,
      node: acc.node,
    });
  }

  if (statusRes.status !== 200 || !statusRes.json || statusRes.json.code !== 0) {
    throw new Error(`查询签到状态失败 (${statusRes.json?.message || `HTTP ${statusRes.status}`})`);
  }

  const info = statusRes.json.data || {};
  let summary = "";

  if (info.checked_in) {
    summary = `今日已签到（奖励 $${info.reward ?? "?"}）`;
  } else if (typeof info.reward === "number" && info.reward <= 0) {
    summary = "站点当前未开启签到奖励";
  } else {
    const postRes = await apiReq("/redeem/checkin", {
      method: "POST",
      token,
      node: acc.node,
    });
    if (postRes.status !== 200 || !postRes.json || postRes.json.code !== 0) {
      throw new Error(`签到提交失败 (${postRes.json?.message || `HTTP ${postRes.status}`})`);
    }
    const after = postRes.json.data || {};
    summary = `签到成功 +$${after.reward ?? info.reward ?? "?"}`;
  }

  let balText = "";
  const me = await apiReq("/auth/me", { method: "GET", token, node: acc.node });
  if (me.status === 200 && me.json && me.json.code === 0 && me.json.data && me.json.data.balance !== undefined) {
    balText = ` | 余额 $${Number(me.json.data.balance).toFixed(2)}`;
  }

  const line = `${acc.label} (${masked}) ${routeTag}: ${summary}${balText} (${source})`;
  console.log(`[ApikeyCasa] ${line}`);
  return { ok: true, line };
}

async function run() {
  const cfg = loadConfig();

  if (!cfg.accounts.length) {
    const tip = cfg.slotMode
      ? `${cfg.slotMode} 未配置邮箱或密码，已跳过`
      : "未配置账号：Loon 请在插件参数填写邮箱密码；QX 请通过 BoxJs/KV 配置 apikey_casa_accounts";
    console.log(`[ApikeyCasa] ${tip}`);
    if (!cfg.slotMode && cfg.notifyOn) env.notify("大肥鱼签到", "未配置账号", tip);
    return env.done();
  }

  // 非整点随机抖动，避免固定秒数特征
  if (cfg.jitterMax > 0) {
    const delaySec = Math.floor(Math.random() * cfg.jitterMax);
    if (delaySec > 0) {
      console.log(`[ApikeyCasa] 随机错峰等待 ${delaySec}s`);
      await sleep(delaySec * 1000);
    }
  }

  const results = [];
  for (let i = 0; i < cfg.accounts.length; i += 1) {
    const acc = cfg.accounts[i];
    if (i > 0) {
      // 同次多号（QX/QL 场景）额外间隔 3~10 秒，错开请求时间
      await sleep((3 + Math.floor(Math.random() * 8)) * 1000);
    }
    try {
      results.push(await checkinOne(acc));
    } catch (err) {
      const line = `${acc.label} (${maskEmail(acc.email)}): 失败 - ${err?.message || String(err)}`;
      console.log(`[ApikeyCasa] ${line}`);
      results.push({ ok: false, line });
    }
  }

  const okCount = results.filter((r) => r.ok).length;
  const sub = results.length === 1
    ? (okCount === 1 ? "执行完成" : "执行失败")
    : `成功 ${okCount}/${results.length}`;
  if (cfg.notifyOn || okCount < results.length) {
    env.notify("大肥鱼 (apikey.casa) 签到", sub, results.map((r) => r.line).join("\n"));
  }
  return env.done();
}

run();
