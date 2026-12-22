/**
 * 歪麦霸王餐每日签到与视频任务（纯明文 AES-128-ECB，无混淆无 Node 依赖）
 * Based on plaintext rewrite: zv201413/simple_gold.js (2026-09-09, aligned with Sliverkiss wmbwc_data)
 * Enhancements:
 *   1. 抓包拦截 api_user_info_one 时仅保存/更新 token+userId 到 wmbwc_data 并立即放行 $done({})，不卡 App 启动
 *   2. 定时任务批量跑全部多账号（用户信息 + 签到 + 视频任务）并统一走 shared/shim.js 跨端兼容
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

const env = createEnv("WMBWCCheckin");
const STORE_KEY = "wmbwc_data";
const AES_KEY = "jnd674751fh6fkgu";
const SIGN_KEY = "asdf545asdf4545d";
const HOST = "wmapp-api.waimaimingtang.com";
const PATH_PREFIX = "/api/api/v2/user/";

var wmbAes = (function () {
  var Sb = [0x63,0x7c,0x77,0x7b,0xf2,0x6b,0x6f,0xc5,0x30,0x01,0x67,0x2b,0xfe,0xd7,0xab,0x76,
    0xca,0x82,0xc9,0x7d,0xfa,0x59,0x47,0xf0,0xad,0xd4,0xa2,0xaf,0x9c,0xa4,0x72,0xc0,
    0xb7,0xfd,0x93,0x26,0x36,0x3f,0xf7,0xcc,0x34,0xa5,0xe5,0xf1,0x71,0xd8,0x31,0x15,
    0x04,0xc7,0x23,0xc3,0x18,0x96,0x05,0x9a,0x07,0x12,0x80,0xe2,0xeb,0x27,0xb2,0x75,
    0x09,0x83,0x2c,0x1a,0x1b,0x6e,0x5a,0xa0,0x52,0x3b,0xd6,0xb3,0x29,0xe3,0x2f,0x84,
    0x53,0xd1,0x00,0xed,0x20,0xfc,0xb1,0x5b,0x6a,0xcb,0xbe,0x39,0x4a,0x4c,0x58,0xcf,
    0xd0,0xef,0xaa,0xfb,0x43,0x4d,0x33,0x85,0x45,0xf9,0x02,0x7f,0x50,0x3c,0x9f,0xa8,
    0x51,0xa3,0x40,0x8f,0x92,0x9d,0x38,0xf5,0xbc,0xb6,0xda,0x21,0x10,0xff,0xf3,0xd2,
    0xcd,0x0c,0x13,0xec,0x5f,0x97,0x44,0x17,0xc4,0xa7,0x7e,0x3d,0x64,0x5d,0x19,0x73,
    0x60,0x81,0x4f,0xdc,0x22,0x2a,0x90,0x88,0x46,0xee,0xb8,0x14,0xde,0x5e,0x0b,0xdb,
    0xe0,0x32,0x3a,0x0a,0x49,0x06,0x24,0x5c,0xc2,0xd3,0xac,0x62,0x91,0x95,0xe4,0x79,
    0xe7,0xc8,0x37,0x6d,0x8d,0xd5,0x4e,0xa9,0x6c,0x56,0xf4,0xea,0x65,0x7a,0xae,0x08,
    0xba,0x78,0x25,0x2e,0x1c,0xa6,0xb4,0xc6,0xe8,0xdd,0x74,0x1f,0x4b,0xbd,0x8b,0x8a,
    0x70,0x3e,0xb5,0x66,0x48,0x03,0xf6,0x0e,0x61,0x35,0x57,0xb9,0x86,0xc1,0x1d,0x9e,
    0xe1,0xf8,0x98,0x11,0x69,0xd9,0x8e,0x94,0x9b,0x1e,0x87,0xe9,0xce,0x55,0x28,0xdf,
    0x8c,0xa1,0x89,0x0d,0xbf,0xe6,0x42,0x68,0x41,0x99,0x2d,0x0f,0xb0,0x54,0xbb,0x16];
  var Rc = [0x01,0x02,0x04,0x08,0x10,0x20,0x40,0x80,0x1b,0x36];
  // 逆 S-box（由 Sb 求逆元表推导）
  var Rsb = new Array(256);
  for (var i0 = 0; i0 < 256; i0++) Rsb[Sb[i0]] = i0;
  function xt(x){ return ((x << 1) ^ (x & 0x80 ? 0x1b : 0)) & 0xff; }
  function gmul(a, b){ var r = 0; while (b) { if (b & 1) r ^= a; a = xt(a); b >>>= 1; } return r; }
  function expand(key) {
    var rk = new Array(176), i, j, t;
    for (i = 0; i < 16; i++) rk[i] = key[i];
    for (i = 4; i < 44; i++) {
      t = [rk[(i-1)*4], rk[(i-1)*4+1], rk[(i-1)*4+2], rk[(i-1)*4+3]];
      if (i % 4 === 0) t = [Sb[t[1]] ^ Rc[i/4 - 1], Sb[t[2]], Sb[t[3]], Sb[t[0]]];
      for (j = 0; j < 4; j++) rk[i*4+j] = rk[(i-4)*4+j] ^ t[j];
    }
    return rk;
  }
  function addK(s, rk, round){ var o = round*16; for (var i = 0; i < 16; i++) s[i] ^= rk[o+i]; }
  function sub(s){ for (var i = 0; i < 16; i++) s[i] = Sb[s[i]]; }
  function invSub(s){ for (var i = 0; i < 16; i++) s[i] = Rsb[s[i]]; }
  function shift(s){ // 状态按列主序: s[4*c+r]
    function g(r, c){ return s[4*c+r]; }
    var t;
    t = s[1]; s[1] = s[5]; s[5] = s[9]; s[9] = s[13]; s[13] = t;                       // row1 左移1
    t = s[2]; s[2] = s[10]; s[10] = t; t = s[6]; s[6] = s[14]; s[14] = t;             // row2 左移2
    t = s[15]; s[15] = s[11]; s[11] = s[7]; s[7] = s[3]; s[3] = t;                    // row3 左移3
  }
  function invShift(s){
    var t;
    t = s[13]; s[13] = s[9]; s[9] = s[5]; s[5] = s[1]; s[1] = t;
    t = s[2]; s[2] = s[10]; s[10] = t; t = s[6]; s[6] = s[14]; s[14] = t;
    t = s[3]; s[3] = s[7]; s[7] = s[11]; s[11] = s[15]; s[15] = t;
  }
  function mix(s){
    for (var c = 0; c < 4; c++) {
      var o = c*4;
      var a0 = s[o], a1 = s[o+1], a2 = s[o+2], a3 = s[o+3];
      s[o]   = xt(a0) ^ (xt(a1) ^ a1) ^ a2 ^ a3;
      s[o+1] = a0 ^ xt(a1) ^ (xt(a2) ^ a2) ^ a3;
      s[o+2] = a0 ^ a1 ^ xt(a2) ^ (xt(a3) ^ a3);
      s[o+3] = (xt(a0) ^ a0) ^ a1 ^ a2 ^ xt(a3);
    }
  }
  function invMix(s){
    for (var c = 0; c < 4; c++) {
      var o = c*4;
      var a0 = s[o], a1 = s[o+1], a2 = s[o+2], a3 = s[o+3];
      s[o]   = gmul(a0,14) ^ gmul(a1,11) ^ gmul(a2,13) ^ gmul(a3,9);
      s[o+1] = gmul(a0,9)  ^ gmul(a1,14) ^ gmul(a2,11) ^ gmul(a3,13);
      s[o+2] = gmul(a0,13) ^ gmul(a1,9)  ^ gmul(a2,14) ^ gmul(a3,11);
      s[o+3] = gmul(a0,11) ^ gmul(a1,13) ^ gmul(a2,9)  ^ gmul(a3,14);
    }
  }
  function encBlock(rk, p){
    var s = p.slice();
    addK(s, rk, 0);
    for (var r = 1; r <= 9; r++) { sub(s); shift(s); mix(s); addK(s, rk, r); }
    sub(s); shift(s); addK(s, rk, 10);
    return s;
  }
  function decBlock(rk, c){
    var s = c.slice();
    addK(s, rk, 10);
    for (var r = 9; r >= 1; r--) { invShift(s); invSub(s); addK(s, rk, r); invMix(s); }
    invShift(s); invSub(s); addK(s, rk, 0);
    return s;
  }
  function toBytes(str){ // UTF-8 编码
    var b = [], i = 0;
    while (i < str.length) {
      var c = str.charCodeAt(i++);
      if (c < 0x80) b.push(c);
      else if (c < 0x800) b.push(0xc0 | (c >> 6), 0x80 | (c & 63));
      else if (c >= 0xd800 && c <= 0xdbff && i < str.length) {
        var c2 = str.charCodeAt(i++);
        var cp = 0x10000 + ((c - 0xd800) << 10) + (c2 - 0xdc00);
        b.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
      } else b.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 63), 0x80 | (c & 63));
    }
    return b;
  }
  function fromBytes(b){ var s = ""; for (var i = 0; i < b.length; i++) s += String.fromCharCode(b[i]); return s; }
  var B64C = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  function b64(b){
    var s = "";
    for (var i = 0; i < b.length; i += 3) {
      var n = (b[i] << 16) | ((i+1 < b.length ? b[i+1] : 0) << 8) | (i+2 < b.length ? b[i+2] : 0);
      s += B64C[(n >> 18) & 63] + B64C[(n >> 12) & 63] + (i+1 < b.length ? B64C[(n >> 6) & 63] : "=") + (i+2 < b.length ? B64C[n & 63] : "=");
    }
    return s;
  }
  function unb64(s){
    var idx = {};
    for (var i = 0; i < 64; i++) idx[B64C[i]] = i;
    var out = [], v = 0, bits = 0;
    for (var j = 0; j < s.length; j++) {
      var c = s.charAt(j);
      if (c === "=") break;
      var n = idx[c];
      if (n === undefined) continue;
      v = (v << 6) | n; bits += 6;
      if (bits >= 8) { bits -= 8; out.push((v >> bits) & 0xff); }
    }
    return out;
  }
  function keyBytes(keyStr){ return toBytes(keyStr); }
  return {
    // 输入明文/密文均为 UTF-8 字符串，返回 base64
    encrypt: function (plain, keyStr) {
      var rk = expand(keyBytes(keyStr));
      var p = toBytes(plain);
      // PKCS7 填充
      var pad = 16 - (p.length % 16);
      for (var i = 0; i < pad; i++) p.push(pad);
      var out = [];
      for (var o = 0; o < p.length; o += 16) {
        var blk = encBlock(rk, p.slice(o, o + 16));
        for (var k = 0; k < 16; k++) out.push(blk[k]);
      }
      return b64(out);
    },
    // 输入 base64，输出 UTF-8 明文；失败返回 null
    decrypt: function (b64text, keyStr) {
      try {
        var rk = expand(keyBytes(keyStr));
        var c = unb64(b64text);
        if (!c || c.length % 16 !== 0) return null;
        var out = [];
        for (var o = 0; o < c.length; o += 16) {
          var blk = decBlock(rk, c.slice(o, o + 16));
          for (var k = 0; k < 16; k++) out.push(blk[k]);
        }
        var pad = out[out.length - 1];
        if (!pad || pad < 1 || pad > 16) return null;
        // 去 PKCS7
        var len = out.length - pad;
        var s = "";
        for (var i = 0; i < len; i++) s += String.fromCharCode(out[i]);
        return decodeURIComponent(escape(s)); // UTF-8 → JS 字符串
      } catch (e) { return null; }
    }
  };
})();

function loadAccounts() {
  const raw = env.get(STORE_KEY);
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr.filter((x) => x && x.token) : [];
  } catch {
    return [];
  }
}

function decB64(s) {
  if (typeof globalThis.atob === "function") {
    const bin = globalThis.atob(s);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    if (typeof TextDecoder !== "undefined") return new TextDecoder("utf-8").decode(bytes);
    return bin;
  }
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  const out = [];
  let v = 0, bits = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "=") break;
    const n = chars.indexOf(c);
    if (n < 0) continue;
    v = (v << 6) | n;
    bits += 6;
    if (bits >= 8) { bits -= 8; out.push((v >> bits) & 0xff); }
  }
  return new TextDecoder("utf-8").decode(new Uint8Array(out));
}

function parseResp(text) {
  let box = null;
  try { box = JSON.parse(decB64(text)); } catch {
    try { box = JSON.parse(text); } catch { box = null; }
  }
  if (!box) return { raw: String(text || "").slice(0, 120) };
  const out = { code: box.code, message: box.message || "" };
  if (box.data && typeof box.data === "string" && box.data.length > 8) {
    const dec = wmbAes.decrypt(box.data, AES_KEY);
    try { out.data = dec ? JSON.parse(dec) : null; } catch { out.data = dec; }
  } else {
    out.data = box.data;
  }
  return out;
}

async function apiPost(token, service, params) {
  const ts = String(Date.now());
  const nonce = String(Math.floor(Math.random() * 1e16)).padStart(16, "0").slice(0, 16);
  const sign = wmbAes.encrypt(ts + nonce, SIGN_KEY);
  const reqBody = { serviceNoStr: service, ...params };
  const body = JSON.stringify({ json: wmbAes.encrypt(JSON.stringify(reqBody), AES_KEY) });
  const headers = {
    "x-user-agent": "user-agent",
    "content-type": "application/json;charset=UTF-8",
    system: "iOS",
    timestamp: ts,
    nonce,
    appversion: "1.1.154",
    application: "app",
    apiversion: "1",
    token,
    "x-fetch-ts": ts,
    "user-agent": "Dart/3.7 (dart:io)",
    appchannel: "App Store",
    sign,
  };
  const resp = await env.http({ url: `https://${HOST}${PATH_PREFIX}${service}`, method: "POST", headers, body, timeout: 15000 });
  return parseResp(resp.body || "");
}

async function runAccount(acct, city) {
  const label = acct.userName || acct.userId || `${acct.token.slice(0, 6)}...`;
  const sign = await apiPost(acct.token, "api_user_sign_in", { userId: acct.userId, userBehavior: "sign_in_v2" });
  const signMsg = sign.code === 1 ? "签到成功" : (sign.message || "已签/跳过");

  let vidMsg = "视频跳过";
  const vt = await apiPost(acct.token, "api_user_video_task_token", {});
  if (vt.code === 1 && typeof vt.data === "string" && vt.data.length > 8) {
    const fin = await apiPost(acct.token, "api_user_task_finish", { taskKey: "view_video", userId: acct.userId, token: vt.data });
    vidMsg = fin.code === 1 ? "视频完成" : (fin.message || "视频跳过");
  }

  const info = await apiPost(acct.token, "api_user_info_one", acct.userId ? { userId: acct.userId, city } : { city });
  const bal = info.code === 1 && info.data ? `积分:${info.data.integral ?? "-"} 余额:${info.data.money ?? "-"}` : "";
  return `${label}: ${signMsg} | ${vidMsg}${bal ? ` (${bal})` : ""}`;
}

async function main() {
  if (globalThis.$request !== undefined) {
    const headers = $request.headers || {};
    const token = headers.token || headers.Token || "";
    if (!token) return env.done({});
    let userId = "";
    try {
      const rawBody = $request.body || "";
      const l1 = JSON.parse(rawBody);
      const inner = l1 && l1.json ? JSON.parse(wmbAes.decrypt(l1.json, AES_KEY) || "{}") : l1;
      userId = inner?.userId ? String(inner.userId) : "";
    } catch {}
    const accounts = loadAccounts();
    const idx = accounts.findIndex((a) => (userId && a.userId === userId) || a.token === token);
    const entry = { userId, token, userName: userId || "账号" + (accounts.length + 1) };
    if (idx >= 0) accounts[idx] = { ...accounts[idx], ...entry };
    else accounts.push(entry);
    env.set(STORE_KEY, JSON.stringify(accounts));
    env.notify("歪麦霸王餐", idx >= 0 ? "更新账号成功" : "新增账号成功", `当前共 ${accounts.length} 个账号，定时自动签到`);
    return env.done({});
  }

  const accounts = loadAccounts();
  if (!accounts.length) {
    env.reportPulse("wmbwc-checkin", "warn", "缺少登录态");
    env.notify("歪麦霸王餐", "缺少登录态", "请打开歪麦霸王餐 App 进入「我的」页面触发抓包");
    return env.done();
  }

  const city = env.arg("city", "南宁市");
  const deadline = Date.now() + 95000;
  const lines = [];
  let failCount = 0;
  let truncated = false;
  for (const acct of accounts) {
    if (Date.now() > deadline) {
      truncated = true;
      lines.push("超时保护：剩余账号留待下次");
      break;
    }
    try {
      lines.push(await runAccount(acct, city));
    } catch (e) {
      failCount++;
      const em = String(e?.error || e?.message || e).slice(0, 100);
      lines.push(`${acct.userName || "账号"}: 异常 ${em}`);
    }
  }
  const st = failCount === accounts.length ? "fail" : (failCount > 0 || truncated ? "warn" : "ok");
  env.reportPulse("wmbwc-checkin", st, `${accounts.length - failCount}/${accounts.length}成功`);
  env.notify("歪麦霸王餐签到", `完成 ${accounts.length} 个账号`, lines.join("\n"));
  env.done();
}

main().catch((e) => {
  const em = String(e?.error || e?.message || e).slice(0, 120);
  env.reportPulse("wmbwc-checkin", "fail", em.slice(0, 60));
  env.notify("歪麦霸王餐签到", "运行异常", em);
  env.done();
});
