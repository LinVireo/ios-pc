#!/usr/bin/env python3
"""构建 24/7 免电脑 GitHub Pages 手机装机商店静态站（零第三方依赖，仅读公开目录）。

设计系统：玄水冷银 · 高算力提纯版（壬癸深水底 + 酉金冷银线 + 澄青水主调 + 甲木松翠状态）
用法：
  python3 .github/scripts/build_pages.py --out dist/site
"""

from __future__ import annotations

import argparse
import json
import re
import urllib.parse
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
REPO_SLUG = "LinVireo/ios-pc"
RAW_PREFIX = f"https://raw.githubusercontent.com/{REPO_SLUG}/main/"
CATEGORY_LABELS = {
    "adblock": "净化去广告",
    "tools": "网管与工具",
    "checkin": "定时签到",
}

# 已被 loon-panel v2 全能网管台完整覆盖的轻量独立单测插件（温和分级：保留文件兼容旧设备，商店标记提示避免误装重叠）
SUPERSEDED_BY_PANEL: dict[str, str] = {
    "tools/edge-preflight": "已被「随身全能网管台 (loon-panel)」完整整合；仅需极简独立节点长按预检时选用",
    "tools/ippure-check": "出口纯净度探测已内置于「随身全能网管台 (loon-panel)」；仅需单测 IPPure 时选用",
}


def qx_add_resource_url(snippet_raw: str, tag: str, *, universal: bool = False) -> str:
    payload = json.dumps({"rewrite_remote": [f"{snippet_raw}, tag={tag}"]}, ensure_ascii=False, separators=(",", ":"))
    enc = urllib.parse.quote(payload, safe="")
    if universal:
        return f"https://quantumult.app/x/open-app/add-resource?remote-resource={enc}"
    return f"quantumult-x:///add-resource?remote-resource={enc}"


def qx_gallery_import_url(gallery_raw: str, *, universal: bool = False) -> str:
    payload = json.dumps([gallery_raw], ensure_ascii=False, separators=(",", ":"))
    enc = urllib.parse.quote(payload, safe="")
    if universal:
        return f"https://quantumult.app/x/open-app/ui?module=gallery&type=task&action=add&content={enc}"
    return f"quantumult-x:///ui?module=gallery&type=task&action=add&content={enc}"


def snippet_has_url_rewrite(path: Path) -> bool:
    if not path.is_file():
        return False
    for line in path.read_text(encoding="utf-8", errors="ignore").splitlines():
        s = line.strip()
        if s and not s.startswith(("#", ";")) and re.match(r"^\S+\s+url\s+\S+", s, re.I):
            return True
    return False


def parse_lpx(path: Path, root: Path = ROOT) -> dict[str, object]:
    txt = path.read_text(encoding="utf-8", errors="ignore")
    meta: dict[str, str] = {}
    hosts: list[str] = []
    args: list[str] = []
    has_script = False
    cur_sec: str | None = None

    for raw in txt.splitlines():
        s = raw.strip()
        if not s:
            continue
        if s.startswith("#!"):
            m = re.match(r"^#!([a-zA-Z0-9_-]+)\s*=\s*(.+)$", s)
            if m:
                meta[m.group(1).lower()] = m.group(2).strip()
            continue
        if s.startswith("#") or s.startswith(";"):
            continue
        if s.startswith("[") and s.endswith("]"):
            cur_sec = s[1:-1].strip().lower()
            continue
        if cur_sec == "mitm":
            hm = re.match(r"^hostname\s*=\s*(.+)$", s, re.I)
            if hm:
                for h in hm.group(1).split(","):
                    h = h.strip()
                    if h:
                        hosts.append(h)
        elif cur_sec == "argument":
            am = re.match(r"^([A-Za-z0-9_]+)\s*=", s)
            if am:
                args.append(am.group(1))
        elif cur_sec == "script":
            has_script = True

    rel = path.relative_to(root).as_posix()
    rel_sub = path.relative_to(root / "loon" / "plugins").with_suffix("").as_posix()
    cat = rel_sub.split("/", 1)[0] if "/" in rel_sub else "other"
    qx_rel = f"qx/rewrites/{rel_sub}.snippet"
    qx_path = root / qx_rel
    has_qx = qx_path.is_file()
    loon_raw = f"{RAW_PREFIX}{rel}"
    qx_raw = f"{RAW_PREFIX}{qx_rel}" if has_qx else None
    qx_is_rewrite = snippet_has_url_rewrite(qx_path) if has_qx else False
    name = meta.get("name") or path.stem
    qx_tag = re.sub(r"[,\s]+", "", name)[:24] or path.stem
    pos_hosts = [h for h in hosts if not h.startswith("-")]

    return {
        "id": rel_sub,
        "category": cat,
        "categoryLabel": CATEGORY_LABELS.get(cat, cat),
        "name": name,
        "desc": meta.get("desc") or "",
        "author": meta.get("author") or "",
        "icon": meta.get("icon") or "",
        "tag": meta.get("tag") or "",
        "date": meta.get("date") or "",
        "loonUrl": loon_raw,
        "loonWebImportUrl": f"https://www.nsloon.com/openloon/import?plugin={urllib.parse.quote(loon_raw, safe='')}",
        "loonSchemeUrl": f"loon://import?plugin={urllib.parse.quote(loon_raw, safe='')}",
        "qxUrl": qx_raw,
        "qxImportUrl": qx_add_resource_url(qx_raw, qx_tag, universal=True) if (qx_raw and qx_is_rewrite) else None,
        "qxSchemeUrl": qx_add_resource_url(qx_raw, qx_tag, universal=False) if (qx_raw and qx_is_rewrite) else None,
        "qxTaskOnly": bool(qx_raw and not qx_is_rewrite),
        "supersededNote": SUPERSEDED_BY_PANEL.get(rel_sub, ""),
        "zeroJs": not has_script,
        "noMitm": len(pos_hosts) == 0,
        "hasCaptureSwitch": "capture" in args,
        "args": args,
        "mitmHosts": hosts,
    }


def build_public_catalog(root: Path = ROOT) -> dict[str, object]:
    items: list[dict[str, object]] = []
    plugins_dir = root / "loon" / "plugins"
    if plugins_dir.is_dir():
        for p in sorted(plugins_dir.rglob("*.lpx")):
            items.append(parse_lpx(p, root))
    items.sort(key=lambda x: (bool(x["supersededNote"]), str(x["category"]), str(x["name"]).lower()))

    boxjs_rel = "boxjs/ios-pc.boxjs.json"
    boxjs_url = f"{RAW_PREFIX}{boxjs_rel}" if (root / boxjs_rel).is_file() else None
    gallery_rel = "qx/gallery.json"
    gallery_url = f"{RAW_PREFIX}{gallery_rel}" if (root / gallery_rel).is_file() else None
    loon_conf_url = f"{RAW_PREFIX}loon/loon.conf"
    qx_conf_url = f"{RAW_PREFIX}qx/baseline.conf"

    return {
        "repo": f"https://github.com/{REPO_SLUG}",
        "loonConfUrl": loon_conf_url,
        "loonConfImportUrl": f"https://www.nsloon.com/openloon/import?sub={urllib.parse.quote(loon_conf_url, safe='')}",
        "qxConfUrl": qx_conf_url,
        "qxGalleryUrl": gallery_url,
        "qxGalleryImportUrl": qx_gallery_import_url(gallery_url, universal=True) if gallery_url else None,
        "qxGallerySchemeUrl": qx_gallery_import_url(gallery_url, universal=False) if gallery_url else None,
        "boxjsUrl": boxjs_url,
        "counts": {
            "total": len(items),
            "zeroJs": sum(1 for x in items if x["zeroJs"]),
            "noMitm": sum(1 for x in items if x["noMitm"]),
            "adblock": sum(1 for x in items if x["category"] == "adblock"),
            "tools": sum(1 for x in items if x["category"] == "tools"),
            "checkin": sum(1 for x in items if x["category"] == "checkin"),
        },
        "plugins": items,
    }


PAGES_HTML = r"""<!doctype html>
<html lang="zh-CN" data-theme="dark">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<meta name="apple-mobile-web-app-title" content="玄水装机台">
<meta name="theme-color" content="#070C14">
<title>iOS-PC 随身装机商店 · 玄水冷银</title>
<style>
:root{
  color-scheme:dark;
  --bg:#070C14;
  --bg-glow-a:rgba(56,189,248,.11);
  --bg-glow-b:rgba(52,211,153,.07);
  --surface:#0E1624;
  --surface-2:#142033;
  --glass:rgba(14,22,36,.78);
  --ink:#E6EEF8;
  --ink-2:#9FB1C8;
  --muted:#6D8099;
  --line:rgba(203,213,225,.12);
  --line-strong:rgba(203,213,225,.24);
  --water:#38BDF8;
  --water-ink:#04111E;
  --water-bg:rgba(56,189,248,.13);
  --wood:#34D399;
  --wood-bg:rgba(52,211,153,.13);
  --metal:#CBD5E1;
  --metal-bg:rgba(203,213,225,.10);
  --amber:#D97706;
  --amber-bg:rgba(217,119,6,.16);
  --code:#09101B;
  --shadow:0 12px 32px rgba(2,6,14,.55);
  --r-lg:18px;
  --r-md:13px;
  --r-sm:9px;
}
html[data-theme="light"]{
  color-scheme:light;
  --bg:#F1F5F9;
  --bg-glow-a:rgba(2,132,199,.09);
  --bg-glow-b:rgba(5,150,105,.06);
  --surface:#FFFFFF;
  --surface-2:#F8FAFC;
  --glass:rgba(255,255,255,.84);
  --ink:#0F172A;
  --ink-2:#334155;
  --muted:#64748B;
  --line:rgba(15,23,42,.10);
  --line-strong:rgba(15,23,42,.20);
  --water:#0284C7;
  --water-ink:#FFFFFF;
  --water-bg:rgba(2,132,199,.10);
  --wood:#059669;
  --wood-bg:rgba(5,150,105,.10);
  --metal:#475569;
  --metal-bg:rgba(71,85,105,.09);
  --amber:#B45309;
  --amber-bg:rgba(180,83,9,.11);
  --code:#F1F5F9;
  --shadow:0 8px 24px rgba(15,23,42,.08);
}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
html,body{margin:0;padding:0;min-height:100%;overscroll-behavior-y:contain}
body{
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC","Helvetica Neue",sans-serif;
  background:
    radial-gradient(640px 320px at 14% -4%, var(--bg-glow-a), transparent 72%),
    radial-gradient(520px 280px at 92% 4%, var(--bg-glow-b), transparent 70%),
    var(--bg);
  color:var(--ink);
  line-height:1.5;
  -webkit-font-smoothing:antialiased;
}
.mono{font-family:ui-monospace,"SF Mono","JetBrains Mono",Menlo,Consolas,monospace;font-variant-numeric:tabular-nums}
.wrap{max-width:1040px;margin:0 auto;padding:max(18px,env(safe-area-inset-top)) 16px max(56px,env(safe-area-inset-bottom))}

/* Topbar & Hero */
.hero{
  background:var(--glass);
  backdrop-filter:blur(18px);-webkit-backdrop-filter:blur(18px);
  border:1px solid var(--line);
  border-radius:var(--r-lg);
  padding:18px 18px 16px;
  box-shadow:var(--shadow);
  margin-bottom:14px;
}
.hero-top{display:flex;justify-content:space-between;align-items:flex-start;gap:12px}
.brand{display:flex;align-items:center;gap:12px}
.crest{
  width:42px;height:42px;border-radius:12px;flex:0 0 42px;
  display:grid;place-items:center;
  background:linear-gradient(145deg,rgba(56,189,248,.22),rgba(52,211,153,.12));
  border:1px solid var(--line-strong);
  color:var(--water);
}
h1{margin:0;font-size:20px;font-weight:700;letter-spacing:-.3px;line-height:1.2}
.subtitle{margin:4px 0 0;font-size:12.5px;color:var(--ink-2)}
.icon-btn{
  min-width:44px;min-height:44px;border-radius:12px;
  border:1px solid var(--line);background:var(--surface-2);color:var(--ink);
  display:inline-flex;align-items:center;justify-content:center;cursor:pointer;
  transition:border-color .18s,transform .15s,background .18s;
}
.icon-btn:hover{border-color:var(--line-strong)}
.icon-btn:active{transform:scale(.96)}

/* KPI Strip */
.kpi-strip{
  display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px;
  margin-top:14px;
}
.kpi{
  background:var(--surface-2);border:1px solid var(--line);border-radius:var(--r-md);
  padding:10px 12px;
}
.kpi-num{font-size:19px;font-weight:700;line-height:1.15;color:var(--ink)}
.kpi-num.water{color:var(--water)}.kpi-num.wood{color:var(--wood)}
.kpi-lbl{font-size:11px;color:var(--muted);margin-top:2px}

/* Quick Action Row */
.quick-row{display:flex;flex-wrap:wrap;gap:8px;margin-top:12px}
.qbtn{
  display:inline-flex;align-items:center;gap:7px;min-height:42px;
  padding:0 13px;border-radius:11px;font-size:13px;font-weight:600;
  text-decoration:none;cursor:pointer;
  border:1px solid var(--line);background:var(--surface-2);color:var(--ink);
  transition:border-color .18s,background .18s,transform .14s;
}
.qbtn:hover{border-color:var(--line-strong)}
.qbtn:active{transform:scale(.98)}
.qbtn.primary{background:var(--water);border-color:transparent;color:var(--water-ink)}
.qbtn svg{width:15px;height:15px;flex:none}

/* Sticky Search & Segmented Tabs */
.toolbar{
  position:sticky;top:0;z-index:20;
  padding:10px 0 12px;
  background:linear-gradient(180deg,var(--bg) 78%,transparent);
}
.search-box{
  position:relative;display:flex;align-items:center;margin-bottom:10px;
}
.search-box svg{
  position:absolute;left:13px;width:16px;height:16px;color:var(--muted);pointer-events:none;
}
.search{
  width:100%;min-height:44px;padding:0 40px 0 38px;
  border-radius:12px;border:1px solid var(--line);
  background:var(--surface);color:var(--ink);font-size:14.5px;outline:none;
  transition:border-color .18s,box-shadow .18s;
}
.search:focus{border-color:var(--water);box-shadow:0 0 0 3px var(--water-bg)}
.search-clear{
  position:absolute;right:8px;min-width:32px;min-height:32px;border:none;
  background:transparent;color:var(--muted);cursor:pointer;border-radius:8px;
  display:none;align-items:center;justify-content:center;
}
.search-clear.show{display:inline-flex}
.tabs{
  display:flex;gap:8px;overflow-x:auto;padding-bottom:2px;
  scrollbar-width:none;-webkit-overflow-scrolling:touch;
}
.tabs::-webkit-scrollbar{display:none}
.tab{
  flex:0 0 auto;min-height:38px;padding:0 13px;border-radius:10px;
  border:1px solid var(--line);background:var(--surface);color:var(--ink-2);
  font-size:13px;font-weight:500;cursor:pointer;
  transition:all .16s ease;
}
.tab:hover{border-color:var(--line-strong);color:var(--ink)}
.tab.active{
  background:var(--water-bg);border-color:var(--water);color:var(--water);font-weight:600;
}

/* Grid & Cards */
.sec-meta{
  display:flex;justify-content:space-between;align-items:center;
  font-size:12px;color:var(--muted);margin:2px 2px 10px;
}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,1fr));gap:12px}
.card{
  background:var(--surface);
  border:1px solid var(--line);
  border-radius:var(--r-lg);
  padding:15px;
  display:flex;flex-direction:column;gap:11px;
  transition:border-color .18s,transform .18s,box-shadow .18s;
}
.card:hover{border-color:var(--line-strong);box-shadow:var(--shadow)}
.card-head{display:flex;align-items:center;gap:12px;cursor:pointer}
.ico{
  width:44px;height:44px;border-radius:12px;object-fit:cover;
  background:var(--surface-2);border:1px solid var(--line);flex:0 0 44px;
}
.ico.ph{
  display:grid;place-items:center;font-weight:700;font-size:16px;color:var(--water);
}
.card-title-wrap{min-width:0;flex:1}
.title{
  font-size:15.5px;font-weight:650;color:var(--ink);
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
}
.submeta{font-size:11.5px;color:var(--muted);margin-top:2px}
.desc{
  font-size:13px;color:var(--ink-2);line-height:1.5;
  display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;
  min-height:39px;cursor:pointer;
}
.badges{display:flex;flex-wrap:wrap;gap:6px}
.badge{
  display:inline-flex;align-items:center;gap:4px;
  font-size:11px;font-weight:500;padding:3px 8px;border-radius:7px;
  border:1px solid transparent;
}
.badge.wood{background:var(--wood-bg);color:var(--wood)}
.badge.water{background:var(--water-bg);color:var(--water)}
.badge.metal{background:var(--metal-bg);color:var(--metal)}
.badge.amber{background:var(--amber-bg);color:var(--amber)}
.card-actions{display:flex;gap:8px;margin-top:auto;padding-top:2px}
.btn{
  flex:1;min-height:42px;padding:0 11px;border-radius:11px;
  font-size:13px;font-weight:600;text-decoration:none;cursor:pointer;
  border:1px solid var(--line);background:var(--surface-2);color:var(--ink);
  display:inline-flex;align-items:center;justify-content:center;gap:6px;
  transition:border-color .16s,background .16s,transform .14s;
}
.btn:hover{border-color:var(--line-strong)}
.btn:active{transform:scale(.97)}
.btn.primary{background:var(--water);border-color:transparent;color:var(--water-ink);flex:1.25}
.btn.compact{flex:0 0 44px;padding:0}
.btn svg{width:15px;height:15px;flex:none}

/* Bottom Sheet Drawer */
.backdrop{
  position:fixed;inset:0;z-index:50;background:rgba(2,6,14,.62);
  backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);
  opacity:0;pointer-events:none;transition:opacity .2s ease;
  display:flex;align-items:flex-end;justify-content:center;
}
.backdrop.open{opacity:1;pointer-events:auto}
.sheet{
  width:100%;max-width:680px;max-height:86vh;overflow-y:auto;
  background:var(--surface);border:1px solid var(--line-strong);
  border-radius:22px 22px 0 0;
  padding:10px 18px max(22px,env(safe-area-inset-bottom));
  transform:translateY(28px);transition:transform .22s cubic-bezier(.22,1,.36,1);
  box-shadow:0 -14px 48px rgba(0,0,0,.45);
}
.backdrop.open .sheet{transform:translateY(0)}
.handle{width:38px;height:4px;border-radius:999px;background:var(--line-strong);margin:2px auto 14px}
.sheet-head{display:flex;align-items:center;gap:12px;margin-bottom:12px}
.sheet-desc{font-size:13.5px;color:var(--ink-2);margin:0 0 12px;line-height:1.6}
.detail-box{
  background:var(--surface-2);border:1px solid var(--line);border-radius:12px;
  padding:11px 12px;margin-bottom:12px;font-size:12px;color:var(--ink-2);
}
.detail-box b{display:block;color:var(--muted);font-size:11px;margin-bottom:4px;font-weight:600;text-transform:uppercase;letter-spacing:.4px}
pre.code{
  margin:0;max-height:300px;overflow:auto;background:var(--code);
  border:1px solid var(--line);border-radius:12px;padding:12px;
  font-size:11.5px;line-height:1.55;color:var(--ink);white-space:pre-wrap;word-break:break-all;
}
.sheet-actions{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:12px}
.empty{grid-column:1/-1;text-align:center;color:var(--muted);padding:48px 16px;font-size:14px}

.toast{
  position:fixed;left:50%;bottom:max(22px,env(safe-area-inset-bottom));transform:translateX(-50%) translateY(8px);
  z-index:80;background:var(--surface-2);color:var(--ink);border:1px solid var(--water);
  padding:9px 16px;border-radius:999px;font-size:13px;font-weight:500;
  opacity:0;pointer-events:none;transition:opacity .18s,transform .18s;box-shadow:var(--shadow);
}
.toast.show{opacity:1;transform:translateX(-50%) translateY(0)}

:focus-visible{outline:2px solid var(--water);outline-offset:2px}
@media (max-width:560px){
  .kpi-strip{grid-template-columns:repeat(2,minmax(0,1fr))}
  .grid{grid-template-columns:1fr}
  .sheet-actions{grid-template-columns:1fr}
}
@media (prefers-reduced-motion:reduce){
  *{transition:none!important;animation:none!important}
}
</style>
</head>
<body>
<div class="wrap">
  <section class="hero" aria-label="站点概览">
    <div class="hero-top">
      <div class="brand">
        <div class="crest" aria-hidden="true">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2.5 4.5 7v10L12 21.5 19.5 17V7L12 2.5Z"/><path d="M12 21.5V12"/><path d="M19.5 7 12 12 4.5 7"/></svg>
        </div>
        <div>
          <h1>iOS-PC 随身装机台</h1>
          <p class="subtitle">玄水冷银 · 明文可审计 · Loon 3.5.1+ / Quantumult X 24h 免电脑直装</p>
        </div>
      </div>
      <button class="icon-btn" id="themeBtn" aria-label="切换明暗主题" title="切换明暗主题"></button>
    </div>

    <div class="kpi-strip" id="kpis"></div>
    <div class="quick-row" id="quick"></div>
  </section>

  <div class="toolbar">
    <div class="search-box">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
      <input class="search" id="q" type="search" placeholder="搜索插件名、用途、文件名或 MitM 域名..." autocomplete="off">
      <button class="search-clear" id="qClear" aria-label="清空搜索">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>
      </button>
    </div>
    <div class="tabs" id="tabs" role="tablist"></div>
  </div>

  <div class="sec-meta">
    <span id="countLabel">加载中</span>
    <span class="mono" style="font-size:11px">TAP CARD FOR DETAILS &amp; SOURCE</span>
  </div>
  <main class="grid" id="grid"></main>
</div>

<div class="backdrop" id="backdrop" aria-hidden="true">
  <div class="sheet" role="dialog" aria-modal="true" aria-labelledby="sheetTitle">
    <div class="handle"></div>
    <div class="sheet-head">
      <div id="sheetIcon"></div>
      <div style="min-width:0;flex:1">
        <div class="title" id="sheetTitle"></div>
        <div class="submeta mono" id="sheetMeta"></div>
      </div>
      <button class="icon-btn" id="sheetClose" aria-label="关闭详情">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>
      </button>
    </div>
    <div class="badges" id="sheetBadges" style="margin-bottom:10px"></div>
    <p class="sheet-desc" id="sheetDesc"></p>
    <div class="sheet-actions" id="sheetActions"></div>
    <div class="detail-box" id="sheetMitm" hidden></div>
    <div class="detail-box" style="margin-bottom:0">
      <b>PLUGIN SOURCE (明文源码)</b>
      <pre class="code mono" id="sheetCode">加载中...</pre>
    </div>
  </div>
</div>

<div class="toast" id="toast" role="status" aria-live="polite"></div>
<script>
const CATALOG = __CATALOG_JSON__;
const STATE = { tab: 'all', q: '' };
const ICONS = {
  sun: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32 1.41-1.41"/></svg>',
  moon: '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11Z"/></svg>',
  download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12m0 0 4-4m-4 4-4-4M4 19h16"/></svg>',
  copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
  code: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m8 9-4 3 4 3m8-6 4 3-4 3M14 5l-4 14"/></svg>',
  bolt: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z"/></svg>',
  key: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="7.5" cy="15.5" r="4.5"/><path d="m11 12 9-9m-3 3 2 2m-4 0 2 2"/></svg>',
};

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

function toast(msg){
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(t._id);
  t._id = setTimeout(() => t.classList.remove('show'), 1900);
}

async function copyText(txt, label){
  try { await navigator.clipboard.writeText(txt); toast('已复制 ' + label); }
  catch { prompt('请手动复制 ' + label, txt); }
}

function applyTheme(theme){
  document.documentElement.setAttribute('data-theme', theme);
  localStorage.setItem('iospc_theme', theme);
  document.getElementById('themeBtn').innerHTML = theme === 'dark' ? ICONS.sun : ICONS.moon;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'dark' ? '#070C14' : '#F1F5F9');
}

function buildBadges(p){
  return [
    p.supersededNote ? '<span class="badge amber">独立轻版 · 已被全能面板整合</span>' : '',
    p.zeroJs ? '<span class="badge wood">零 JS</span>' : '<span class="badge water">轻量 JS</span>',
    p.noMitm ? '<span class="badge wood">免 MITM</span>' : `<span class="badge amber">MITM ${p.mitmHosts.length} 域</span>`,
    p.hasCaptureSwitch ? '<span class="badge metal">抓包开关</span>' : '',
    p.qxImportUrl ? '<span class="badge metal">QX 一键导入</span>' : (p.qxTaskOnly ? '<span class="badge metal">QX 任务库</span>' : ''),
  ].filter(Boolean).join('');
}

function renderIcon(p){
  return p.icon
    ? `<img class="ico" src="${esc(p.icon)}" alt="" loading="lazy" onerror="this.outerHTML='<div class=\\'ico ph\\'>${esc(p.name.slice(0,1))}</div>'">`
    : `<div class="ico ph">${esc(p.name.slice(0,1))}</div>`;
}

function renderTabs(c){
  const defs = [
    ['all', `全部 · ${c.total}`],
    ['checkin', `定时签到 · ${c.checkin}`],
    ['adblock', `净化去广告 · ${c.adblock}`],
    ['tools', `网管与工具 · ${c.tools}`],
    ['zerojs', `零 JS · ${c.zeroJs}`],
    ['nomitm', `免 MITM · ${c.noMitm}`],
  ];
  document.getElementById('tabs').innerHTML = defs.map(([k, lbl]) =>
    `<button class="tab ${STATE.tab===k?'active':''}" role="tab" aria-selected="${STATE.tab===k}" data-tab="${k}">${esc(lbl)}</button>`
  ).join('');
  document.querySelectorAll('.tab').forEach(b => b.onclick = () => { STATE.tab = b.dataset.tab; render(); });
}

const SOURCE_CACHE = new Map();
async function openDetail(id){
  const p = CATALOG.plugins.find(x => x.id === id);
  if (!p) return;
  document.getElementById('sheetIcon').innerHTML = renderIcon(p);
  document.getElementById('sheetTitle').textContent = p.name;
  document.getElementById('sheetMeta').textContent = `${p.id}.lpx${p.date ? ' · ' + p.date : ''}`;
  document.getElementById('sheetBadges').innerHTML = buildBadges(p);
  document.getElementById('sheetDesc').textContent = (p.supersededNote ? `【防重叠提示】${p.supersededNote}\n\n` : '') + (p.desc || '暂无说明');

  const actHtml = [
    `<a class="btn primary" href="${esc(p.loonWebImportUrl)}">${ICONS.download} 一键导入 Loon</a>`,
    p.qxImportUrl ? `<a class="btn" href="${esc(p.qxImportUrl)}">${ICONS.download} 一键导入 QX</a>` : (p.qxTaskOnly && CATALOG.qxGalleryImportUrl ? `<a class="btn" href="${esc(CATALOG.qxGalleryImportUrl)}">${ICONS.download} 导入 QX 任务库</a>` : ''),
    `<button class="btn" onclick='copyText(${JSON.stringify(p.loonUrl)}, "Loon 地址")'>${ICONS.copy} 复制 Loon Raw</button>`,
    p.qxUrl ? `<button class="btn" onclick='copyText(${JSON.stringify(p.qxUrl)}, "QX 片段")'>${ICONS.copy} 复制 QX 片段</button>` : '',
    `<a class="btn" href="${esc(p.loonSchemeUrl)}">${ICONS.bolt} 直拉 loon://</a>`,
    p.qxSchemeUrl ? `<a class="btn" href="${esc(p.qxSchemeUrl)}">${ICONS.bolt} 直拉 quantumult-x://</a>` : '',
  ].filter(Boolean).join('');
  document.getElementById('sheetActions').innerHTML = actHtml;

  const mitmEl = document.getElementById('sheetMitm');
  if (p.mitmHosts && p.mitmHosts.length) {
    mitmEl.hidden = false;
    mitmEl.innerHTML = `<b>MITM HOSTNAME (${p.mitmHosts.length})</b><div class="mono" style="word-break:break-all">${esc(p.mitmHosts.join(', '))}</div>`;
  } else {
    mitmEl.hidden = true;
  }

  const codeEl = document.getElementById('sheetCode');
  const bd = document.getElementById('backdrop');
  bd.classList.add('open');
  bd.setAttribute('aria-hidden', 'false');
  document.body.style.overflow = 'hidden';

  if (SOURCE_CACHE.has(p.loonUrl)) {
    codeEl.textContent = SOURCE_CACHE.get(p.loonUrl);
  } else {
    codeEl.textContent = '拉取明文源码中...';
    try {
      const r = await fetch(p.loonUrl);
      const txt = await r.text();
      SOURCE_CACHE.set(p.loonUrl, txt);
      codeEl.textContent = txt;
    } catch (e) {
      codeEl.textContent = '源码拉取失败: ' + e;
    }
  }
}

function closeDetail(){
  const bd = document.getElementById('backdrop');
  bd.classList.remove('open');
  bd.setAttribute('aria-hidden', 'true');
  document.body.style.overflow = '';
}

function render(){
  renderTabs(CATALOG.counts);
  const q = STATE.q.trim().toLowerCase();
  const list = CATALOG.plugins.filter(p => {
    if (STATE.tab === 'zerojs' && !p.zeroJs) return false;
    if (STATE.tab === 'nomitm' && !p.noMitm) return false;
    if (['checkin','adblock','tools'].includes(STATE.tab) && p.category !== STATE.tab) return false;
    if (!q) return true;
    return [p.name, p.desc, p.id, p.tag, ...(p.mitmHosts || [])].join(' ').toLowerCase().includes(q);
  });

  document.getElementById('countLabel').textContent = `当前显示 ${list.length} / ${CATALOG.counts.total} 项`;
  const grid = document.getElementById('grid');
  if (!list.length) {
    grid.innerHTML = '<div class="empty">没有匹配的插件，试试换个关键词或切换分类</div>';
    return;
  }

  grid.innerHTML = list.map(p => `
    <article class="card">
      <div class="card-head" onclick='openDetail(${JSON.stringify(p.id)})'>
        ${renderIcon(p)}
        <div class="card-title-wrap">
          <div class="title">${esc(p.name)}</div>
          <div class="submeta mono">${esc(p.categoryLabel)} · ${esc(p.id)}${p.date ? ' · ' + esc(p.date) : ''}</div>
        </div>
      </div>
      <div class="badges">${buildBadges(p)}</div>
      <div class="desc" onclick='openDetail(${JSON.stringify(p.id)})'>${esc(p.desc)}</div>
      <div class="card-actions">
        <a class="btn primary" href="${esc(p.loonWebImportUrl)}">${ICONS.download} Loon</a>
        ${p.qxImportUrl ? `<a class="btn" href="${esc(p.qxImportUrl)}">${ICONS.download} QX</a>` : (p.qxTaskOnly && CATALOG.qxGalleryImportUrl ? `<a class="btn" href="${esc(CATALOG.qxGalleryImportUrl)}">${ICONS.download} QX任务</a>` : `<button class="btn" onclick='copyText(${JSON.stringify(p.loonUrl)}, "Loon 地址")'>${ICONS.copy} 链接</button>`)}
        <button class="btn compact" aria-label="查看详情与源码" title="详情与源码" onclick='openDetail(${JSON.stringify(p.id)})'>${ICONS.code}</button>
      </div>
    </article>
  `).join('');
}

// Init
applyTheme(localStorage.getItem('iospc_theme') || 'dark');
document.getElementById('themeBtn').onclick = () => {
  applyTheme(document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark');
};
document.getElementById('kpis').innerHTML = [
  ['总插件数', CATALOG.counts.total, ''],
  ['零 JS 纯重写', CATALOG.counts.zeroJs, 'wood'],
  ['免 MITM', CATALOG.counts.noMitm, 'water'],
  ['定时签到', CATALOG.counts.checkin, ''],
].map(([lbl, num, cls]) => `<div class="kpi"><div class="kpi-num mono ${cls}">${num}</div><div class="kpi-lbl">${lbl}</div></div>`).join('');

document.getElementById('quick').innerHTML = [
  `<a class="qbtn primary" href="${esc(CATALOG.loonConfImportUrl)}">${ICONS.download} 导入 Loon 主配置</a>`,
  CATALOG.qxGalleryImportUrl ? `<a class="qbtn" href="${esc(CATALOG.qxGalleryImportUrl)}">${ICONS.download} 一键导入 QX 任务库</a>` : '',
  `<button class="qbtn" onclick='copyText(${JSON.stringify(CATALOG.qxConfUrl)}, "QX 基线")'>${ICONS.copy} 复制 QX 基线</button>`,
  CATALOG.boxjsUrl ? `<button class="qbtn" onclick='copyText(${JSON.stringify(CATALOG.boxjsUrl)}, "BoxJs 订阅")'>${ICONS.key} BoxJs 凭据订阅</button>` : '',
  `<a class="qbtn" href="${esc(CATALOG.repo)}/actions" target="_blank" rel="noopener">${ICONS.bolt} 手机云端生成签到</a>`,
].filter(Boolean).join('');

const qInput = document.getElementById('q');
const qClear = document.getElementById('qClear');
qInput.addEventListener('input', (e) => {
  STATE.q = e.target.value;
  qClear.classList.toggle('show', Boolean(STATE.q));
  render();
});
qClear.onclick = () => { STATE.q = ''; qInput.value = ''; qClear.classList.remove('show'); qInput.focus(); render(); };

document.getElementById('sheetClose').onclick = closeDetail;
document.getElementById('backdrop').addEventListener('click', (e) => { if (e.target.id === 'backdrop') closeDetail(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeDetail(); });
render();
</script>
</body>
</html>
"""


def render_site(out_dir: Path, root: Path = ROOT) -> dict[str, object]:
    catalog = build_public_catalog(root)
    out_dir.mkdir(parents=True, exist_ok=True)
    safe_json = json.dumps(catalog, ensure_ascii=False).replace("</", "<\\/")
    html = PAGES_HTML.replace("__CATALOG_JSON__", safe_json)
    (out_dir / "index.html").write_text(html, encoding="utf-8", newline="\n")
    (out_dir / "catalog.json").write_text(
        json.dumps(catalog, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
        newline="\n",
    )
    (out_dir / ".nojekyll").write_text("", encoding="utf-8")
    return catalog


def main() -> int:
    ap = argparse.ArgumentParser(description="Build static GitHub Pages plugin store for LinVireo/ios-pc")
    ap.add_argument("--out", type=Path, default=ROOT / "dist" / "site")
    args = ap.parse_args()
    cat = render_site(args.out, ROOT)
    print(f"PAGES BUILD PASS: {cat['counts']['total']} plugins -> {args.out}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
