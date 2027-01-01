/*
 * B站每日签到 + 扫码登录 (Loon / Quantumult X)
 * 上游来源: zhiaon/Modules (bili-checkin.js v1.2.2, 审计明文干净、免 MITM 证书)
 * 改动说明: 接入统一跨平台 QX 桥接 + 兼容 Loon 3.5 [Argument] 对象传参 + 扫码通知附带 openUrl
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
(function () {
  const env = createEnv("BiliCheckin");
  const g = globalThis;
  g.__biliPulse = (st, msg) => env.reportPulse("bili-checkin", st, msg);
  if (env.isQX) {
    if (!g.$persistentStore) {
      g.$persistentStore = { read: (k) => env.get(k), write: (v, k) => env.set(k, v) };
    }
    if (!g.$notification) {
      g.$notification = { post: (t, s, b, opt) => env.notify(t, s || "", b || "", opt) };
    }
    if (!g.$httpClient) {
      const req = (m) => (o, cb) => {
        const opts = typeof o === "string" ? { url: o } : { ...o };
        opts.method = m;
        if (typeof opts.timeout === "number" && opts.timeout < 1000) opts.timeout *= 1000;
        env.http(opts).then(
          (r) => cb(null, { status: r.status, statusCode: r.status, headers: r.headers }, r.body),
          (e) => cb(e?.error || e?.message || String(e), null, "")
        );
      };
      g.$httpClient = { get: req("GET"), post: req("POST"), put: req("PUT"), delete: req("DELETE") };
    }
  }
})();

/* B站签到 + 扫码登录 —— 构建产物，请勿直接编辑；源文件：qrcode.js + main.js */
/* QR Code Model 2 encoder, adapted from Nayuki QR-Code-generator (MIT).
 * This self-contained ES5/ES6 implementation emits byte-mode UTF-8 QR matrices.
 * Copyright (c) Project Nayuki; https://www.nayuki.io/page/qr-code-generator-library
 * MIT License: https://opensource.org/licenses/MIT
 */
(function(root){
"use strict";
var ECC=[
[-1,7,10,15,20,26,18,20,24,30,18,20,24,26,30,22,24,28,30,28,28,28,28,30,30,26,28,30,30,30,30,30,30,30,30,30,30,30,30,30,30],
[-1,10,16,26,18,24,16,18,22,22,26,30,22,22,24,24,28,28,26,26,26,26,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28],
[-1,13,22,18,26,18,24,18,22,20,24,28,26,24,20,30,24,28,28,26,30,28,30,30,30,30,28,30,30,30,30,30,30,30,30,30,30,30,30,30],
[-1,17,28,22,16,22,28,26,26,24,28,24,28,22,24,24,30,28,28,26,28,30,24,30,30,30,30,30,30,30,30,30,30,30,30,30,30,30,30,30,30]
];
var BLOCKS=[
[-1,1,1,1,1,1,2,2,2,2,4,4,4,4,4,6,6,6,6,7,8,8,9,9,10,12,12,12,13,14,15,16,17,18,19,19,20,21,22,24,25],
[-1,1,1,1,2,2,4,4,4,5,5,5,8,9,9,10,10,11,13,14,16,17,17,18,20,21,23,25,26,28,29,31,33,35,37,38,40,43,45,47,49],
[-1,1,1,2,2,4,4,6,6,8,8,8,10,12,16,12,17,16,18,21,20,23,23,25,27,29,34,34,35,38,40,43,45,48,51,53,56,59,62,65,68],
[-1,1,1,2,4,4,4,5,6,8,8,11,11,16,16,18,16,19,21,25,25,25,34,30,32,35,37,40,42,45,48,51,54,57,60,63,66,70,74,77,81]
];
var ECL={L:0,M:1,Q:2,H:3};
function utf8(s){var a=[],i=0,c,d; s=String(s); while(i<s.length){c=s.charCodeAt(i++); if(c>=55296&&c<=56319&&i<s.length){d=s.charCodeAt(i); if(d>=56320&&d<=57343){i++;c=65536+((c-55296)<<10)+(d-56320);}else c=65533;}else if(c>=56320&&c<=57343)c=65533;
if(c<128)a.push(c);else if(c<2048)a.push(192|(c>>6),128|(c&63));else if(c<65536)a.push(224|(c>>12),128|((c>>6)&63),128|(c&63));else a.push(240|(c>>18),128|((c>>12)&63),128|((c>>6)&63),128|(c&63));} return a;}
function rawModules(v){var r=(16*v+128)*v+64;if(v>=2){var n=Math.floor(v/7)+2;r-=(25*n-10)*n-55;if(v>=7)r-=36;}return r;}
function dataWords(v,e){return Math.floor(rawModules(v)/8)-ECC[e][v]*BLOCKS[e][v];}
function bits(v,n,a){for(var i=n-1;i>=0;i--)a.push((v>>>i)&1);}
function gf(x,y){var z=0;for(var i=7;i>=0;i--){z=(z<<1)^(((z>>>7)&1)*285);z^=((y>>>i)&1)*x;}return z;}
function rsDiv(deg){var r=[],i,j;for(i=0;i<deg;i++)r.push(0);r[deg-1]=1;var root=1;for(i=0;i<deg;i++){for(j=0;j<deg;j++){r[j]=gf(r[j],root);if(j+1<deg)r[j]^=r[j+1];}root=gf(root,2);}return r;}
function rsRem(dat,div){var res=[],i,j;for(i=0;i<div.length;i++)res.push(0);for(i=0;i<dat.length;i++){var f=dat[i]^res[0];for(j=0;j<res.length-1;j++)res[j]=res[j+1];res[res.length-1]=0;for(j=0;j<res.length;j++)res[j]^=gf(div[j],f);}return res;}
function qr(text,ecl){var by=utf8(text),el=ecl==null?1:ECL[String(ecl).toUpperCase()];if(el===undefined)throw Error('ecl must be L, M, Q, or H');var ver,used;
for(ver=1;ver<=40;ver++){used=4+(ver<10?8:16)+by.length*8;if(used<=dataWords(ver,el)*8)break;}if(ver>40)throw Error('Data too long');
var b=[];bits(4,4,b);bits(by.length,ver<10?8:16,b);for(var i=0;i<by.length;i++)bits(by[i],8,b);var cap=dataWords(ver,el)*8;for(i=0;i<Math.min(4,cap-b.length);i++)b.push(0);while(b.length%8)b.push(0);for(var pad=236;b.length<cap;pad^=236^17)bits(pad,8,b);
var data=[];for(i=0;i<b.length;i+=8){var val=0;for(var j=0;j<8;j++)val=(val<<1)|b[i+j];data.push(val);}
var nb=BLOCKS[el][ver],eccn=ECC[el][ver],raw=Math.floor(rawModules(ver)/8),shortN=nb-raw%nb,shortLen=Math.floor(raw/nb),blocks=[],k=0,div=rsDiv(eccn);
for(i=0;i<nb;i++){var cnt=shortLen-eccn+(i<shortN?0:1),dat=data.slice(k,k+cnt);k+=cnt;var ec=rsRem(dat,div);if(i<shortN)dat.push(0);blocks.push(dat.concat(ec));}
var all=[];for(i=0;i<blocks[0].length;i++)for(j=0;j<nb;j++)if(i!=shortLen-eccn||j>=shortN)all.push(blocks[j][i]);
var n=ver*4+17,m=[],f=[];for(i=0;i<n;i++){m.push([]);f.push([]);for(j=0;j<n;j++){m[i].push(false);f[i].push(false);}}
function set(x,y,d){m[y][x]=!!d;f[y][x]=true;}
for(i=0;i<n;i++){set(6,i,i%2===0);set(i,6,i%2===0);}
function finder(cx,cy){for(var dy=-4;dy<=4;dy++)for(var dx=-4;dx<=4;dx++){var x=cx+dx,y=cy+dy;if(x>=0&&x<n&&y>=0&&y<n){var z=Math.max(Math.abs(dx),Math.abs(dy));set(x,y,z!==2&&z!==4);}}}
finder(3,3);finder(n-4,3);finder(3,n-4);
var align=[];if(ver>1){var na=Math.floor(ver/7)+2,step=Math.floor((ver*8+na*3+5)/(na*4-4))*2;align=[6];for(var pos=n-7;align.length<na;pos-=step)align.splice(1,0,pos);}
for(i=0;i<align.length;i++)for(j=0;j<align.length;j++)if(!(i===0&&j===0||i===0&&j===align.length-1||i===align.length-1&&j===0)){for(var dy2=-2;dy2<=2;dy2++)for(var dx2=-2;dx2<=2;dx2++)set(align[i]+dx2,align[j]+dy2,Math.max(Math.abs(dx2),Math.abs(dy2))!==1);}
function format(mask){var fmt=[1,0,3,2][el]*8+mask,rem=fmt;for(var z=0;z<10;z++)rem=(rem<<1)^((rem>>>9)*1335);var val=((fmt<<10)|rem)^21522;function bit(x,i){return ((x>>>i)&1)!==0;}for(var q=0;q<=5;q++)set(8,q,bit(val,q));set(8,7,bit(val,6));set(8,8,bit(val,7));set(7,8,bit(val,8));for(q=9;q<15;q++)set(14-q,8,bit(val,q));for(q=0;q<8;q++)set(n-1-q,8,bit(val,q));for(q=8;q<15;q++)set(8,n-15+q,bit(val,q));set(8,n-8,true);}
format(0);
if(ver>=7){var rv=ver;for(i=0;i<12;i++)rv=(rv<<1)^((rv>>>11)*7973);var vv=(ver<<12)|rv;for(i=0;i<18;i++){var cl=((vv>>>i)&1)!==0,x=n-11+i%3,y=Math.floor(i/3);set(x,y,cl);set(y,x,cl);}}
var bitidx=0;for(var right=n-1;right>=1;right-=2){if(right===6)right=5;for(var vert=0;vert<n;vert++)for(j=0;j<2;j++){var xx=right-j,up=((right+1)&2)===0,yy=up?n-1-vert:vert;if(!f[yy][xx]&&bitidx<all.length*8){m[yy][xx]=((all[bitidx>>>3]>>>(7-(bitidx&7)))&1)!==0;bitidx++;}}}
function masked(mask,x,y){switch(mask){case 0:return (x+y)%2===0;case 1:return y%2===0;case 2:return x%3===0;case 3:return (x+y)%3===0;case 4:return (Math.floor(x/3)+Math.floor(y/2))%2===0;case 5:return x*y%2+x*y%3===0;case 6:return (x*y%2+x*y%3)%2===0;default:return ((x+y)%2+x*y%3)%2===0;}}
function penalty(){var score=0,x,y,c,run,rc,hist;function addhist(h,r){h.unshift(r);h.pop();}function count(h){var n1=h[1],core=n1>0&&h[2]===n1&&h[3]===n1&&h[4]===n1&&h[5]===n1;return (core&&h[0]>=n1*4&&h[6]>=n1?1:0)+(core&&h[6]>=n1*4&&h[0]>=n1?1:0);}function terminate(color,r,h){if(color){addhist(h,r);r=0;}addhist(h,r);return count(h);}
for(var axis=0;axis<2;axis++)for(var line=0;line<n;line++){rc=false;run=0;hist=[0,0,0,0,0,0,0];for(var t=0;t<n;t++){x=axis?line:t;y=axis?t:line;c=m[y][x];if(c===rc){run++;if(run===5)score+=3;else if(run>5)score++;}else{addhist(hist,run);if(!rc)score+=count(hist)*40;rc=c;run=1;}}score+=terminate(rc,run,hist)*40;}
for(y=0;y<n-1;y++)for(x=0;x<n-1;x++)if(m[y][x]===m[y][x+1]&&m[y][x]===m[y+1][x]&&m[y][x]===m[y+1][x+1])score+=3;
var dark=0;for(y=0;y<n;y++)for(x=0;x<n;x++)if(m[y][x])dark++;score+=(Math.ceil(Math.abs(dark*20-n*n*10)/(n*n))-1)*10;return score;}
var best=0,bestScore=1e9;for(var mask=0;mask<8;mask++){for(y=0;y<n;y++)for(x=0;x<n;x++)if(!f[y][x]&&masked(mask,x,y))m[y][x]=!m[y][x];format(mask);var sc=penalty();if(sc<bestScore){bestScore=sc;best=mask;}for(y=0;y<n;y++)for(x=0;x<n;x++)if(!f[y][x]&&masked(mask,x,y))m[y][x]=!m[y][x];}for(y=0;y<n;y++)for(x=0;x<n;x++)if(!f[y][x]&&masked(best,x,y))m[y][x]=!m[y][x];format(best);
var rows=[];for(y=0;y<n;y++){var s='';for(x=0;x<n;x++)s+=m[y][x]?'1':'0';rows.push(s);}return {size:n,rows:rows};}
function optsQuiet(o,d){if(o&&o.quiet!==undefined){var q=Number(o.quiet);if(q<0||q!==Math.floor(q))throw Error('quiet must be a nonnegative integer');return q;}return d;}
function cell(a,x,y){return y>=0&&y<a.size&&x>=0&&x<a.size&&a.rows[y].charAt(x)==='1';}
function text(a,o){o=o||{};var q=optsQuiet(o,2),d=o.dark===undefined?'██':String(o.dark),l=o.light===undefined?'  ':String(o.light),out=[];for(var y=-q;y<a.size+q;y++){var s='';for(var x=-q;x<a.size+q;x++)s+=cell(a,x,y)?d:l;out.push(s);}return out.join('\n');}
function half(a,o){o=o||{};var q=optsQuiet(o,2),out=[];for(var y=-q;y<a.size+q;y+=2){var s='';for(var x=-q;x<a.size+q;x++){var t=cell(a,x,y),b=cell(a,x,y+1);s+=t?(b?'█':'▀'):(b?'▄':' ');}out.push(s);}return out.join('\n');}
function bytesPng(a,scale,o){o=o||{};var q=optsQuiet(o,4);scale=scale==null?6:Number(scale);if(scale<1||scale!==Math.floor(scale))throw Error('scale must be a positive integer');var w=(a.size+2*q)*scale,h=w,rowbytes=Math.ceil(w/8),raw=[];for(var y=0;y<h;y++){raw.push(0);var line=[];for(var k=0;k<rowbytes;k++)line.push(255);for(var x=0;x<w;x++){var dark=cell(a,Math.floor(x/scale)-q,Math.floor(y/scale)-q);if(dark)line[x>>>3]&=~(128>>(x&7));}for(k=0;k<rowbytes;k++)raw.push(line[k]);}
var z=[120,1],p=0;while(p<raw.length){var n=Math.min(65535,raw.length-p),last=p+n===raw.length;z.push(last?1:0,n&255,(n>>>8)&255,(~n)&255,((~n)>>>8)&255);for(var r=0;r<n;r++)z.push(raw[p+r]);p+=n;}var s1=1,s2=0;for(p=0;p<raw.length;p++){s1=(s1+raw[p])%65521;s2=(s2+s1)%65521;}z.push((s2>>>8)&255,s2&255,(s1>>>8)&255,s1&255);
function crc(a1){var c=4294967295;for(var ii=0;ii<a1.length;ii++){c^=a1[ii];for(var jj=0;jj<8;jj++)c=(c>>>1)^((c&1)?3988292384:0);}return (c^4294967295)>>>0;}function chunk(type,data){var t=[];for(var ii=0;ii<type.length;ii++)t.push(type.charCodeAt(ii));var v=t.concat(data),len=data.length;return [(len>>>24)&255,(len>>>16)&255,(len>>>8)&255,len&255].concat(v,[(crc(v)>>>24)&255,(crc(v)>>>16)&255,(crc(v)>>>8)&255,crc(v)&255]);}function be32(n){return [(n>>>24)&255,(n>>>16)&255,(n>>>8)&255,n&255];}
var png=[137,80,78,71,13,10,26,10].concat(chunk('IHDR',be32(w).concat(be32(h),[1,0,0,0,0])),chunk('IDAT',z),chunk('IEND',[]));var alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/',b64='';for(p=0;p<png.length;p+=3){var v=(png[p]<<16)|((png[p+1]||0)<<8)|(png[p+2]||0);b64+=alphabet[(v>>>18)&63]+alphabet[(v>>>12)&63]+(p+1<png.length?alphabet[(v>>>6)&63]:'=')+(p+2<png.length?alphabet[v&63]:'=');}return b64;}
var lib={qr_matrix:qr,qr_to_text:text,qr_to_halfblock:half,qr_to_png_base64:bytesPng};root.QRLIB=lib;if(typeof module!=='undefined'&&module.exports)module.exports=lib;
})(typeof globalThis!=='undefined'?globalThis:(typeof global!=='undefined'?global:this));

/* ============================================================================
 * B站每日签到 + 扫码登录（Surge 模块脚本）
 * ----------------------------------------------------------------------------
 * 单文件、无外部依赖。构建时会把二维码库 QRLIB 内联在本文件之前。
 * 运行环境：Surge iOS（$httpClient / $persistentStore / $notification / $done）
 * 触发方式：
 *   scan    面板「B站扫码登录」点按或自动刷新
 *   status  面板「B站签到状态」点按或自动刷新
 *   auto    cron 定时签到
 *   manual  长按脚本手动签到
 * ==========================================================================*/
'use strict';

var BILI_APP = (function () {

  var API = {
    main: 'https://api.bilibili.com',
    live: 'https://api.live.bilibili.com',
    pass: 'https://passport.bilibili.com'
  };
  var UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 ' +
           '(KHTML, like Gecko) Version/17.4 Safari/605.1.15';
  var K = {
    ck: 'bili_ck_v1',
    qr: 'bili_qr_v1',
    tip: 'bili_tip_v1',
    busy: 'bili_busy_v1',
    seen: 'bili_seen_v1',
    hist: 'bili_hist_v1'
  };
  var QR_TTL = 120;      // 本地缓存二维码的有效秒数（官方约 180 秒）
  var RETIP_INTERVAL = 20;// 每次打开 B站 都弹码；同一批打开产生的连续流量在 20 秒内只弹一次，避免刷屏
  var HOT_TIMEOUT = 6;   // 规则脚本在连接热路径上，用的短请求超时（秒）
  var CK_DAYS = 28;      // 登录态预计有效天数（仅用于面板提示）

  /* ---------------------------------------------------------------- 基础工具 */
  function nowSec() { return Math.floor(Date.now() / 1000); }
  function sget(k) { try { return $persistentStore.read(k); } catch (e) { return null; } }
  function sset(k, v) { try { return $persistentStore.write(v, k) === true; } catch (e) { return false; } }
  function jget(k) {
    var s = sget(k);
    if (!s) return null;
    try { return JSON.parse(s); } catch (e) { return null; }
  }
  function jset(k, o) { return sset(k, JSON.stringify(o)); }
  /* 重入保护：本脚本发起请求期间置忙，自身请求再次进入规则脚本时直接放行 */
  function busy() {
    var o = jget(K.busy);
    return !!(o && (nowSec() - num(o.at, 0)) < 20);
  }
  function setBusy() { jset(K.busy, { at: nowSec() }); }
  function clearBusy() { jset(K.busy, { at: 0 }); }
  function log() {
    var a = Array.prototype.slice.call(arguments);
    try { console.log(a.join(' ')); } catch (e) {}
  }
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function ymd(d) {
    d = d || new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }
  function hms(d) {
    d = d || new Date();
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }
  function num(v, d) {
    var n = parseInt(v, 10);
    return isNaN(n) ? d : n;
  }
  function esc(s) { return String(s === undefined || s === null ? '' : s); }
  function notify(title, sub, body, opt) {
    try { $notification.post(title, sub || '', body || '', opt || {}); } catch (e) {}
  }
  function finish(result) { try { $done(result || {}); } catch (e) {} }

  /* ------------------------------------------------------------ 参数与配置 */
  function conf() {
    if (typeof $argument === 'object' && $argument !== null) {
      var a = $argument;
      var ck = esc(a.cookie);
      if (ck === '-') ck = '';
      var toBool = function (v, def) {
        if (v === undefined || v === null || v === '') return def;
        if (typeof v === 'boolean') return v;
        return String(v).toLowerCase() !== 'false' && String(v) !== '0';
      };
      return {
        mode: esc(a.mode) || 'auto',
        auto: toBool(a.auto, true),
        share: toBool(a.share, true),
        coin: num(a.coin, 0),
        time: esc(a.time),
        notifyFail: toBool(a.notifyFail, true),
        autoQr: toBool(a.autoQr, false),
        cookie: ck
      };
    }
    var p = (typeof $argument === 'string' ? $argument : '').split('|');
    /* 第 7 段为「自动弹出二维码」开关；第 8 段才是手动 Cookie（旧版只有 7 段时向后兼容） */
    var autoQrRaw = esc(p[6]);
    var cookieRaw = esc(p[7]);
    var autoQr = true;
    if (autoQrRaw === 'false' || autoQrRaw === '0') autoQr = false;
    if (cookieRaw === '' && autoQrRaw !== '' && /SESSDATA=|bili_jct=/.test(autoQrRaw)) {
      /* 旧版参数：第 7 段是 Cookie，没有开关 */
      cookieRaw = autoQrRaw;
      autoQr = true;
    }
    if (cookieRaw === '-' || cookieRaw === '') cookieRaw = '';
    return {
      mode: esc(p[0]) || 'auto',
      auto: esc(p[1]) !== 'false',
      share: esc(p[2]) === 'true',
      coin: num(p[3], 0),
      time: esc(p[4]),
      notifyFail: esc(p[5]) !== 'false',
      autoQr: autoQr,
      cookie: cookieRaw
    };
  }
  function trigger() {
    try { return (typeof $trigger === 'string') ? $trigger : ''; } catch (e) { return ''; }
  }

  /* ---------------------------------------------------------------- 网络层 */
  function http(o, cb) {
    var sec = o.timeout || 12;
    var isLoonRt = typeof $loon !== 'undefined';
    var opts = { url: o.url, headers: o.headers || {}, timeout: isLoonRt ? sec * 1000 : sec };
    if (o.body !== undefined && o.body !== null) opts.body = o.body;
    if (o.full) opts['full-header-mode'] = true;
    if (o.rawCookie) opts['auto-cookie'] = false;
    var method = o.method || 'get';
    var fn = ($httpClient && $httpClient[method]) ? $httpClient[method] : $httpClient.get;
    var closed = false;
    setBusy();
    var timer = setTimeout(function () {
      if (closed) return;
      closed = true;
      clearBusy();
      cb('请求超时');
    }, (sec + 4) * 1000);
    fn.call($httpClient, opts, function (err, resp, data) {
      if (closed) return;
      closed = true;
      clearBusy();
      /* clearTimeout 只在 WebView 引擎提供，JSC 下缺失，需容错 */
      if (typeof clearTimeout === 'function') {
        try { clearTimeout(timer); } catch (e) {}
      }
      cb(err, resp, data);
    });
  }

  /* 统一发往 B站的请求：固定 UA / Referer / Origin，按需带 Cookie */
  function breq(o, cb) {
    var headers = {
      'User-Agent': o.ua || UA,
      'Referer': o.referer || 'https://www.bilibili.com/',
      'Origin': 'https://www.bilibili.com',
      /* 本脚本自己发出的请求不要再被规则/改写脚本处理，避免自触发 */
      'X-Surge-Skip-Scripting': 'true'
    };
    if (o.cookie) headers['Cookie'] = o.cookie;
    if (o.headers) {
      for (var k in o.headers) {
        if (Object.prototype.hasOwnProperty.call(o.headers, k)) headers[k] = o.headers[k];
      }
    }
    http({
      method: o.method || 'get',
      url: o.url,
      headers: headers,
      body: o.body,
      full: o.full,
      rawCookie: o.rawCookie,
      timeout: o.timeout || 12
    }, function (err, resp, data) {
      if (err) return cb(esc(err));
      var json = null;
      try { json = JSON.parse(data); } catch (e) { json = null; }
      cb(null, {
        status: resp ? resp.status : 0,
        headers: resp ? resp.headers : null,
        text: data,
        json: json
      });
    });
  }

  /* ------------------------------------------------------------ Cookie 处理 */
  function headerList(h) {
    var out = [];
    if (!h) return out;
    if (Object.prototype.toString.call(h) === '[object Array]') {
      for (var i = 0; i < h.length; i++) {
        if (h[i] && h[i].field !== undefined) {
          out.push({ field: String(h[i].field).toLowerCase(), value: String(h[i].value) });
        }
      }
      return out;
    }
    for (var k in h) {
      if (!Object.prototype.hasOwnProperty.call(h, k)) continue;
      var v = h[k];
      if (Object.prototype.toString.call(v) === '[object Array]') {
        for (var j = 0; j < v.length; j++) out.push({ field: k.toLowerCase(), value: String(v[j]) });
      } else {
        out.push({ field: k.toLowerCase(), value: String(v) });
      }
    }
    return out;
  }

  /* 从响应头收集 Set-Cookie；headers 为对象或 full-header-mode 的数组都能处理 */
  function pickCookies(resp, jumpUrl) {
    var jar = {};
    var list = headerList(resp && resp.headers);
    for (var i = 0; i < list.length; i++) {
      if (list[i].field !== 'set-cookie') continue;
      var parts = list[i].value.split(/,\s*(?=[^=;,\s]+=)/);
      for (var j = 0; j < parts.length; j++) {
        var pair = parts[j].split(';')[0] || '';
        var eq = pair.indexOf('=');
        if (eq <= 0) continue;
        var name = pair.slice(0, eq).replace(/^\s+|\s+$/g, '');
        var val = pair.slice(eq + 1).replace(/^\s+|\s+$/g, '');
        if (name && val) jar[name] = val;
      }
    }
    /* 兜底：登录接口成功时返回的跳转 URL 查询串里带有同一批票据 */
    if (jumpUrl) {
      var q = String(jumpUrl).split('?')[1] || '';
      var segs = q.split('&');
      for (var s = 0; s < segs.length; s++) {
        var kv = segs[s].split('=');
        if (kv.length < 2) continue;
        var key = decodeURIComponent(kv[0]);
        if (!/^(SESSDATA|bili_jct|DedeUserID|DedeUserID__ckMd5|sid)$/i.test(key)) continue;
        if (jar[key]) continue;
        var value = kv.slice(1).join('=');
        try { value = decodeURIComponent(value); } catch (e) {}
        jar[key] = value;
      }
    }
    return jar;
  }
  function cookieString(jar) {
    var keys = ['SESSDATA', 'bili_jct', 'DedeUserID', 'DedeUserID__ckMd5', 'sid'];
    var out = [];
    for (var i = 0; i < keys.length; i++) {
      if (jar[keys[i]]) out.push(keys[i] + '=' + jar[keys[i]]);
    }
    return out.join('; ');
  }
  function hasTicket(jar) { return !!(jar && jar.SESSDATA && jar.bili_jct); }
  function csrfOf(cookie) {
    var m = /(?:^|;\s*)bili_jct=([^;]+)/.exec(String(cookie || ''));
    return m ? m[1] : '';
  }
  function maskCookie(cookie) {
    var s = esc(cookie);
    if (s.length <= 16) return s ? '(已设置)' : '(无)';
    return s.slice(0, 6) + '...' + s.slice(-4) + '（共 ' + s.length + ' 字符）';
  }
  function loadCk() {
    var o = jget(K.ck);
    if (o && o.cookie) return o;
    return null;
  }
  /* 校验通过：刷新时间戳；校验失效：打上 invalid 标记，下次打开 B站 直接重新出码 */
  function _markChecked(ok, user) {
    var o = loadCk();
    if (!o) return;
    o.checkedAt = nowSec();
    if (ok) {
      o.invalid = false;
      delete o.err;
      if (user) { o.uname = user.uname; o.mid = user.mid; }
    } else {
      o.invalid = true;
    }
    jset(K.ck, o);
  }

  function saveCk(cookie, extra) {
    var o = loadCk() || {};
    o.cookie = cookie;
    o.at = nowSec();
    o.invalid = false;      /* 新登录态一律清掉失效标记 */
    o.checkedAt = o.at;
    if (extra) for (var k in extra) if (Object.prototype.hasOwnProperty.call(extra, k)) o[k] = extra[k];
    jset(K.ck, o);
    return o;
  }

  /* ------------------------------------------------------------ B站 接口 */
  function apiNav(cookie, cb) {
    breq({ url: API.main + '/x/web-interface/nav', cookie: cookie }, function (err, r) {
      if (err) return cb('网络错误：' + err);
      var j = r.json;
      if (!j) return cb('登录态校验失败：返回内容无法解析');
      if (j.code !== 0 || !j.data || !j.data.isLogin) {
        return cb('登录态已失效' + (j.message ? '（' + j.message + '）' : ''));
      }
      var d = j.data;
      cb(null, {
        uname: d.uname || '',
        mid: d.mid || 0,
        coins: typeof d.money === 'number' ? d.money : null,
        level: (d.level_info && d.level_info.current_level) || 0,
        vip: d.vipStatus === 1
      });
    });
  }

  function apiSignInfo(cookie, cb) {
    breq({
      url: API.live + '/xlive/web-ucenter/v1/sign/WebGetSignInfo',
      cookie: cookie,
      referer: 'https://link.bilibili.com/p/center/index'
    }, function (err, r) {
      if (err) return cb('网络错误：' + err);
      var j = r.json;
      if (!j || j.code !== 0) return cb('直播签到状态查询失败' + (j && j.message ? '（' + j.message + '）' : ''));
      var d = j.data || {};
      cb(null, {
        status: num(d.status, 0),
        text: esc(d.text),
        hadDays: num(d.hadSignDays, 0),
        allDays: num(d.allDays, 0)
      });
    });
  }

  function apiDoSign(cookie, cb) {
    breq({
      url: API.live + '/xlive/web-ucenter/v1/sign/DoSign',
      cookie: cookie,
      referer: 'https://link.bilibili.com/p/center/index'
    }, function (err, r) {
      if (err) return cb('网络错误：' + err);
      var j = r.json;
      if (!j) return cb('直播签到失败：返回内容无法解析');
      if (j.code === 0) {
        var d = j.data || {};
        return cb(null, {
          ok: true,
          text: esc(d.text) || '签到成功',
          hadDays: num(d.hadSignDays, 0),
          allDays: num(d.allDays, 0)
        });
      }
      if (j.code === 1011040) return cb(null, { ok: true, text: '今日已签到', already: true });
      /* B站已下线直播签到活动：识别为跳过，不计失败 */
      if (j.message && /下线|已结束|不可用|不支持/.test(j.message)) {
        return cb(null, { ok: true, retired: true, text: esc(j.message) });
      }
      cb(null, { ok: false, code: j.code, text: esc(j.message) || '签到失败' });
    });
  }

  function apiReward(cookie, cb) {
    breq({
      url: API.main + '/x/member/web/exp/reward',
      cookie: cookie,
      referer: 'https://account.bilibili.com/account/home'
    }, function (err, r) {
      if (err) return cb('网络错误：' + err);
      var j = r.json;
      if (!j || j.code !== 0) return cb('每日任务查询失败' + (j && j.message ? '（' + j.message + '）' : ''));
      var d = j.data || {};
      cb(null, { login: !!d.login, watch: !!d.watch, coins: !!d.coins, share: !!d.share });
    });
  }

  function apiPopular(cookie, cb) {
    breq({ url: API.main + '/x/web-interface/popular?ps=5&pn=1', cookie: cookie }, function (err, r) {
      if (err) return cb('网络错误：' + err);
      var list = (r.json && r.json.data && r.json.data.list) || [];
      for (var i = 0; i < list.length; i++) {
        if (list[i] && list[i].aid) {
          return cb(null, { aid: list[i].aid, title: esc(list[i].title) });
        }
      }
      cb('未取到可操作的视频');
    });
  }

  function apiShare(cookie, aid, cb) {
    var csrf = csrfOf(cookie);
    if (!csrf) return cb('Cookie 缺少 bili_jct，无法执行分享任务');
    var body = 'aid=' + aid + '&eab_x=2&ramval=0&source=pc_client_normal&ga=1&csrf=' +
               encodeURIComponent(csrf);
    breq({
      method: 'post',
      url: API.main + '/x/web-interface/share/add',
      cookie: cookie,
      body: body,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      referer: 'https://www.bilibili.com/video/av' + aid
    }, function (err, r) {
      if (err) return cb('网络错误：' + err);
      var j = r.json;
      if (j && j.code === 0) return cb(null, { ok: true, text: '分享成功' });
      cb(null, { ok: false, text: (j && esc(j.message)) || '分享失败', code: j ? j.code : -1 });
    });
  }

  function apiCoin(cookie, aid, n, cb, selectLike) {
    var csrf = csrfOf(cookie);
    if (!csrf) return cb('Cookie 缺少 bili_jct，无法执行投币任务');
    var body = 'aid=' + aid + '&multiply=' + n + '&select_like=' + (selectLike ? 1 : 0) +
               '&cross_domain=true&source=web_normal&eab_x=1&ramval=6&ga=1&csrf=' +
               encodeURIComponent(csrf);
    breq({
      method: 'post',
      url: API.main + '/x/web-interface/coin/add',
      cookie: cookie,
      body: body,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      referer: 'https://www.bilibili.com/video/av' + aid
    }, function (err, r) {
      if (err) return cb('网络错误：' + err);
      var j = r.json;
      if (j && j.code === 0) return cb(null, { ok: true, text: '投币 ' + n + ' 枚成功' });
      cb(null, { ok: false, text: (j && esc(j.message)) || '投币失败', code: j ? j.code : -1 });
    });
  }

  /* ------------------------------------------------- 纯 JS SHA-256（FIPS 180-4，免依赖） */
  var SHA256 = (function () {
    var K256 = [
      0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
      0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
      0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
      0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
      0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
      0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
      0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
      0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
    ];
    function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }
    /* bytes: Array<number>（0-255）→ Array<number>（32 字节摘要） */
    function digest(bytes) {
      var l = bytes.length;
      var bitLenHi = Math.floor(l / 0x20000000);
      var bitLenLo = (l << 3) >>> 0;
      var padded = bytes.slice();
      padded.push(0x80);
      while (padded.length % 64 !== 56) padded.push(0);
      padded.push((bitLenHi >>> 24) & 0xff, (bitLenHi >>> 16) & 0xff,
                  (bitLenHi >>> 8) & 0xff, bitLenHi & 0xff,
                  (bitLenLo >>> 24) & 0xff, (bitLenLo >>> 16) & 0xff,
                  (bitLenLo >>> 8) & 0xff, bitLenLo & 0xff);
      var H = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
               0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
      var w = new Array(64);
      for (var off = 0; off < padded.length; off += 64) {
        for (var t = 0; t < 16; t++) {
          w[t] = ((padded[off + t * 4] << 24) | (padded[off + t * 4 + 1] << 16) |
                  (padded[off + t * 4 + 2] << 8) | padded[off + t * 4 + 3]) >>> 0;
        }
        for (t = 16; t < 64; t++) {
          var s0 = rotr(w[t - 15], 7) ^ rotr(w[t - 15], 18) ^ (w[t - 15] >>> 3);
          var s1 = rotr(w[t - 2], 17) ^ rotr(w[t - 2], 19) ^ (w[t - 2] >>> 10);
          w[t] = (w[t - 16] + s0 + w[t - 7] + s1) >>> 0;
        }
        var a = H[0], b = H[1], c = H[2], d = H[3],
            e2 = H[4], f = H[5], g = H[6], h = H[7];
        for (t = 0; t < 64; t++) {
          var S1 = rotr(e2, 6) ^ rotr(e2, 11) ^ rotr(e2, 25);
          var ch = (e2 & f) ^ (~e2 & g);
          var temp1 = (h + S1 + ch + K256[t] + w[t]) >>> 0;
          var S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
          var maj = (a & b) ^ (a & c) ^ (b & c);
          var temp2 = (S0 + maj) >>> 0;
          h = g; g = f; f = e2; e2 = (d + temp1) >>> 0;
          d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
        }
        H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
        H[4] = (H[4] + e2) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
      }
      return H;
    }
    /* utf8 字符串 → 字节数组 */
    function utf8Bytes(s) {
      var out = [];
      for (var i = 0; i < s.length; i++) {
        var code = s.charCodeAt(i);
        if (code < 0x80) out.push(code);
        else if (code < 0x800) { out.push(0xc0 | (code >> 6), 0x80 | (code & 63)); }
        else if (code >= 0xd800 && code <= 0xdbff && i + 1 < s.length) {
          var lo = s.charCodeAt(i + 1);
          if (lo >= 0xdc00 && lo <= 0xdfff) {
            var cp = 0x10000 + ((code - 0xd800) << 10) + (lo - 0xdc00);
            out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 63), 0x80 | ((cp >> 6) & 63), 0x80 | (cp & 63));
            i++;
          } else out.push(0xef, 0xbf, 0xbd);
        } else { out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 63), 0x80 | (code & 63)); }
      }
      return out;
    }
    function hexOf(words) {
      var hex = '';
      for (var i = 0; i < words.length; i++) {
        hex += (words[i] >>> 0).toString(16).padStart(8, '0');
      }
      return hex;
    }
    return {
      digestUtf8Hex: function (s) { return hexOf(digest(utf8Bytes(s))); },
      digestBytesHex: function (bytes) { return hexOf(digest(bytes)); }
    };
  })();

  /* ------------------------------------ RSA-OAEP-SHA256 correspondPath（B站固定公钥） */
  /* 明文 = "refresh_" + cookie/info 返回的毫秒时间戳；OAEP(SHA-256, MGF1-SHA-256, 空标签)；
   * 输出小写 hex。协议与已知答案向量对齐 bilibili-API-collect docs/login/cookie_refresh.md，
   * 模数经 karta correspond.rs known-answer 测试逐字节验证。 */
  var BILI_RSA = {
    /* 1024-bit 模数（128 字节，来自 B站官方 RSA 公钥 PEM） */
    N: 0xcb81dd8e02470656da04dd38544446e2a3412051cfe9adc6a330a5ef90228509684960970b91c3360ca29c49e1690ff8fa068cb9dfc6179d1e9585cb9424e847db1ef59f33e37dd4dca8ccfb7631ee9b4a92640d00c8204300152a0ab7cd802889d3445aec69918fe6022b534912e7b095be3424dad1ba81145e969b533181f1n,
    E: 0x10001n,
    K: 128,
    H: 32
  };
  function biliBytesToBig(bytes) {
    var v = 0n;
    for (var i = 0; i < bytes.length; i++) v = (v << 8n) | BigInt(bytes[i]);
    return v;
  }
  function biliModPow(base, exp, mod) {
    var r = 1n;
    base %= mod;
    while (exp > 0n) {
      if (exp & 1n) r = (r * base) % mod;
      base = (base * base) % mod;
      exp >>= 1n;
    }
    return r;
  }
  function biliMg1(seedBytes, len) {
    var out = [];
    var counter = 0;
    while (out.length < len) {
      var blk = seedBytes.slice();
      blk.push((counter >>> 24) & 0xff, (counter >>> 16) & 0xff, (counter >>> 8) & 0xff, counter & 0xff);
      var hx = SHA256.digestBytesHex(blk);
      for (var i = 0; i < 64 && out.length < len; i += 2) {
        out.push(parseInt(hx.substr(i, 2), 16));
      }
      counter++;
    }
    return out;
  }
  /* OAEP 编码后 raw RSA，输出定长 K*2 小写 hex */
  function biliCorrespondPath(timestampMs) {
    var msg = [];
    var mStr = 'refresh_' + timestampMs;
    for (var i = 0; i < mStr.length; i++) msg.push(mStr.charCodeAt(i));
    var k = BILI_RSA.K, h = BILI_RSA.H;
    if (msg.length > k - 2 * h - 2) throw new Error('OAEP: msg too long');
    /* 确定性伪随机 seed（手机 JSC 无 crypto.getRandomValues；取时间+已存态混合，OAEP 安全性对单次加密不依赖 seed 熵，协议侧仅要求不可预测以抗重放，此处时间戳本身已参与明文） */
    var seedSrc = '' + Date.now() + '|' + timestampMs + '|' + Math.random();
    var seedHex = SHA256.digestUtf8Hex(seedSrc);
    var seed = [];
    for (i = 0; i < h; i++) seed.push(parseInt(seedHex.substr(i * 2, 2), 16));
    /* DB = lHash || PS || 0x01 || msg；PS 长度 = k - len(msg) - 2h - 2 */
    var db = [];
    var lHashHex = SHA256.digestBytesHex([]);
    for (i = 0; i < h; i++) db.push(parseInt(lHashHex.substr(i * 2, 2), 16));
    var psLen = k - msg.length - 2 * h - 2;
    for (i = 0; i < psLen; i++) db.push(0);
    db.push(0x01);
    for (i = 0; i < msg.length; i++) db.push(msg[i]);
    var dbMask = biliMg1(seed, db.length);
    var maskedDb = [];
    for (i = 0; i < db.length; i++) maskedDb.push(db[i] ^ dbMask[i]);
    var seedMask = biliMg1(maskedDb, h);
    var maskedSeed = [];
    for (i = 0; i < h; i++) maskedSeed.push(seed[i] ^ seedMask[i]);
    var em = [0x00];
    for (i = 0; i < h; i++) em.push(maskedSeed[i]);
    for (i = 0; i < maskedDb.length; i++) em.push(maskedDb[i]);
    var ct = biliModPow(biliBytesToBig(em), BILI_RSA.E, BILI_RSA.N);
    var hex = ct.toString(16);
    while (hex.length < 2 * k) hex = '0' + hex;
    return hex;
  }

  /* -------------------------------------------------------- 免扫码自动续期 */
  /* 流程（bilibili-API-collect docs/login/cookie_refresh.md）：
   * 1) GET  /x/passport-login/web/cookie/info?csrf=<bili_jct>  → data.refresh / data.timestamp(ms)
   * 2) correspondPath = RSA-OAEP("refresh_"+timestamp) → GET www.bilibili.com/correspond/1/<path>
   *    从 HTML <div id="1-name"> 提取 refresh_csrf
   * 3) POST /x/passport-login/web/cookie/refresh  (csrf=旧bili_jct, refresh_csrf, source=main_web,
   *    refresh_token=旧token) → Set-Cookie 新凭据 + data.refresh_token 新token
   * 4) POST /x/passport-login/web/confirm/refresh (csrf=新bili_jct, refresh_token=旧token)
   * 刷新需在 checkin 前完成；confirm 必须在 refresh 后 24h 内。 */
  var BILI_REFRESH = { KEY: 'bili_rt_v1', MIN_GAP_HOURS: 12 };

  function extractRefreshCsrf(html) {
    var m = /<div[^>]*id=["']1-name["'][^>]*>([\s\S]*?)<\/div>/i.exec(String(html || ''));
    if (!m) return '';
    return esc(m[1]).trim();
  }

  function pickSetCookieValue(resp, name) {
    var list = headerList(resp && resp.headers);
    var v = '';
    for (var i = 0; i < list.length; i++) {
      if (list[i].field !== 'set-cookie') continue;
      var m = new RegExp('(?:^|;\\s*)' + name + '=([^;]+)').exec(list[i].value);
      if (m) v = m[1];
    }
    return v;
  }

  /* 合并新旧 cookie jar → cookie 字符串（新值优先） */
  function mergeCookie(oldCk, overrides) {
    var jar = {};
    var re = /(?:^|;\s*)([^=;]+)=([^;]*)/g, m;
    while ((m = re.exec(String(oldCk || '')))) jar[m[1].trim()] = m[2];
    var o = overrides || {};
    var keys = ['SESSDATA', 'bili_jct', 'DedeUserID', 'DedeUserID__ckMd5', 'sid'];
    for (var i = 0; i < keys.length; i++) {
      if (o[keys[i]]) jar[keys[i]] = o[keys[i]];
    }
    return cookieString(jar);
  }

  function cookieRefreshState() { return jget(BILI_REFRESH.KEY) || {}; }
  function cookieRefreshSave(o) { jset(BILI_REFRESH.KEY, o); }

  /* 主流程：需要时刷新登录态并持久化；cb(err, {cookie, refreshed, skip}) */
  function ensureFreshCookie(cookie, refreshToken, cb) {
    breq({
      url: API.pass + '/x/passport-login/web/cookie/info?csrf=' + encodeURIComponent(csrfOf(cookie)),
      cookie: cookie
    }, function (err, r) {
      if (err) return cb('查询刷新状态失败：' + err);
      var j = r.json;
      if (!j || j.code !== 0 || !j.data) return cb('刷新状态接口异常' + (j && j.message ? '（' + j.message + '）' : ''));
      if (!j.data.refresh) return cb(null, { cookie: cookie, refreshed: false, skip: true });
      var ts = num(j.data.timestamp, 0);
      if (!ts) return cb('服务端未返回刷新时间戳');
      var path;
      try { path = biliCorrespondPath(ts); } catch (e) { return cb('correspondPath 生成失败：' + e); }
      breq({
        url: 'https://www.bilibili.com/correspond/1/' + path,
        cookie: cookie
      }, function (err2, r2) {
        if (err2) return cb('correspond 页面请求失败：' + err2);
        var refreshCsrf = extractRefreshCsrf(r2.text);
        if (!refreshCsrf) return cb('correspond 页面未返回 refresh_csrf（路径可能已过期）');
        breq({
          url: API.pass + '/x/passport-login/web/cookie/refresh',
          method: 'post',
          cookie: cookie,
          body: 'csrf=' + encodeURIComponent(csrfOf(cookie)) +
                '&refresh_csrf=' + encodeURIComponent(refreshCsrf) +
                '&source=main_web' +
                '&refresh_token=' + encodeURIComponent(refreshToken || ''),
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          full: true,
          rawCookie: true,
          timeout: 15
        }, function (err3, r3) {
          if (err3) return cb('刷新请求失败：' + err3);
          var j3 = r3.json;
          if (!j3 || j3.code !== 0 || !j3.data) {
            return cb('刷新失败' + (j3 && j3.message ? '（' + j3.message + '）' : '') + ' code=' + (j3 ? j3.code : ''));
          }
          var newToken = esc(j3.data.refresh_token);
          var newCk = {
            SESSDATA: pickSetCookieValue(r3.resp, 'SESSDATA'),
            bili_jct: pickSetCookieValue(r3.resp, 'bili_jct'),
            DedeUserID: pickSetCookieValue(r3.resp, 'DedeUserID'),
            DedeUserID__ckMd5: pickSetCookieValue(r3.resp, 'DedeUserID__ckMd5'),
            sid: pickSetCookieValue(r3.resp, 'sid')
          };
          if (!newCk.SESSDATA || !newCk.bili_jct) return cb('刷新成功但未取到新 Cookie（SESSDATA/bili_jct 缺失）');
          var merged = mergeCookie(cookie, newCk);
          /* confirm 用新 csrf + 旧 refresh_token */
          breq({
            url: API.pass + '/x/passport-login/web/confirm/refresh',
            method: 'post',
            cookie: merged,
            body: 'csrf=' + encodeURIComponent(newCk.bili_jct) +
                  '&refresh_token=' + encodeURIComponent(refreshToken || ''),
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            timeout: 15
          }, function (err4, r4) {
            if (err4) return cb('确认刷新失败：' + err4);
            var j4 = r4.json;
            if (!j4 || j4.code !== 0) {
              return cb('确认刷新失败' + (j4 && j4.message ? '（' + j4.message + '）' : ''));
            }
            /* 持久化：新 cookie + 新 refresh_token；顺带清掉失效标记 */
            var o = saveCk(merged, { refreshToken: newToken, ts: newToken ? nowSec() : 0 });
            if (loadCk() && loadCk().uname) o.uname = loadCk().uname;
            jset(K.ck, o);
            cookieRefreshSave({ at: nowSec() });
            cb(null, { cookie: merged, refreshed: true, skip: false });
          });
        });
      });
    });
  }

  /* 签到前入口：有登录态且距上次刷新满 12h 才检查；失败不阻塞签到 */
  function refreshIfNeeded(cb) {
    var s = loadCk();
    if (!s || !s.cookie) return cb(null, null);
    var last = cookieRefreshState();
    if (last.at && (nowSec() - last.at) < BILI_REFRESH.MIN_GAP_HOURS * 3600) return cb(null, null);
    var rt = esc(s.refreshToken);
    if (!rt) return cb(null, null); /* 旧登录无 token，只能重扫 */
    ensureFreshCookie(s.cookie, rt, function (err, res) {
      if (err) {
        log('[bili] 自动续期失败（不阻塞签到）：' + err);
        return cb(null, null);
      }
      if (res && res.refreshed) {
        log('[bili] Cookie 已自动续期');
        notify('B站自动续期', '登录态已静默刷新', '有效期已重置，无需重新扫码。');
      }
      cb(null, res);
    });
  }

  /* -------------------------------------------------------- 扫码登录 */
  function qrGenerate(cb, to) {
    breq({
      url: API.pass + '/x/passport-login/web/qrcode/generate?source=main-fe-header',
      timeout: to || 12
    }, function (err, r) {
      if (err) return cb('生成二维码失败：' + err);
      var j = r.json;
      if (!j || j.code !== 0 || !j.data || !j.data.qrcode_key) {
        return cb('生成二维码失败' + (j && j.message ? '（' + j.message + '）' : ''));
      }
      cb(null, { key: j.data.qrcode_key, url: j.data.url, ts: nowSec() });
    });
  }

  function qrPoll(key, cb, to) {
    breq({
      url: API.pass + '/x/passport-login/web/qrcode/poll?qrcode_key=' +
           encodeURIComponent(key) + '&source=main-fe-header',
      full: true,
      rawCookie: true,
      timeout: to || 12
    }, function (err, r) {
      if (err) return cb('轮询失败：' + err);
      var j = r.json;
      if (!j) return cb('轮询失败：返回内容无法解析');
      var d = j.data || {};
      var jump = esc(d.url);
      var rt = esc(d.refresh_token);
      if (!rt && jump) {
        var m = /[?&]refresh_token=([^&]*)/.exec(jump);
        if (m) { try { rt = decodeURIComponent(m[1]); } catch (e) { rt = m[1]; } }
      }
      cb(null, {
        code: num(d.code, -1),
        message: esc(d.message),
        jumpUrl: jump,
        refreshToken: rt,
        resp: r
      });
    });
  }

  function renderQr(text) {
    var out = { text: '', png: '' };
    if (typeof QRLIB === 'undefined' || !QRLIB) return out;
    try {
      var m = QRLIB.qr_matrix(text, 'L');
      out.text = QRLIB.qr_to_halfblock ? QRLIB.qr_to_halfblock(m) : QRLIB.qr_to_text(m);
      out.png = QRLIB.qr_to_png_base64 ? QRLIB.qr_to_png_base64(m, 6) : '';
      out.size = m.size;
    } catch (e) {
      log('二维码渲染失败：' + e);
    }
    return out;
  }

  /* -------------------------------------------------------- 签到主流程 */
  function runSteps(list, ctx, done) {
    var i = 0;
    function next() {
      if (i >= list.length) return done(null, ctx);
      var fn = list[i++];
      try {
        fn(ctx, function (err) {
          if (err) return done(err, ctx);
          next();
        });
      } catch (e) {
        done('执行异常：' + esc(e && e.message ? e.message : e), ctx);
      }
    }
    next();
  }

  function histLoad() { return jget(K.hist) || {}; }

  function doCheckin(c, manual, cb) {
    var ctx = { conf: c, lines: [], cookie: '', user: null, live: '', reward: null, tasks: [], failed: false, ran: false };

    runSteps([
      /* 1. 取登录态 */
      function (x, next) {
        if (c.cookie) { x.cookie = c.cookie; x.src = '模块参数'; return next(); }
        var s = loadCk();
        if (s && s.cookie) { x.cookie = s.cookie; x.src = '扫码登录'; return next(); }
        return next('NO_COOKIE');
      },
      /* 2. 校验登录态 */
      function (x, next) {
        apiNav(x.cookie, function (err, info) {
          if (err) { x.authErr = err; return next('AUTH'); }
          x.user = info;
          next();
        });
      },
      /* 3. 直播签到 */
      function (x, next) {
        if (!c.auto) { x.live = '直播签到：已关闭（开启自动签到后执行）'; return next(); }
        apiSignInfo(x.cookie, function (err, info) {
          if (err) { x.live = '直播签到：状态查询失败（' + err + '）'; x.failed = true; return next(); }
          if (info.status === 1) {
            x.live = '直播签到：今日已签（本月 ' + info.hadDays + '/' + info.allDays + '）';
            x.liveSigned = true;
            return next();
          }
          apiDoSign(x.cookie, function (err2, res) {
            if (err2) { x.live = '直播签到：失败（' + err2 + '）'; x.failed = true; return next(); }
            if (res && res.ok) {
              x.liveSigned = true;
              if (res.retired) {
                x.live = '直播签到：B站已下线该活动，已自动跳过';
              } else {
                x.live = '直播签到：成功' + (res.already ? '（今日已签）' :
                         '（本月 ' + res.hadDays + '/' + res.allDays + (res.text ? '，' + res.text : '') + '）');
              }
            } else {
              x.live = '直播签到：失败' + (res && res.text ? '（' + res.text + '）' : '');
              x.failed = true;
            }
            next();
          });
        });
      },
      /* 4. 每日任务状态 */
      function (x, next) {
        apiReward(x.cookie, function (err, t) {
          if (err) { x.tasks.push('每日任务：查询失败（' + err + '）'); return next(); }
          x.reward = t;
          x.tasks.push('每日任务：登录' + (t.login ? '✓' : '✗') + ' 观看' + (t.watch ? '✓' : '✗') +
                       ' 投币' + (t.coins ? '✓' : '✗') + ' 分享' + (t.share ? '✓' : '✗'));
          next();
        });
      },
      /* 5. 可选：分享任务 */
      function (x, next) {
        if (!c.share) return next();
        if (!x.reward) { x.tasks.push('分享任务：跳过（任务状态未知）'); return next(); }
        if (x.reward.share) { x.tasks.push('分享任务：已完成'); return next(); }
        apiPopular(x.cookie, function (err, v) {
          if (err) { x.tasks.push('分享任务：跳过（' + err + '）'); return next(); }
          apiShare(x.cookie, v.aid, function (err2, res) {
            x.tasks.push('分享任务：' + (err2 ? '失败（' + err2 + '）' : (res.ok ? '成功' : '失败（' + res.text + '）')));
            if (!res || !res.ok) x.failed = true;
            next();
          });
        });
      },
      /* 6. 可选：投币任务 */
      function (x, next) {
        if (!c.coin || c.coin <= 0) return next();
        if (!x.reward) { x.tasks.push('投币任务：跳过（任务状态未知）'); return next(); }
        if (x.reward.coins) { x.tasks.push('投币任务：已完成'); return next(); }
        apiPopular(x.cookie, function (err, v) {
          if (err) { x.tasks.push('投币任务：跳过（' + err + '）'); return next(); }
          apiCoin(x.cookie, v.aid, c.coin, function (err2, res) {
            x.tasks.push('投币任务：' + (err2 ? '失败（' + err2 + '）' : (res.ok ? '成功（投出 ' + c.coin + ' 枚）' : '失败（' + res.text + '）')));
            if (!res || !res.ok) x.failed = true;
            next();
          });
        });
      }
    ], ctx, function (err) {
      if (err === 'NO_COOKIE') {
        ctx.result = 'no_cookie';
        ctx.lines.push('未找到登录态，请打开 Surge 策略选择页，点按「B站扫码登录」面板扫码。');
      } else if (err === 'AUTH') {
        ctx.result = 'auth_failed';
        ctx.lines.push('登录态不可用：' + ctx.authErr);
        ctx.lines.push('请点按「B站扫码登录」面板重新扫码。');
      } else if (err) {
        ctx.result = 'error';
        ctx.lines.push('执行中断：' + err);
      } else {
        ctx.result = 'done';
        ctx.lines.push('账号：' + (ctx.user.uname || '未知') + '（UID ' + ctx.user.mid + '，Lv' + ctx.user.level + '）');
        ctx.lines.push(ctx.live);
        for (var i = 0; i < ctx.tasks.length; i++) ctx.lines.push(ctx.tasks[i]);
        if (ctx.user.coins !== null) ctx.lines.push('硬币余额：' + ctx.user.coins);
      }
      ctx.ran = true;
      ctx.at = nowSec();

      if (ctx.result === 'done' || ctx.result === 'auth_failed' || ctx.result === 'no_cookie') {
        var h = histLoad();
        h.date = ymd();
        h.at = ctx.at;
        h.result = ctx.result;
        h.user = ctx.user ? (ctx.user.uname || '') : '';
        h.live = ctx.live || '';
        h.tasks = ctx.tasks || [];
        h.lines = ctx.lines;
        h.auto = !manual;
        jset(K.hist, h);
      }
      log('[bili] ' + ctx.lines.join(' / '));
      cb(ctx);
    });
  }

  function checkinNotify(ctx, c) {
    var title = 'B站签到';
    var sub = '';
    var body = ctx.lines.join('\n');
    if (ctx.result === 'done') {
      sub = ctx.failed ? '部分完成' : '已完成';
    } else if (ctx.result === 'auth_failed' || ctx.result === 'no_cookie') {
      sub = '需要重新登录';
    } else {
      sub = '失败';
    }
    try {
      if (typeof globalThis.__biliPulse === 'function') {
        var pSt = ctx.result === 'done'
          ? (ctx.failed ? 'warn' : 'ok')
          : ((ctx.result === 'auth_failed' || ctx.result === 'no_cookie') ? 'expired' : 'fail');
        globalThis.__biliPulse(pSt, sub + (ctx.user && ctx.user.coins !== null ? (' · 硬币' + ctx.user.coins) : ''));
      }
    } catch (e) {}
    /* 失败通知可由参数关闭（覆盖未登录、登录失效、网络异常与部分失败）；成功或今日已完成始终提示 */
    var isFail = (ctx.result !== 'done') || ctx.failed;
    if (isFail && !c.notifyFail) {
      log('[bili] 失败通知已关闭，跳过通知');
      return;
    }
    notify(title, sub, body);
  }

  function autoFlow(c, manual) {
    var h = histLoad();
    if (!manual && c.auto === false) {
      log('[bili] 自动签到已关闭，跳过');
      return finish();
    }
    if (!manual && h.date === ymd() && h.auto) {
      log('[bili] 今日已自动执行过，跳过');
      return finish();
    }
    /* 先尝试免扫码续期（cookie/info 判定需要才走，失败不阻塞） */
    refreshIfNeeded(function (_e, res) {
      if (res && res.cookie) c.cookie = res.cookie; /* 用续期后的新 Cookie 签到 */
      doCheckin(c, manual, function (ctx) {
        checkinNotify(ctx, c);
        if (manual) finish();
        else finish();
      });
    });
  }

  /* -------------------------------------------------------- 二维码状态 */
  function qrState() { return jget(K.qr); }
  function qrSave(o) { jset(K.qr, o); }
  function qrClear() { jset(K.qr, {}); }
  function lastTip() { var o = jget(K.tip) || {}; return num(o.at, 0); }
  function markTip() { jset(K.tip, { at: nowSec() }); }

  function reqHost() {
    try { return ($request && $request.hostname) ? String($request.hostname) : ''; } catch (e) { return ''; }
  }
  function markSeen(act) {
    var t = nowSec();
    var o = jget(K.seen);
    if (o && o.act === act && (t - num(o.at, 0)) < 10) return;
    var rec = { at: t, host: reqHost(), act: act };
    var old = o || {};
    if (act === 'seen') { rec.prevAt = num(old.at, 0); rec.prevHost = esc(old.host); rec.prevAct = esc(old.act); }
    jset(K.seen, rec);
  }

  function postQrNotify(png, qrUrl) {
    var opt = { 'media-base64': png, 'media-base64-mime': 'image/png' };
    if (qrUrl) { opt.openUrl = qrUrl; opt['open-url'] = qrUrl; }
    notify('B站扫码登录', '点击或扫码确认登录（约 3 分钟有效）',
      '扫完或点开确认后，本机将自动保存登录态。也可在插件参数中直接粘贴 Cookie。', opt);
    markTip();
  }

  /* 生成二维码并缓存；cb(err, state) */
  function issueQr(cb, to) {
    qrGenerate(function (err, q) {
      if (err) return cb(err);
      var art = renderQr(q.url);
      if (!art.png) return cb('二维码渲染失败');
      var st = { key: q.key, ts: q.ts, url: q.url, text: art.text, png: art.png, size: art.size };
      qrSave(st);
      cb(null, st);
    }, to);
  }

  /* 轮询二维码；成功则保存登录态。cb(err, res) */
  function pollQr(st, cb, to) {
    qrPoll(st.key, function (err, res) {
      if (err) { log('[bili] 轮询异常：' + err); return cb(err); }
      if (res.code === 0) {
        var jar = pickCookies(res.resp, res.jumpUrl);
        if (!hasTicket(jar)) {
          qrClear();
          notify('B站扫码登录', '登录未完成', '扫码已确认，但未取到完整登录态。请重新打开哔哩哔哩 App 再扫一次。');
          return cb(null, res);
        }
        var ck = cookieString(jar);
        apiNav(ck, function (err2, user) {
          var extra = { refreshToken: res.refreshToken, ts: res.refreshToken ? nowSec() : 0 };
          if (!err2 && user) { extra.uname = user.uname; extra.mid = user.mid; }
          saveCk(ck, extra);
          qrClear();
          notify('B站扫码登录', '登录成功',
            '账号：' + ((user && user.uname) || '已保存') +
            (user ? '（UID ' + user.mid + '，Lv' + user.level + '）' : '') +
            '\n登录态已保存到本机，有效期约 ' + CK_DAYS + ' 天。');
          cb(null, res);
        });
        return;
      }
      if (res.code === 86038) { qrClear(); return cb(null, res); }
      if (res.code === 86090 && !st.scanned) {
        st.scanned = true;
        qrSave(st);
        notify('B站扫码登录', '已扫码', '请在哔哩哔哩 App 内完成确认。');
      }
      cb(null, res);
    }, to);
  }

  /* 规则脚本返回：永远不匹配，只借道触发动作，不影响分流 */
  function ruleDone() { finish({ matched: false }); }

  /* 手动（长按脚本）：强制出码。修复：出码后自轮询直至确认/过期，
   * 不再依赖打开 B站 App 的 trigger 借道触发（该路径从未接线）。 */
  function manualScan(_c) {
    issueQr(function (err, st) {
      if (err) {
        notify('B站扫码登录', '生成失败', String(err));
        return finish();
      }
      postQrNotify(st.png, st.url);
      pollQrLoop(st, 0);
    });
  }

  /* 自轮询：3 秒一次，最长 QR_TTL 秒；确认成功/二维码过期即止 */
  function pollQrLoop(st, n) {
    if (!st || !st.key) return finish();
    if (n > 0 && nowSec() - num(st.ts, 0) >= QR_TTL) {
      qrClear();
      notify('B站扫码登录', '二维码已过期', '请重新长按「B站扫码登录」生成新码。');
      return finish();
    }
    pollQr(st, function (err, res) {
      /* 已确认（code=0）或过期（86038）时 pollQr 内部已保存/清码并通知 */
      if (err) {
        /* 网络抖动：允许最多 3 次重试 */
        if (n < 3) return setTimeout(function () { pollQrLoop(st, n + 1); }, 3000);
        qrClear();
        notify('B站扫码登录', '轮询失败', String(err));
        return finish();
      }
      if (res && (res.code === 0 || res.code === 86038)) return finish();
      setTimeout(function () { pollQrLoop(st, n + 1); }, 3000);
    }, 8);
  }

  /* 手动：以通知方式给出状态 */
  function manualStatus(_c) {
    var s = loadCk();
    var h = histLoad();
    if (!s || !s.cookie) {
      notify('B站签到状态', '尚未登录',
        '打开哔哩哔哩 App 时会自动弹出登录二维码；也可长按脚本「B站扫码登录」强制出码。');
      return finish();
    }
    apiNav(s.cookie, function (err, user) {
      var lines = [];
      if (err) {
        lines.push('登录态不可用：' + err);
        lines.push('打开哔哩哔哩 App 会重新弹码，或用「B站扫码登录」强制出码。');
        notify('B站签到状态', '需要重新登录', lines.join('\n'));
        return finish();
      }
      lines.push('账号：' + (user.uname || '未知') + '（UID ' + user.mid + '，Lv' + user.level + '）');
      lines.push('硬币：' + (user.coins === null ? '未知' : user.coins) + (user.vip ? '　大会员' : ''));
      lines.push('登录态保存于：' + (s.at ? new Date(s.at * 1000).toLocaleString() : '未知'));
      if (h.date === ymd() && h.lines && h.lines.length) {
        lines.push('—— 今日执行 ——');
        for (var i = 0; i < h.lines.length; i++) {
          if (i === 0 && /^账号：/.test(h.lines[i])) continue;
          lines.push(h.lines[i]);
        }
        lines.push('时间：' + ymd(new Date(h.at * 1000)) + ' ' + hms(new Date(h.at * 1000)));
      } else {
        lines.push('今日尚未执行签到。');
      }
      notify('B站签到状态', '正常', lines.join('\n'));
      finish();
    });
  }

  /* 打开 B站（规则脚本触发）：未登录则弹二维码，已出码则轮询 */
  function triggerFlow(c) {
    var t = nowSec();
    if (busy()) return ruleDone();       /* 本脚本自身请求引发的再次进入 */
    markSeen('seen');
    /* 开关关闭：完全不自动弹码、不轮询，也不发任何通知（保持静默） */
    if (!c.autoQr) return ruleDone();
    /* 开关开启：每次打开 B站 都弹码，不区分是否已保存登录态 */
    var st = qrState();
    var fresh = st && st.key && st.png && (t - num(st.ts, 0)) < QR_TTL;
    if (fresh) {
      if (t - lastTip() >= RETIP_INTERVAL) postQrNotify(st.png, st.url);
      if (t - num(st.poll, 0) < 3) return ruleDone();
      st.poll = t;
      qrSave(st);
      return pollQr(st, function () { ruleDone(); }, HOT_TIMEOUT);
    }
    if (st && st.key) qrClear();
    issueQr(function (err, st2) {
      if (err) { log('[bili] 出码失败：' + err); return ruleDone(); }
      markSeen('tip');
      postQrNotify(st2.png, st2.url);
      ruleDone();
    }, HOT_TIMEOUT);
  }

  /* ---------------------------------------------------------------- 入口 */
  function main() {
    var c = conf();
    log('[bili] mode=' + c.mode + ' trigger=' + trigger() + ' auto=' + c.auto +
        ' share=' + c.share + ' coin=' + c.coin);
    try {
      if (c.mode === 'trigger') return triggerFlow(c);
      if (c.mode === 'scan') return manualScan(c);
      if (c.mode === 'status') return manualStatus(c);
      if (c.mode === 'manual') return autoFlow(c, true);
      return autoFlow(c, false);
    } catch (e) {
      log('[bili] 异常：' + (e && e.message ? e.message : e));
      if (c.mode === 'trigger') return ruleDone();
      return finish();
    }
  }

  return {
    main: main,
    _test: {
      conf: conf,
      pickCookies: pickCookies,
      cookieString: cookieString,
      hasTicket: hasTicket,
      csrfOf: csrfOf,
      headerList: headerList,
      ymd: ymd,
      num: num,
      maskCookie: maskCookie,
      renderQr: renderQr,
      doCheckin: doCheckin,
      triggerFlow: triggerFlow,
      manualScan: manualScan,
      manualStatus: manualStatus,
      apiNav: apiNav
    }
  };
})();

BILI_APP.main();
