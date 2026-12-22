// 随身本地控制面 v3 (http://loon.panel/)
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
const env=createEnv("LoonPanel"),DEF_URL="https://cp.cloudflare.com/generate_204",DEF_GRP=["🤖 AI 服务","🪙 加密货币","💳 海外支付","🎵 TikTok"],MN=["全局直连","自动分流","全局代理"];
const KH="loon_panel_net_history",KP="iospc.pulse.v1",KDS="loon_panel_direct_since",KDR="loon_panel_direct_reminded";
const MODES={direct:[0,"all_direct","全局直连"],filter:[1,"filter","自动分流"],proxy:[2,"all_proxy","全局代理"]};
const esc=s=>String(s??"").replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const msOf=v=>(+v>0&&Number.isFinite(+v)?Math.max(1500,Math.min(8000,Math.round(+v))):3500);
const boolOf=(v,fb=false)=>v==null||v===""?fb:typeof v==="boolean"?v:/^(1|true|yes|on)$/i.test(String(v).trim())?true:/^(0|false|no|off)$/i.test(String(v).trim())?false:fb;
const hdr=(hs,k)=>{const t=k.toLowerCase();for(const[x,v]of Object.entries(hs||{}))if(x.toLowerCase()===t)return String(v??"").trim();return""};
const okOri=o=>!o||/^http:\/\/(?:loon\.panel|(?:127\.0\.0\.1|localhost):9999)$/i.test(o);
const urlsOf=(r,m=3)=>String(r||"").split(/[\n,;]+/).map(s=>s.trim()).filter(s=>/^https?:\/\/\S+$/i.test(s)).slice(0,m);
const linksOf=r=>String(r||"").split(/[\n;]+/).map(s=>{const i=s.indexOf("|");return i>0?{label:s.slice(0,i).trim(),url:s.slice(i+1).trim()}:null}).filter(x=>x?.label&&/^(?:https?|loon|quantumult-x|shortcuts):\/\/\S+$/i.test(x.url)).slice(0,8);
const csrf=r=>String(r.method||"GET").toUpperCase()!=="POST"?[0,405,"Use POST"]:!okOri(hdr(r.headers,"Origin"))?[0,403,"Forbidden Origin"]:hdr(r.headers,"X-Panel-Action")!=="1"?[0,403,"Missing X-Panel-Action"]:[1,200,""];
function parseUrl(raw,rp){const s=String(raw||""),q={};try{const u=new URL(s.startsWith("http")?s:`http://loon.panel${s}`);u.searchParams.forEach((v,k)=>(q[k]=v));return{path:rp?.[0]==="/"?rp.split(/[?#]/)[0]:u.pathname,query:q}}catch{return{path:s.match(/^https?:\/\/[^/?#]+(\/[^?#]*)?/i)?.[1]||"/",query:q}}}
const maskIp=(ip,m)=>{const s=String(ip||"").trim();if(!s)return"N/A";if(!m)return s;const sp=s.includes(":")?":":".",p=s.split(sp).filter(Boolean);return p.length>=(sp===":"?3:4)?`${p.slice(0,3).join(sp)}${sp}*`:s};
function safeHost(raw){const t=String(raw||"").trim().toLowerCase().replace(/^https?:\/\//,"");if(!t||t[0]==="["||t.includes("@"))return[0,"禁止IPv6/非法主机(防SSRF)"];const h=t.split(/[/?#:]/)[0];if(!h||h.length>180||!/^[a-z0-9.-]+$/.test(h)||!h.includes(".")||/^\.|\.$/.test(h))return[0,"域名非法"];if(/^(localhost|loon\.panel)$|\.(local|internal|lan|home|arpa|localhost|localdomain)$/.test(h))return[0,"禁止内网域(防SSRF)"];const ip=h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);if(ip){const o=ip.slice(1).map(Number),[a,b]=o;if(o.some(n=>n>255))return[0,"IPv4非法"];if(!a||a===10||a===127||a>=224||(a===169&&b===254)||(a===172&&b>=16&&b<=31)||(a===192&&b===168)||(a===100&&b>=64&&b<=127))return[0,"禁止私网/环回IP(防SSRF)"];}return[1,h]}
function readCfg(){const p=(a,s,fb)=>env.arg(a,"")||env.get(s)||fb,g=String(p("FocusGroups","loon_panel_groups","")).trim();return{action:String(env.arg("Action","")).trim().toLowerCase(),ms:msOf(p("TimeoutMs","loon_panel_timeout",3500)),directUrl:String(p("DirectURL","loon_panel_direct",DEF_URL)).trim(),intranet:urlsOf(p("IntranetURL","edge_preflight_intranet",""),2),gateways:urlsOf(p("GatewayURLs","edge_preflight_gateways",""),3),maskIp:boolOf(p("MaskIP","edge_preflight_mask_ip",false)),recHist:boolOf(p("RecordHistory","loon_panel_record_history",true),true),links:linksOf(p("CustomLinks","loon_panel_custom_links","")),groups:g?g.split(/[\n,;]+/).map(x=>x.trim()).filter(Boolean).slice(0,6):DEF_GRP}}

function snapOf(fg=DEF_GRP){const c=globalThis.$config,{canWritePolicy,canSwitchMode,canReadConfig}=env.caps,fb=m=>({available:false,mode:-1,modeName:m,ssid:"",canWritePolicy,canSwitchMode,groups:fg.map(name=>({name,current:"",options:[]}))});if(!canReadConfig)return fb("未知");try{const o=JSON.parse(c.getConfig()||"{}"),mode=typeof o.running_model==="number"?o.running_model:-1,sels=o.all_policy_groups||o.policy_groups||o.select_policy||{},cm=o.policy_select||o.select||{};return{available:true,mode,modeName:MN[mode]||"未知",ssid:String(o.ssid||"").trim(),canWritePolicy,canSwitchMode,groups:fg.map(name=>{const rg=sels[name],options=(Array.isArray(rg)?rg:rg?.policies||[]).map(String).slice(0,12);return{name,current:String(c.getSelectedPolicy?.(name)||cm[name]||rg?.selected||""),options}})}}catch{return fb("受限")}}
function pulseOf(){let o={};try{o=JSON.parse(env.get(KP)||"{}")||{}}catch{}const rk={fail:0,expired:1,warn:2,ok:3},items=Object.entries(o).filter(([,v])=>v&&typeof v==="object").map(([id,v])=>({id,st:rk[v.st]!=null?v.st:"warn",msg:String(v.msg||"").slice(0,64),ts:+v.ts||0})).sort((a,b)=>(rk[a.st]??3)-(rk[b.st]??3)||(b.ts-a.ts)||a.id.localeCompare(b.id));return{total:items.length,okCount:items.filter(x=>x.st==="ok").length,failCount:items.filter(x=>x.st!=="ok").length,items}}
const trackDirect=mk=>{env.set(KDS,mk==="direct"?(env.get(KDS)||String(Date.now())):null);env.set(KDR,null)};
async function setMode(mk){const sp=MODES[mk];if(!sp)return[400,{ok:false,message:`未知:${mk}`}];try{if(env.isLoon){const c=globalThis.$config;if(!c?.setRunningModel)return[200,{ok:false,platform:"loon",mode:mk,message:"未开权限"}];const ok=!!c.setRunningModel(sp[0]),a=snapOf(),hit=a.available?a.mode===sp[0]:ok;if(ok&&hit)trackDirect(mk);return[200,{ok:ok&&hit,platform:"loon",mode:mk,modeName:sp[2],message:ok&&hit?`已切:${sp[2]}`:"未生效"}]}if(env.isQX){const c=globalThis.$configuration;if(!c?.sendMessage)return[200,{ok:false,platform:"qx",mode:mk,message:"需[http_backend]"}];const r=await c.sendMessage({action:"set_running_mode",content:{running_mode:sp[1]}}),ok=!r||r.ret!==false;if(ok)trackDirect(mk);return[200,{ok,platform:"qx",mode:mk,modeName:sp[2],message:ok?`QX:${sp[2]}`:"失败"}]}}catch(e){return[200,{ok:false,platform:env.platform,mode:mk,message:String(e?.message||e)}]}return[200,{ok:false,platform:env.platform,mode:mk,message:"不支持"}]}
function setPolicy(g,n){if(!g||!n)return[400,{ok:false,message:"缺参数"}];if(!env.caps.canWritePolicy)return[200,{ok:false,degraded:true,message:"只读模式"}];try{const ok=!!globalThis.$config.setSelectPolicy(String(g),String(n));return[200,{ok,group:g,node:n,message:ok?`${g}→${n}`:"失败"}]}catch(e){return[200,{ok:false,message:String(e?.message||e)}]}}
async function httpT(url,ms,policy,redir=false){const t0=Date.now(),req={url,method:"GET",timeout:ms,headers:{"User-Agent":"LoonPanel/3"},"auto-redirect":redir,"auto-cookie":false};if(policy){req.node=policy;req.opts={policy,redirection:redir}}else if(env.isQX)req.opts={redirection:redir};try{const r=await env.http(req);return{ok:true,status:+r.status||0,body:String(r.body||"").slice(0,4096),ms:Math.max(1,Date.now()-t0)}}catch(e){return{ok:false,status:0,body:"",ms:Math.max(1,Date.now()-t0),err:String(e?.message||e||"失败").slice(0,40)}}}
const risk=s=>typeof s!=="number"||!Number.isFinite(s)?["warn","未知"]:s<=20?["ok",`极佳(${s})`]:s<=50?["ok",`良好(${s})`]:s<=75?["warn",`偏高(${s})`]:["bad",`高危(${s})`];
const hSt=(c,k)=>c<=0?{state:"fail",label:"无响应"}:c<400?{state:"ok",label:`HTTP ${c}`}:k!=="direct"&&[401,403,404,405].includes(c)?{state:"ok",label:c<=403?"在线·鉴权":`可达(${c})`}:c>=500?{state:"fail",label:`异常${c}`}:{state:"warn",label:`HTTP ${c}`};
async function pTrace(ms,policy,mask){const r=await httpT("https://www.cloudflare.com/cdn-cgi/trace",Math.min(ms,2800),policy,true);if(!r.ok||!r.body)return{state:"fail",ms:r.ms,ip:"不可达",loc:"-",colo:"-",err:r.err||`HTTP ${r.status}`};const kv=Object.fromEntries(r.body.split("\n").map(l=>l.split("=")).filter(a=>a.length>1).map(([k,...v])=>[k.trim(),v.join("=").trim()]));return{state:kv.ip?"ok":"warn",ms:r.ms,ip:maskIp(kv.ip||"-",mask),loc:kv.loc||"-",colo:kv.colo||"-"}}
async function pExit(ms,policy,mask){const r=await httpT("https://my.ippure.com/v1/info",ms,policy,true);if(r.ok&&r.status>=200&&r.status<300&&r.body){try{const d=JSON.parse(r.body),u=globalThis.$utils;if(d?.ip){const[rl,rt]=risk(d.fraudScore);return{state:rl==="bad"?"warn":"ok",ms:r.ms,ip:maskIp(d.ip,mask),loc:[d.countryCode||d.country||u?.geoip?.(d.ip)||"",d.city].filter(Boolean).join("·")||"未知",asn:`AS${d.asn||String(u?.ipasn?.(d.ip)||"").replace(/^AS/i,"")||"-"} ${d.asOrganization||u?.ipaso?.(d.ip)||""}`.trim(),attr:`${d.isResidential?"住宅":"机房"}·${d.isBroadcast?"广播":"原生"}`,risk:rt}}}catch{}}const fb=await pTrace(ms,policy,mask);return{state:fb.state==="ok"?"warn":"fail",ms:fb.ms,ip:fb.ip,loc:fb.loc,asn:fb.colo!=="-"?`CF ${fb.colo}`:"-",attr:"Trace",risk:fb.err||"未评级"}}
async function preflight(cfg,policy=""){const pu=async(u,k)=>{const r=await httpT(u,cfg.ms,""),s=r.ok?hSt(r.status,k):{state:"fail",label:r.err||"超时"};return{target:u.replace(/^https?:\/\//i,"").replace(/\/$/,"").slice(0,32),...s,ms:r.ms}};const[exit,direct]=await Promise.all([pExit(cfg.ms,policy,cfg.maskIp),pu(cfg.directUrl,"direct")]),[intranet,gateways]=await Promise.all([Promise.all(cfg.intranet.map(u=>pu(u,"intranet"))),Promise.all(cfg.gateways.map(u=>pu(u,"gateway")))]),f=exit.state==="fail",w=[direct,...intranet,...gateways].some(x=>x.state==="fail")||exit.state==="warn";return{checkedAt:Date.now(),policy,verdict:f?{level:"fail",badge:"🔴 出口不可达"}:w?{level:"warn",badge:"🟡 降级"}:{level:"ok",badge:"🟢 通畅"},exit,direct,intranet,gateways}}
async function diagHost(raw,ms){const[ok,host]=safeHost(raw);if(!ok)return[400,{ok:false,message:host}];const u=`https://${host}/`,t=Math.min(ms,3000),[d,p]=await Promise.all([httpT(u,t,"DIRECT"),httpT(u,t,"🚀 节点选择")]),verdict=!d.ok&&p.ok?"直连受阻,代理正常":d.ok&&!p.ok?"直连正常,代理异常":!d.ok&&!p.ok?"双路不可达":p.status===403&&d.status<400?"代理403,直连正常":"双路均通",pk=({ok,status,ms,err=""})=>({ok,status,ms,err});return[200,{ok:true,host,direct:pk(d),proxy:pk(p),verdict}]}

const rHist=()=>{try{const a=JSON.parse(env.get(KH)||"[]");return Array.isArray(a)?a.slice(0,10):[]}catch{return[]}};
const sHist=a=>env.set(KH,JSON.stringify(a.slice(0,10)));
const hSum=items=>{const a=items[0],b=items.slice(1).find(x=>x?.ok);return{count:items.length,comparison:!a?"暂无基线(≥60s)":!a.ok?`${a.net}异常`:b?`${a.net}(${a.ms}ms) vs ${b.ms}ms(${a.ms>=b.ms?"+":""}${a.ms-b.ms}ms)`:`${a.net}正常(${a.ms}ms)`,items}};

async function onNet(cfg){
  const snap=snapOf(cfg.groups);
  if(snap.available&&snap.mode===0){const s=+env.get(KDS)||0;if(s>0&&Date.now()-s>=1800000&&!env.get(KDR)){env.set(KDR,"1");env.notify("代理控制台","仍处全局直连","超30m,点此切回分流",{openUrl:"http://loon.panel/"})}}
  else if(snap.available)trackDirect("filter");
  if(!cfg.recHist)return{recorded:false,reason:"disabled"};
  const now=Date.now(),list=rHist();if(list[0]&&now-(+list[0].ts||0)<60000)return{recorded:false,reason:"debounced"};
  const d=new Date(now),p2=n=>String(n).padStart(2,"0"),net=snap.ssid?`Wi-Fi:${snap.ssid}`:(env.isLoon?"蜂窝":env.platform);
  const r=await httpT(cfg.directUrl,Math.min(cfg.ms,2500),"");
  const entry={ts:now,time:`${p2(d.getMonth()+1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`,net:net.slice(0,28),mode:snap.available?snap.modeName:env.platform,ok:r.ok&&r.status>=200&&r.status<400,status:r.status||0,ms:r.ms};
  sHist([entry,...list]);
  return{recorded:true,entry};
}

const pulseMin=()=>{const{total,okCount,failCount,items}=pulseOf();return{ok:true,schema:1,ts:Date.now(),total,okCount,failCount,items:items.map(({id,st,ts})=>({id,st,ts}))}};
const stateOf=cfg=>({ok:true,platform:env.platform,...snapOf(cfg.groups),pulse:pulseOf(),history:hSum(rHist()),directSince:+env.get(KDS)||0,links:cfg.links,probes:{i:cfg.intranet.join(","),g:cfg.gateways.join(",")}});
const menuOf=links=>Object.assign({"🚀 自动分流 (默认)":"loon://flowmodel=filter","💳 全局直连 (银行/刷卡)":"loon://flowmodel=direct","🛡️ 临时断 VPN (过活体检测)":"loon://off","🌐 全局代理":"loon://flowmodel=proxy","🔄 更新全部订阅与插件":"loon://update?sub=all","🎛️ 打开全能网管控制台":"http://loon.panel/"},Object.fromEntries(links.map(x=>[x.label,x.url])));

const SHELL=init=>`<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>代理控制台</title><style>:root{color-scheme:light;--bg:#F5F5F7;--s:#FFF;--s2:#F2F2F7;--i:#1D1D1F;--m:#86868B;--sp:#0001;--b:#0071E3;--bt:#0071E31C;--ok:#248A3D;--bad:#D70015}[data-theme=dark]{color-scheme:dark;--bg:#000;--s:#1C1C1E;--s2:#2C2C2E;--i:#F5F5F7;--m:#8E8E93;--sp:#FFF2;--b:#0A84FF;--bt:#0A84FF29;--ok:#30D158;--bad:#FF453A}*{box-sizing:border-box}html,body{margin:0;max-width:100%;overflow-x:clip;background:var(--bg);color:var(--i);font:15px/1.4 -apple-system,sans-serif}body{padding:max(14px,env(safe-area-inset-top)) 14px 28px}.w{max-width:520px;margin:0 auto}.m{font-family:ui-monospace,monospace}.fx,.r,.lr,.sc,summary{display:flex;justify-content:space-between;align-items:center;gap:8px}.g,.cs{display:flex;gap:6px;align-items:center}h1{margin:0;font-size:22px}small{color:var(--m);font-size:12px}.d{width:7px;height:7px;border-radius:50%;background:var(--m);flex:none}.d.ok{background:var(--ok)}.d.bad{background:var(--bad)}.sc{font:600 12px/1 inherit;color:var(--m);margin:12px 4px 5px}.cd,.pb{background:var(--s);border-radius:14px;padding:10px 13px}.pb{cursor:pointer}.pb.w{border:1px solid var(--bad)}.sg{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:3px;padding:3px;border-radius:11px;background:var(--s2)}.sb{border:0;background:none;color:var(--m);padding:7px 2px;border-radius:9px;cursor:pointer}.sb.on{background:var(--s);color:var(--b);font-weight:600}.cs{overflow-x:auto;padding-top:6px;scrollbar-width:none}.cs::-webkit-scrollbar{display:none}.p{border:0;border-radius:999px;font-size:12px;cursor:pointer;padding:5px 10px;background:var(--s2);color:var(--i);flex:none}.p.on,.mi{background:var(--bt);color:var(--b);font-weight:600}.gr,.r,.lr{padding:8px 0;border-bottom:.5px solid var(--sp)}.gr:last-child,.r:last-child,.lr:last-child{border-bottom:0}.gn{font:600 14px/1.3 inherit;min-width:0;flex:1}.n{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}input{flex:1;min-width:0;height:38px;padding:0 10px;border-radius:10px;border:1px solid var(--sp);background:var(--s2);color:var(--i);font-size:16px;width:100%}.cta,.btn{height:38px;padding:0 13px;border-radius:10px;border:0;background:var(--b);color:#FFF;font:600 14px/1 inherit;cursor:pointer}.cta{width:100%}.lr{text-decoration:none;color:var(--i);font-size:14px}.bt{color:var(--bad)}.ok{color:var(--ok)}summary{list-style:none;cursor:pointer;font:600 13.5px/1.3 inherit}.to{position:fixed;left:50%;bottom:20px;transform:translate(-50%,10px);background:var(--i);color:var(--bg);padding:8px 14px;border-radius:999px;font-size:12.5px;opacity:0;pointer-events:none;transition:.18s}.to.on{opacity:1;transform:translate(-50%,0)}</style></head><body><div class="w"><header class="fx" style="margin-bottom:10px"><div><h1>代理控制台</h1><div class="g"><i class="d ok"></i><small id="st"></small></div></div><div class="g"><button class="p" onclick="rf()">↻</button><button class="p" id="tb">◐</button></div></header><div id="pB"></div><div class="cd" id="pl" style="margin-top:6px;display:none"></div><div class="sc">运行模式</div><div class="sg" id="md"></div><div class="g" id="mc" style="margin-top:8px;flex-wrap:wrap"></div><div id="dw"></div><div class="sc"><span>隔离业务组</span><button class="p mi" onclick="prAll()">全组速查</button></div><div class="cd" id="gb"></div><div class="sc">单域速诊</div><div class="cd"><div class="g"><input id="dh" placeholder="api.openai.com"><button class="btn" onclick="diag()">诊断</button></div><div id="do"></div></div><div class="sc">三合一预检</div><div class="cd"><button class="cta" id="pfb" onclick="pf()">一键体检</button><div id="pfo"></div></div><div class="sc">时光机与设置</div><div class="cd" style="margin-bottom:8px"><details><summary><span>网络时光机</span><button class="p mi" onclick="event.preventDefault();act({type:'clear_history'})">清空</button></summary><small class="m" id="hc"></small><div id="hl"></div></details><details style="margin-top:8px;padding-top:8px;border-top:.5px solid var(--sp)"><summary><span>私有探活(KV)</span><small>›</small></summary><div style="margin-top:7px;display:grid;gap:7px"><input id="si" placeholder="内网URL"><input id="sg" placeholder="AI网关URL"><button class="cta" onclick="act({type:'save_probes',intranetUrls:$('si').value,gatewayUrls:$('sg').value})">保存KV</button></div></details></div><div class="cd" id="sL"></div><div id="cl"></div></div><div class="to" id="to"></div><script>
const H={'Content-Type':'application/json','X-Panel-Action':'1'},$=i=>document.getElementById(i),Q=s=>[...document.querySelectorAll(s)],E=s=>String(s??'').replace(/[&<>"]/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c])),J=(u,o)=>fetch(u,o).then(r=>r.json()),R=(k,v)=>'<div class="r"><small>'+E(k)+'</small><span class="n" style="text-align:right">'+E(v)+'</span></div>',D=c=>'<i class="d '+c+'"></i>',S=JSON.stringify,DE=document.documentElement;const st=t=>DE.setAttribute('data-theme',t),tg=i=>{const e=$(i);e.style.display=e.style.display==='none'?'block':'none'},toast=m=>{const t=$('to');t.textContent=m;t.classList.add('on');clearTimeout(window._t);window._t=setTimeout(()=>t.classList.remove('on'),1500)};st(localStorage.getItem('lp_t')||(matchMedia('(prefers-color-scheme:dark)').matches?'dark':'light'));$('tb').onclick=()=>{const n=DE.getAttribute('data-theme')==='dark'?'light':'dark';localStorage.setItem('lp_t',n);st(n)};$('md').innerHTML=[['filter','自动分流'],['direct','全局直连'],['proxy','全局代理']].map(([k,a])=>'<button class="sb" data-m="'+k+'">'+a+'</button>').join('');$('mc').innerHTML=[['work','💼分流'],['pay','💳直连30m'],['proxy','🌐代理']].map(([k,l])=>'<button class="p" data-k="'+k+'">'+l+'</button>').join('');document.onclick=e=>{const t=e.target.closest('[data-tg]');if(t)return tg(t.dataset.tg);const b=e.target.closest('button');if(!b)return;const d=b.dataset,g=b.closest('.gr')?.dataset.g||'';if(d.m)act({type:'mode',mode:d.m});else if(d.k)act({type:'macro',name:d.k});else if(d.a==='pr')pr(g,'ippure',b);else if(d.a==='pk')pk(g,d.n||'')};$('sL').innerHTML=[['loon://off','断开VPN','bt'],['loon://on','开启VPN','ok'],['loon://update?sub=all','更新资源',''],['loon://editconfig','编辑配置','']].map(([u,a,c])=>'<a class="lr" href="'+u+'"><span class="'+c+'">'+a+'</span><small>›</small></a>').join('');function render(d){$('st').textContent=(d.available?d.modeName:d.platform)+(d.ssid?'·'+d.ssid:'');const mk=['direct','filter','proxy'][d.mode]||'',p=d.pulse||{total:0,okCount:0,failCount:0,items:[]};Q('.sb').forEach(x=>x.classList.toggle('on',x.dataset.m===mk));$('dw').innerHTML=mk==='direct'&&d.directSince?'<small class="bt">直连守护(30m)</small>':'';$('pB').innerHTML='<div class="pb fx '+(p.failCount?'w':'')+'"'+(p.total?' data-tg="pl"':'')+'><span class="g">'+D(!p.total?'':p.failCount?'bad':'ok')+(!p.total?'签到脉搏待上报':p.failCount?'异常'+p.failCount+'项':'签到'+p.okCount+'/'+p.total)+'</span><small>›</small></div>';$('pl').innerHTML=p.items.map(x=>'<div class="r">'+D(x.st==='ok'?'ok':'bad')+'<span class="n">'+E(x.id)+'</span><small>'+E(x.msg||x.st)+'</small></div>').join('')||'<small>暂无</small>';if(p.failCount)$('pl').style.display='block';$('gb').innerHTML=(d.groups||[]).map(g=>'<div class="gr" data-g="'+E(g.name)+'"><div class="fx"><div class="gn">'+E(g.name)+'<small class="n" style="display:block">'+E(g.current||(d.canWritePolicy?'未读':'只读'))+'</small></div><div class="g"><small class="m gs"></small><button class="p mi" data-a="pr">体检</button></div></div>'+(d.canWritePolicy&&g.options.length?'<div class="cs">'+g.options.map(o=>'<button class="p '+(o===g.current?'on':'')+'" data-a="pk" data-n="'+E(o)+'">'+E(o)+'</button>').join('')+'</div>':'')+'</div>').join('');if(d.history){$('hc').textContent=d.history.comparison||'';$('hl').innerHTML=(d.history.items||[]).map(x=>'<div class="r">'+D(x.ok?'ok':'bad')+'<small class="m">'+E(x.time)+'</small><span class="n">'+E(x.net)+'</span><span class="m '+(x.ok?'':'bt')+'">'+(x.ok?x.ms+'ms':'异常')+'</span></div>').join('')||'<small>暂无</small>';}if(d.probes){$('si').value=d.probes.i||'';$('sg').value=d.probes.g||'';}if(d.links?.length)$('cl').innerHTML='<div class="sc">自定义</div><div class="cd">'+d.links.map(x=>'<a class="lr" href="'+E(x.url)+'"><span>'+E(x.label)+'</span><small>›</small></a>').join('')+'</div>';}const act=async b=>{try{const d=await J('/api/action',{method:'POST',headers:H,body:S(b)});toast(d.message||(d.ok?'OK':'失败'));if(d.ok)rf()}catch{toast('失败')}},pk=async(g,n)=>{await act({type:'policy',group:g,node:n});pr(g,'trace')},rf=async()=>{try{render(await J('/api/state'))}catch{}};async function pr(g,m,b){const s=Q('.gr').find(x=>x.dataset.g===g)?.querySelector('.gs');if(s)s.textContent='...';if(b)b.disabled=1;try{const d=await J('/api/probe?mode='+(m||'trace')+'&group='+encodeURIComponent(g));if(s)s.textContent=d.state==='fail'?'不可达':(m==='ippure'?[d.loc,d.risk,d.ms+'ms']:[d.loc,d.colo,d.ms+'ms']).join('·')}catch{if(s)s.textContent='超时'}finally{if(b)b.disabled=0}}const prAll=async()=>{const gs=Q('.gr').map(x=>x.dataset.g);let i=0;const w=async()=>{while(i<gs.length)await pr(gs[i++],'trace')};await Promise.all([w(),w(),w()])};async function diag(){const h=$('dh').value.trim();if(!h)return toast('输入域名');$('do').innerHTML='<small>...</small>';try{const d=await J('/api/probe?mode=diag&host='+encodeURIComponent(h));$('do').innerHTML=!d.ok?'<small class="bt">'+E(d.message)+'</small>':R('直连',d.direct.ok?d.direct.status+'·'+d.direct.ms+'ms':'失败')+R('代理',d.proxy.ok?d.proxy.status+'·'+d.proxy.ms+'ms':'失败')+'<small>'+E(d.verdict)+'</small>'}catch{$('do').innerHTML='<small class="bt">超时</small>'}}async function pf(){const b=$('pfb');b.disabled=1;try{const d=await J('/api/preflight');$('pfo').innerHTML=[['结论',d.verdict.badge],['出口',d.exit.ip+'·'+d.exit.loc+'·'+d.exit.risk],['基线',d.direct.label+'·'+d.direct.ms+'ms'],...d.intranet.map(x=>['内网',x.target+'·'+x.label]),...d.gateways.map(x=>['网关',x.target+'·'+x.label])].map(([k,v])=>R(k,v)).join('')}catch{$('pfo').innerHTML='<small class="bt">失败</small>'}finally{b.disabled=0}}render(${JSON.stringify(init).replace(/</g,"\\u003c")});</script></body></html>`;

const respond=(st,ct,body)=>{const headers={"Content-Type":ct,"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"};env.isQX?env.done({status:`HTTP/1.1 ${st} ${{200:"OK",400:"Bad Request",403:"Forbidden",404:"Not Found",405:"Method Not Allowed"}[st]||"OK"}`,headers,body}):env.done({response:{status:st,headers,body}})};
const jRes=(st,o)=>respond(st,"application/json; charset=utf-8",JSON.stringify(o));

async function main(){
  const cfg=readCfg(),req=globalThis.$request,st=String(globalThis.$script?.type||"").toLowerCase();
  if(!req||st==="generic"||st==="network-changed"||cfg.action==="preflight"){
    if(st==="network-changed")return env.done(await onNet(cfg));
    const pf=await preflight(cfg,String(globalThis.$environment?.params?.node||"")),msg=`${pf.verdict.badge}\n出口:${pf.exit.ip}(${pf.exit.loc}·${pf.exit.risk})\n基线:${pf.direct.label}(${pf.direct.ms}ms)`;
    return env.done(env.isQX?{title:"三合一预检",htmlMessage:`<p>${esc(msg).replace(/\n/g,"<br>")}</p>`}:{title:"三合一预检",content:msg,icon:pf.verdict.level==="ok"?"checkmark.seal.fill":"exclamationmark.triangle.fill","icon-color":pf.verdict.level==="ok"?"#248A3D":"#FF9500"});
  }
  const{path:route,query}=parseUrl(req.url,req.path);
  if(route==="/menu.json")return respond(200,"application/json; charset=utf-8",JSON.stringify(menuOf(cfg.links),null,2));
  if(route.startsWith("/api/")){
    if(!okOri(hdr(req.headers,"Origin")))return jRes(403,{ok:false,message:"Forbidden Origin"});
    if(route==="/api/state"||route==="/api/status")return jRes(200,stateOf(cfg));
    if(route==="/api/pulse")return jRes(200,pulseMin());
    if(route==="/api/preflight")return jRes(200,await preflight(cfg,query.group||""));
    if(route==="/api/probe")return query.mode==="diag"?jRes(...await diagHost(query.host||"",cfg.ms)):jRes(200,query.mode==="ippure"?await pExit(cfg.ms,query.group||"",cfg.maskIp):await pTrace(cfg.ms,query.group||"",cfg.maskIp));
    if(route==="/api/history")return jRes(200,{ok:true,...hSum(rHist())});
    if(route==="/api/action"||route.startsWith("/api/mode/")||route==="/api/history/clear"){
      const[ok,code,msg]=csrf(req);if(!ok)return jRes(code,{ok:false,message:msg});
      if(route==="/api/history/clear"){sHist([]);return jRes(200,{ok:true,count:0})}
      if(route.startsWith("/api/mode/")){const m=route.match(/^\/api\/mode\/([a-z]+)\/?$/i);return m?jRes(...await setMode(m[1].toLowerCase())):jRes(404,{ok:false})}
      let b={};try{b=req.body?JSON.parse(String(req.body)):{}}catch{return jRes(400,{ok:false,message:"Invalid JSON"})}
      const acts={mode:()=>setMode(String(b.mode||"").toLowerCase()),policy:()=>setPolicy(b.group,b.node),macro:()=>setMode({pay:"direct",direct:"direct",proxy:"proxy"}[String(b.name||"").toLowerCase()]||"filter"),save_probes:()=>{const i=urlsOf(b.intranetUrls,2),g=urlsOf(b.gatewayUrls,3);env.set("edge_preflight_intranet",i.join(","));env.set("edge_preflight_gateways",g.join(","));return[200,{ok:true,intranetCount:i.length,gatewayCount:g.length,message:`已保存(${i.length}/${g.length})`}]},clear_history:()=>{sHist([]);return[200,{ok:true,count:0,message:"已清空"}]}};
      return acts[b.type]?jRes(...await acts[b.type]()):jRes(400,{ok:false,message:"Unknown action"});
    }
  }
  return["/","/index.html","/panel","/panel/"].includes(route)?respond(200,"text/html; charset=utf-8",SHELL(stateOf(cfg))):jRes(404,{ok:false,message:"Not Found",route});
}
main().catch(e=>jRes(500,{ok:false,message:String(e?.message||e).slice(0,120)}));
