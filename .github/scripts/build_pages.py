#!/usr/bin/env python3
"""构建 24/7 免电脑 GitHub Pages 手机装机商店静态站（零第三方依赖，仅读公开目录）。

视觉方向：2026 现代极简工具风（Linear / Raycast / Apple Liquid Glass 质感），
隐性保留水/金冷峻高对比基调，带专属图标、PWA manifest、无冗余副标题噪音。
用法：
  python3 .github/scripts/build_pages.py --out dist/site
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
import urllib.parse
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
REPO_SLUG = "LinVireo/ios-pc"
RAW_PREFIX = f"https://raw.githubusercontent.com/{REPO_SLUG}/main/"
SITE_URL = "https://linvireo.github.io/ios-pc/"
CATEGORY_LABELS = {
    "adblock": "去广告",
    "tools": "工具",
    "checkin": "签到",
}

SUPERSEDED_BY_PANEL: dict[str, str] = {
    "tools/edge-preflight": "已整合进「随身全能网管台 (loon-panel)」，仅需独立长按单测时选用",
    "tools/ippure-check": "出口纯净度探测已内置于「随身全能网管台 (loon-panel)」，仅需单测 IPPure 时选用",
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
<meta name="apple-mobile-web-app-title" content="iOS-PC">
<meta name="theme-color" content="#090B10">
<meta property="og:title" content="iOS-PC · Loon & QX 插件中心">
<meta property="og:description" content="明文可审计 · Loon 3.5.1+ / Quantumult X 双端一键导入">
<meta property="og:image" content="https://linvireo.github.io/ios-pc/icon-512.png">
<link rel="icon" type="image/svg+xml" href="./favicon.svg">
<link rel="icon" type="image/png" sizes="64x64" href="./favicon.png">
<link rel="apple-touch-icon" sizes="180x180" href="./apple-touch-icon.png">
<link rel="manifest" href="./manifest.webmanifest">
<title>iOS-PC 随身装机商店</title>
<style>
:root{
  color-scheme:dark;
  --bg:#090B10;
  --bg-subtle:#0E121B;
  --card:rgba(19,24,35,.72);
  --card-solid:#131823;
  --card-hover:rgba(26,33,48,.88);
  --ink:#F3F6FA;
  --ink-2:#9AA6B8;
  --muted:#67748A;
  --hair:rgba(255,255,255,.08);
  --hair-hi:rgba(255,255,255,.16);
  --accent:#38BDF8;
  --accent-soft:rgba(56,189,248,.12);
  --accent-ink:#03121E;
  --ok:#34D399;
  --ok-soft:rgba(52,211,153,.11);
  --warn:#EAB308;
  --warn-soft:rgba(234,179,8,.12);
  --pill:rgba(255,255,255,.05);
  --code:#0B0E15;
  --shadow:0 20px 50px -20px rgba(0,0,0,.75);
}
html[data-theme="light"]{
  color-scheme:light;
  --bg:#F5F7FA;
  --bg-subtle:#EDF1F7;
  --card:rgba(255,255,255,.86);
  --card-solid:#FFFFFF;
  --card-hover:#FFFFFF;
  --ink:#0B1220;
  --ink-2:#475569;
  --muted:#7B879B;
  --hair:rgba(15,23,42,.08);
  --hair-hi:rgba(15,23,42,.16);
  --accent:#0284C7;
  --accent-soft:rgba(2,132,199,.10);
  --accent-ink:#FFFFFF;
  --ok:#059669;
  --ok-soft:rgba(5,150,105,.10);
  --warn:#B45309;
  --warn-soft:rgba(180,83,9,.10);
  --pill:rgba(15,23,42,.045);
  --code:#F1F5F9;
  --shadow:0 18px 40px -20px rgba(15,23,42,.14);
}
*{box-sizing:border-box;-webkit-tap-highlight-color:transparent}
html,body{margin:0;padding:0;min-height:100%;overscroll-behavior-y:contain}
body{
  font-family:-apple-system,BlinkMacSystemFont,"SF Pro Display","SF Pro Text","PingFang SC","Inter",sans-serif;
  background:
    radial-gradient(900px 420px at 50% -120px, rgba(56,189,248,.11), transparent 70%),
    var(--bg);
  color:var(--ink);
  line-height:1.5;
  -webkit-font-smoothing:antialiased;
}
.mono{font-family:ui-monospace,"SF Mono","JetBrains Mono",Menlo,monospace;font-variant-numeric:tabular-nums}

/* Top Floating Glass Nav */
.nav{
  position:sticky;top:0;z-index:30;
  backdrop-filter:blur(22px) saturate(160%);-webkit-backdrop-filter:blur(22px) saturate(160%);
  background:color-mix(in srgb, var(--bg) 76%, transparent);
  border-bottom:1px solid var(--hair);
}
.nav-in{
  max-width:1120px;margin:0 auto;
  padding:max(10px,env(safe-area-inset-top)) 16px 10px;
  display:flex;align-items:center;justify-content:space-between;gap:12px;
}
.brand{display:flex;align-items:center;gap:10px;text-decoration:none;color:var(--ink)}
.brand img{width:30px;height:30px;border-radius:8px;box-shadow:0 2px 10px rgba(0,0,0,.35)}
.brand-name{font-size:15px;font-weight:700;letter-spacing:-.25px}
.brand-ver{font-size:11px;color:var(--muted);padding:2px 7px;border-radius:999px;background:var(--pill);border:1px solid var(--hair)}
.nav-right{display:flex;align-items:center;gap:8px}

/* Client Mode Switcher (Loon / QX) */
.client-switch{
  display:inline-flex;padding:3px;border-radius:10px;
  background:var(--pill);border:1px solid var(--hair);
}
.cs-btn{
  border:none;background:transparent;color:var(--ink-2);
  padding:5px 11px;border-radius:7px;font-size:12px;font-weight:600;cursor:pointer;
  transition:all .16s ease;
}
.cs-btn.active{background:var(--card-solid);color:var(--ink);box-shadow:0 1px 4px rgba(0,0,0,.22)}
.icon-btn{
  width:36px;height:36px;border-radius:10px;border:1px solid var(--hair);
  background:var(--pill);color:var(--ink);display:grid;place-items:center;cursor:pointer;
  transition:border-color .16s,transform .14s;
}
.icon-btn:hover{border-color:var(--hair-hi)}
.icon-btn:active{transform:scale(.95)}

.wrap{max-width:1120px;margin:0 auto;padding:24px 16px max(64px,env(safe-area-inset-bottom))}

/* Editorial Minimal Hero */
.hero{
  display:grid;grid-template-columns:1.35fr 1fr;gap:16px;align-items:end;
  margin-bottom:22px;
}
.hero h1{
  margin:0;font-size:clamp(26px,4.5vw,38px);font-weight:750;
  letter-spacing:-.035em;line-height:1.12;
  background:linear-gradient(180deg,var(--ink) 35%, var(--ink-2) 100%);
  -webkit-background-clip:text;background-clip:text;color:transparent;
}
.hero p{margin:10px 0 0;font-size:14px;color:var(--ink-2);max-width:460px}
.bento-stats{
  display:grid;grid-template-columns:repeat(4,1fr);gap:8px;
}
.stat{
  background:var(--card);border:1px solid var(--hair);border-radius:14px;
  padding:12px 12px 11px;backdrop-filter:blur(12px);
}
.stat-n{font-size:20px;font-weight:700;letter-spacing:-.02em;line-height:1.1}
.stat-n.ac{color:var(--accent)}.stat-n.ok{color:var(--ok)}
.stat-l{font-size:11px;color:var(--muted);margin-top:4px}

/* Action Dock */
.dock{
  display:flex;flex-wrap:wrap;gap:8px;margin-bottom:20px;
}
.dock-btn{
  display:inline-flex;align-items:center;gap:7px;height:40px;padding:0 14px;
  border-radius:11px;font-size:13px;font-weight:600;text-decoration:none;cursor:pointer;
  border:1px solid var(--hair);background:var(--card);color:var(--ink);
  backdrop-filter:blur(12px);transition:all .16s ease;
}
.dock-btn:hover{border-color:var(--hair-hi);background:var(--card-hover)}
.dock-btn:active{transform:scale(.98)}
.dock-btn.primary{
  background:var(--ink);color:var(--bg);border-color:transparent;
}
.dock-btn svg{width:15px;height:15px;flex:none;opacity:.88}

/* Command Search + Filter Row */
.controls{
  display:flex;flex-wrap:wrap;align-items:center;gap:10px;
  margin-bottom:14px;
}
.search-wrap{
  position:relative;flex:1 1 280px;display:flex;align-items:center;
}
.search-wrap svg.s-ico{
  position:absolute;left:13px;width:16px;height:16px;color:var(--muted);pointer-events:none;
}
.search{
  width:100%;height:42px;padding:0 64px 0 38px;border-radius:12px;
  border:1px solid var(--hair);background:var(--card);color:var(--ink);
  font-size:14px;outline:none;transition:border-color .16s,box-shadow .16s;
}
.search::placeholder{color:var(--muted)}
.search:focus{border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-soft)}
.kbd{
  position:absolute;right:10px;font-size:11px;color:var(--muted);
  padding:2px 6px;border-radius:6px;background:var(--pill);border:1px solid var(--hair);
  pointer-events:none;
}
.search-clear{
  position:absolute;right:8px;width:28px;height:28px;border:none;border-radius:7px;
  background:var(--pill);color:var(--ink-2);cursor:pointer;display:none;place-items:center;
}
.search-clear.show{display:grid}

.pills{
  display:flex;gap:6px;overflow-x:auto;scrollbar-width:none;-webkit-overflow-scrolling:touch;
}
.pills::-webkit-scrollbar{display:none}
.pill{
  flex:0 0 auto;height:36px;padding:0 13px;border-radius:999px;
  border:1px solid var(--hair);background:transparent;color:var(--ink-2);
  font-size:13px;font-weight:500;cursor:pointer;transition:all .15s ease;
}
.pill:hover{color:var(--ink);border-color:var(--hair-hi)}
.pill.active{background:var(--accent-soft);border-color:var(--accent);color:var(--accent);font-weight:600}

.list-bar{
  display:flex;justify-content:space-between;align-items:center;
  font-size:12px;color:var(--muted);margin:4px 2px 12px;
}

/* Cards */
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(310px,1fr));gap:12px}
.card{
  position:relative;
  background:var(--card);border:1px solid var(--hair);border-radius:16px;
  padding:15px;display:flex;flex-direction:column;gap:12px;
  backdrop-filter:blur(12px);
  transition:border-color .18s,background .18s,transform .18s,box-shadow .18s;
}
.card:hover{border-color:var(--hair-hi);background:var(--card-hover);transform:translateY(-1px);box-shadow:var(--shadow)}
.card.dim{opacity:.76}
.card-top{display:flex;align-items:center;gap:12px;cursor:pointer}
.app-ico{
  width:46px;height:46px;border-radius:12px;object-fit:cover;flex:0 0 46px;
  background:var(--bg-subtle);border:1px solid var(--hair);
}
.app-ico.ph{
  display:grid;place-items:center;font-weight:700;font-size:17px;
  color:var(--accent);background:var(--accent-soft);
}
.meta-col{min-width:0;flex:1}
.card-title{
  font-size:15px;font-weight:650;letter-spacing:-.01em;
  white-space:nowrap;overflow:hidden;text-overflow:ellipsis;
}
.card-sub{font-size:11.5px;color:var(--muted);margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.card-desc{
  font-size:13px;color:var(--ink-2);line-height:1.52;
  display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;
  min-height:39px;cursor:pointer;
}
.tags{display:flex;flex-wrap:wrap;gap:6px}
.tag{
  font-size:11px;font-weight:500;padding:2px 8px;border-radius:6px;
  background:var(--pill);color:var(--ink-2);border:1px solid var(--hair);
}
.tag.ok{background:var(--ok-soft);color:var(--ok);border-color:transparent}
.tag.ac{background:var(--accent-soft);color:var(--accent);border-color:transparent}
.tag.warn{background:var(--warn-soft);color:var(--warn);border-color:transparent}

.card-foot{display:flex;gap:8px;margin-top:auto}
.cta{
  flex:1;height:40px;padding:0 12px;border-radius:10px;
  font-size:13px;font-weight:600;text-decoration:none;cursor:pointer;
  display:inline-flex;align-items:center;justify-content:center;gap:6px;
  border:1px solid var(--hair);background:var(--pill);color:var(--ink);
  transition:all .15s ease;
}
.cta:hover{border-color:var(--hair-hi)}
.cta:active{transform:scale(.97)}
.cta.primary{background:var(--accent);color:var(--accent-ink);border-color:transparent}
.cta.sq{flex:0 0 40px;padding:0}
.cta svg{width:14px;height:14px;flex:none}

/* Bottom Sheet */
.backdrop{
  position:fixed;inset:0;z-index:60;background:rgba(4,6,11,.66);
  backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);
  opacity:0;pointer-events:none;transition:opacity .2s ease;
  display:flex;align-items:flex-end;justify-content:center;
}
.backdrop.open{opacity:1;pointer-events:auto}
.sheet{
  width:100%;max-width:680px;max-height:86vh;overflow-y:auto;
  background:var(--card-solid);border:1px solid var(--hair-hi);
  border-radius:22px 22px 0 0;
  padding:10px 20px max(24px,env(safe-area-inset-bottom));
  transform:translateY(24px);transition:transform .22s cubic-bezier(.22,1,.36,1);
  box-shadow:0 -20px 60px rgba(0,0,0,.55);
}
.backdrop.open .sheet{transform:translateY(0)}
.handle{width:36px;height:4px;border-radius:999px;background:var(--hair-hi);margin:2px auto 16px}
.sheet-head{display:flex;align-items:center;gap:12px;margin-bottom:12px}
.sheet-desc{font-size:13.5px;color:var(--ink-2);line-height:1.62;margin:0 0 14px;white-space:pre-line}
.sheet-grid{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-bottom:14px}
.info-panel{
  background:var(--bg-subtle);border:1px solid var(--hair);border-radius:12px;
  padding:12px;margin-bottom:12px;font-size:12px;color:var(--ink-2);
}
.info-panel b{display:block;font-size:11px;color:var(--muted);letter-spacing:.04em;text-transform:uppercase;margin-bottom:6px}
pre.code{
  margin:0;max-height:300px;overflow:auto;background:var(--code);
  border:1px solid var(--hair);border-radius:10px;padding:12px;
  font-size:11.5px;line-height:1.55;color:var(--ink);white-space:pre-wrap;word-break:break-all;
}
/* Studio Drawer Form */
.seg2{display:inline-flex;padding:3px;border-radius:10px;background:var(--pill);border:1px solid var(--hair);margin-bottom:12px}
.seg2 button{border:none;background:transparent;color:var(--ink-2);padding:6px 12px;border-radius:7px;font-size:12.5px;font-weight:600;cursor:pointer;transition:all .15s}
.seg2 button.active{background:var(--card-solid);color:var(--ink);box-shadow:0 1px 4px rgba(0,0,0,.22)}
.field{margin-bottom:10px}
.field label{display:block;font-size:11.5px;font-weight:600;color:var(--muted);margin-bottom:4px}
.field input,.field textarea,.field select{
  width:100%;padding:9px 11px;border-radius:10px;border:1px solid var(--hair);
  background:var(--bg-subtle);color:var(--ink);font-size:13px;outline:none;font-family:inherit;
}
.field textarea{min-height:92px;resize:vertical;font-family:ui-monospace,"SF Mono",Menlo,monospace;font-size:11.5px}
.field input:focus,.field textarea:focus,.field select:focus{border-color:var(--accent);box-shadow:0 0 0 3px var(--accent-soft)}
.field-row{display:grid;grid-template-columns:1fr 1fr;gap:8px}
.radar-card{
  display:flex;align-items:center;justify-content:space-between;gap:10px;
  padding:9px 11px;border-radius:10px;background:var(--bg-subtle);border:1px solid var(--hair);
  margin-bottom:8px;font-size:12px;
}
.radar-host{font-weight:600;color:var(--ink);word-break:break-all}
.radar-used{color:var(--muted);font-size:11.5px;margin-top:2px}
.empty{grid-column:1/-1;text-align:center;color:var(--muted);padding:56px 16px;font-size:14px}
.toast{
  position:fixed;left:50%;bottom:max(22px,env(safe-area-inset-bottom));
  transform:translateX(-50%) translateY(8px);z-index:90;
  background:var(--card-solid);color:var(--ink);border:1px solid var(--accent);
  padding:9px 16px;border-radius:999px;font-size:13px;font-weight:500;
  opacity:0;pointer-events:none;transition:all .18s ease;box-shadow:var(--shadow);
}
.toast.show{opacity:1;transform:translateX(-50%) translateY(0)}

@media (max-width:820px){
  .hero{grid-template-columns:1fr;gap:14px}
}
@media (max-width:560px){
  .wrap{padding-top:16px}
  .bento-stats{grid-template-columns:repeat(2,1fr)}
  .grid{grid-template-columns:1fr}
  .sheet-grid{grid-template-columns:1fr}
  .kbd{display:none}
}
@media (prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}}
</style>
</head>
<body>
<header class="nav">
  <div class="nav-in">
    <a class="brand" href="./">
      <img src="./favicon.png" alt="iOS-PC" width="30" height="30">
      <span class="brand-name">iOS-PC</span>
      <span class="brand-ver mono">v3.5</span>
    </a>
    <div class="nav-right">
      <div class="client-switch" role="group" aria-label="目标客户端">
        <button class="cs-btn" data-client="loon">Loon</button>
        <button class="cs-btn" data-client="qx">QX</button>
      </div>
      <button class="icon-btn" id="themeBtn" aria-label="切换明暗模式" title="切换明暗模式"></button>
    </div>
  </div>
</header>

<div class="wrap">
  <section class="hero">
    <div>
      <h1>随身插件与脚本中心</h1>
      <p>明文可审计、零依赖双端同源。在顶部切换 Loon / QX，手机随时一键导入，无需电脑。</p>
    </div>
    <div class="bento-stats" id="stats"></div>
  </section>

  <div class="dock" id="dock"></div>

  <div class="controls">
    <div class="search-wrap">
      <svg class="s-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>
      <input class="search" id="q" type="search" placeholder="搜索插件、用途或 MitM 域名..." autocomplete="off">
      <span class="kbd mono" id="kbd">/</span>
      <button class="search-clear" id="qClear" aria-label="清空搜索">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>
      </button>
    </div>
    <div class="pills" id="tabs" role="tablist"></div>
  </div>

  <div class="list-bar">
    <span id="countLabel"></span>
    <span class="mono" style="font-size:11px">TAP CARD · SOURCE &amp; MITM</span>
  </div>

  <main class="grid" id="grid"></main>
</div>

<div class="backdrop" id="backdrop" aria-hidden="true">
  <div class="sheet" role="dialog" aria-modal="true" aria-labelledby="sheetTitle">
    <div class="handle"></div>
    <div class="sheet-head">
      <div id="sheetIcon"></div>
      <div class="meta-col">
        <div class="card-title" id="sheetTitle"></div>
        <div class="card-sub mono" id="sheetMeta"></div>
      </div>
      <button class="icon-btn" id="sheetClose" aria-label="关闭">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>
      </button>
    </div>
    <div class="tags" id="sheetTags" style="margin-bottom:12px"></div>
    <p class="sheet-desc" id="sheetDesc"></p>
    <div class="sheet-grid" id="sheetActions"></div>
    <div class="info-panel" id="sheetMitm" hidden></div>
    <div class="info-panel" style="margin-bottom:0">
      <b>明文源码</b>
      <pre class="code mono" id="sheetCode">加载中...</pre>
    </div>
  </div>
</div>

<div class="backdrop" id="studioBackdrop" aria-hidden="true">
  <div class="sheet" role="dialog" aria-modal="true" aria-labelledby="studioTitle">
    <div class="handle"></div>
    <div class="sheet-head">
      <div class="meta-col">
        <div class="card-title" id="studioTitle">手机离线工坊</div>
        <div class="card-sub">纯浏览器本地运算 · 零数据上传 · 粘贴抓包/JSON 即出插件</div>
      </div>
      <button class="icon-btn" id="studioClose" aria-label="关闭工坊">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6 6 18M6 6l12 12"/></svg>
      </button>
    </div>

    <div class="seg2" role="tablist">
      <button class="active" data-stab="jq" onclick="switchStudioTab('jq')">零 JS 去广告生成</button>
      <button data-stab="checkin" onclick="switchStudioTab('checkin')">抓包转签到</button>
      <button data-stab="radar" onclick="switchStudioTab('radar')">MitM 冲突雷达</button>
    </div>

    <div id="stab-jq">
      <div class="field-row">
        <div class="field"><label>插件名称</label><input id="jqName" placeholder="例如：某 App 净化" value="自定义页面净化"></div>
        <div class="field"><label>目标接口 URL（从抓包复制）</label><input id="jqUrl" placeholder="https://api.example.com/v1/home"></div>
      </div>
      <div class="field"><label>要删掉的 JSON 路径（逗号分隔，支持嵌套如 data.banner, data.ads）</label><input id="jqKeys" placeholder="data.banner, data.popup, ads"></div>
      <div class="field"><label>可选：粘贴响应 JSON 样例（本机离线试跑预览，不发任何网络请求）</label><textarea id="jqSample" placeholder='{"code":0,"data":{"banner":[{"ad":1}],"items":["ok"]}}'></textarea></div>
      <div class="sheet-grid">
        <button class="cta primary" onclick="runJqForge()">生成 Loon + QX 双端代码</button>
        <button class="cta" onclick="copyStudioOut('jqOutLoon', 'Loon .lpx')">复制 Loon .lpx</button>
      </div>
      <div class="info-panel" id="jqPreviewBox" hidden><b>离线试跑清洗后 JSON</b><pre class="code mono" id="jqPreview"></pre></div>
      <div class="info-panel"><b>Loon Rewrite v2 (.lpx)</b><pre class="code mono" id="jqOutLoon">填写 URL 和要删的字段路径后点击生成...</pre></div>
      <div class="info-panel" style="margin-bottom:0">
        <b>Quantumult X (.snippet) <button class="pill" style="height:24px;font-size:11px;margin-left:8px" onclick="copyStudioOut('jqOutQx', 'QX .snippet')">复制</button></b>
        <pre class="code mono" id="jqOutQx"></pre>
      </div>
    </div>

    <div id="stab-checkin" hidden>
      <div class="field"><label>粘贴完整 URL、curl 命令或抓包请求头（本机解析，绝不上传 Cookie/Token）</label><textarea id="ckRaw" placeholder="直接粘贴 Loon 抓包复制的 URL 或 curl 'https://api.example.com/v1/sign' -X POST ..."></textarea></div>
      <div class="field-row">
        <div class="field"><label>英文短名 (slug)</label><input id="ckSlug" placeholder="my-app"></div>
        <div class="field"><label>中文名称</label><input id="ckTitle" placeholder="我的应用"></div>
      </div>
      <div class="field-row">
        <div class="field"><label>请求方法</label><select id="ckMethod"><option value="POST">POST</option><option value="GET">GET</option></select></div>
        <div class="field"><label>定时 Cron</label><input id="ckCron" value="30 8 * * *"></div>
      </div>
      <div class="sheet-grid">
        <button class="cta primary" onclick="runCheckinAnalyze()">本机脱敏解析并评级</button>
        <a class="cta" href="https://github.com/LinVireo/ios-pc/actions/workflows/forge-checkin.yml" target="_blank" rel="noopener">去 GitHub 云端一键建 PR</a>
      </div>
      <div class="info-panel" id="ckGradeBox" hidden><b>重放可行性评级（自动检测动态验签）</b><div id="ckGrade"></div></div>
      <div class="info-panel" style="margin-bottom:0">
        <b>已整理好的云端 Forge 参数（可直接照填或复制）</b>
        <pre class="code mono" id="ckOut">粘贴 URL / curl 后点「本机脱敏解析并评级」...</pre>
      </div>
    </div>

    <div id="stab-radar" hidden>
      <div class="info-panel">
        <b>全仓 50 个插件 MitM 域名重叠与覆盖扫描</b>
        <div style="font-size:12px;color:var(--ink-2)">同域名被多插件同时启用时可能争抢响应体，建议按需单开或确认路径无交集。</div>
      </div>
      <div id="radarList"></div>
    </div>
  </div>
</div>

<div class="toast" id="toast" role="status" aria-live="polite"></div>
<script>
const CATALOG = __CATALOG_JSON__;
const STATE = {
  tab: 'all',
  q: '',
  client: localStorage.getItem('iospc_client') || 'loon',
};
const SVG = {
  sun:'<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32 1.41-1.41"/></svg>',
  moon:'<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11Z"/></svg>',
  dl:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12m0 0 4-4m-4 4-4-4M4 19h16"/></svg>',
  cp:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
  code:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m8 9-4 3 4 3m8-6 4 3-4 3M14 5l-4 14"/></svg>',
  bolt:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M13 2 4 14h7l-1 8 9-12h-7l1-8Z"/></svg>',
  key:'<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="7.5" cy="15.5" r="4.5"/><path d="m11 12 9-9m-3 3 2 2m-4 0 2 2"/></svg>',
};

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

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

function applyTheme(t){
  document.documentElement.setAttribute('data-theme', t);
  try { localStorage.setItem('iospc_theme', t); } catch {}
  document.getElementById('themeBtn').innerHTML = t === 'dark' ? SVG.sun : SVG.moon;
  const m = document.querySelector('meta[name="theme-color"]');
  if (m) m.setAttribute('content', t === 'dark' ? '#090B10' : '#F5F7FA');
}

function applyClient(c){
  STATE.client = c === 'qx' ? 'qx' : 'loon';
  try { localStorage.setItem('iospc_client', STATE.client); } catch {}
  document.querySelectorAll('.cs-btn').forEach(b => b.classList.toggle('active', b.dataset.client === STATE.client));
  renderDock();
  render();
}

function iconHtml(p){
  return p.icon
    ? `<img class="app-ico" src="${esc(p.icon)}" alt="" loading="lazy" onerror="this.outerHTML='<div class=\\'app-ico ph\\'>${esc(p.name.slice(0,1))}</div>'">`
    : `<div class="app-ico ph">${esc(p.name.slice(0,1))}</div>`;
}

function tagsHtml(p){
  return [
    p.supersededNote ? '<span class="tag warn">已被全能面板整合</span>' : '',
    p.zeroJs ? '<span class="tag ok">零 JS</span>' : '<span class="tag ac">轻量 JS</span>',
    p.noMitm ? '<span class="tag ok">免 MITM</span>' : `<span class="tag">MITM · ${p.mitmHosts.length}</span>`,
    p.hasCaptureSwitch ? '<span class="tag">抓包开关</span>' : '',
  ].filter(Boolean).join('');
}

function renderDock(){
  const isQx = STATE.client === 'qx';
  const items = isQx ? [
    CATALOG.qxGalleryImportUrl ? `<a class="dock-btn primary" href="${esc(CATALOG.qxGalleryImportUrl)}">${SVG.dl} 一键导入 QX 任务库</a>` : '',
    `<button class="dock-btn" onclick='copyText(${JSON.stringify(CATALOG.qxConfUrl)}, "QX 基线")'>${SVG.cp} 复制 QX 基线</button>`,
    CATALOG.boxjsUrl ? `<button class="dock-btn" onclick='copyText(${JSON.stringify(CATALOG.boxjsUrl)}, "BoxJs 订阅")'>${SVG.key} BoxJs 凭据</button>` : '',
    `<button class="dock-btn" onclick="openStudio('jq')">${SVG.bolt} 手机离线工坊</button>`,
  ] : [
    `<a class="dock-btn primary" href="${esc(CATALOG.loonConfImportUrl)}">${SVG.dl} 导入 Loon 主配置</a>`,
    CATALOG.boxjsUrl ? `<button class="dock-btn" onclick='copyText(${JSON.stringify(CATALOG.boxjsUrl)}, "BoxJs 订阅")'>${SVG.key} BoxJs 凭据</button>` : '',
    CATALOG.qxGalleryImportUrl ? `<a class="dock-btn" href="${esc(CATALOG.qxGalleryImportUrl)}">${SVG.dl} QX 任务库</a>` : '',
    `<button class="dock-btn" onclick="openStudio('jq')">${SVG.bolt} 手机离线工坊</button>`,
  ];
  document.getElementById('dock').innerHTML = items.filter(Boolean).join('');
}

function renderTabs(c){
  const defs = [
    ['all', `全部 ${c.total}`],
    ['checkin', `签到 ${c.checkin}`],
    ['adblock', `去广告 ${c.adblock}`],
    ['tools', `工具 ${c.tools}`],
    ['zerojs', `零 JS ${c.zeroJs}`],
    ['nomitm', `免 MITM ${c.noMitm}`],
  ];
  document.getElementById('tabs').innerHTML = defs.map(([k, lbl]) =>
    `<button class="pill ${STATE.tab===k?'active':''}" role="tab" aria-selected="${STATE.tab===k}" data-tab="${k}">${esc(lbl)}</button>`
  ).join('');
  document.querySelectorAll('.pill').forEach(b => b.onclick = () => { STATE.tab = b.dataset.tab; render(); });
}

const SRC_CACHE = new Map();
async function openDetail(id){
  const p = CATALOG.plugins.find(x => x.id === id);
  if (!p) return;
  const isQx = STATE.client === 'qx';
  document.getElementById('sheetIcon').innerHTML = iconHtml(p);
  document.getElementById('sheetTitle').textContent = p.name;
  document.getElementById('sheetMeta').textContent = `${p.id}${isQx && p.qxUrl ? '.snippet' : '.lpx'}${p.date ? ' · ' + p.date : ''}`;
  document.getElementById('sheetTags').innerHTML = tagsHtml(p);
  document.getElementById('sheetDesc').textContent = (p.supersededNote ? `提示：${p.supersededNote}\n\n` : '') + (p.desc || '');

  const actions = [
    `<a class="cta ${isQx ? '' : 'primary'}" href="${esc(p.loonWebImportUrl)}">${SVG.dl} 一键导入 Loon</a>`,
    p.qxImportUrl
      ? `<a class="cta ${isQx ? 'primary' : ''}" href="${esc(p.qxImportUrl)}">${SVG.dl} 一键导入 QX</a>`
      : (p.qxTaskOnly && CATALOG.qxGalleryImportUrl
          ? `<a class="cta ${isQx ? 'primary' : ''}" href="${esc(CATALOG.qxGalleryImportUrl)}">${SVG.dl} 导入 QX 任务库</a>`
          : ''),
    `<button class="cta" onclick='copyText(${JSON.stringify(p.loonUrl)}, "Loon Raw")'>${SVG.cp} 复制 Loon 链接</button>`,
    p.qxUrl ? `<button class="cta" onclick='copyText(${JSON.stringify(p.qxUrl)}, "QX Snippet")'>${SVG.cp} 复制 QX 链接</button>` : '',
    `<a class="cta" href="${esc(p.loonSchemeUrl)}">${SVG.bolt} loon:// 直拉</a>`,
    p.qxSchemeUrl ? `<a class="cta" href="${esc(p.qxSchemeUrl)}">${SVG.bolt} quantumult-x:// 直拉</a>` : '',
  ].filter(Boolean).join('');
  document.getElementById('sheetActions').innerHTML = actions;

  const mitmEl = document.getElementById('sheetMitm');
  if (p.mitmHosts && p.mitmHosts.length) {
    mitmEl.hidden = false;
    mitmEl.innerHTML = `<b>MITM HOSTNAME (${p.mitmHosts.length})</b><div class="mono" style="word-break:break-all">${esc(p.mitmHosts.join(', '))}</div>`;
  } else {
    mitmEl.hidden = true;
  }

  const srcUrl = (isQx && p.qxUrl) ? p.qxUrl : p.loonUrl;
  const codeEl = document.getElementById('sheetCode');
  const bd = document.getElementById('backdrop');
  bd.classList.add('open');
  bd.setAttribute('aria-hidden', 'false');
  document.body.style.overflow = 'hidden';

  if (SRC_CACHE.has(srcUrl)) {
    codeEl.textContent = SRC_CACHE.get(srcUrl);
  } else {
    codeEl.textContent = '拉取源码中...';
    try {
      const r = await fetch(srcUrl);
      const txt = await r.text();
      SRC_CACHE.set(srcUrl, txt);
      codeEl.textContent = txt;
    } catch (e) { codeEl.textContent = '拉取失败: ' + e; }
  }
}

function closeDetail(){
  const bd = document.getElementById('backdrop');
  bd.classList.remove('open');
  bd.setAttribute('aria-hidden', 'true');
  document.body.style.overflow = '';
}

function openStudio(tab = 'jq'){
  const bd = document.getElementById('studioBackdrop');
  bd.classList.add('open');
  bd.setAttribute('aria-hidden', 'false');
  document.body.style.overflow = 'hidden';
  switchStudioTab(tab);
}
function closeStudio(){
  const bd = document.getElementById('studioBackdrop');
  bd.classList.remove('open');
  bd.setAttribute('aria-hidden', 'true');
  document.body.style.overflow = '';
}
function switchStudioTab(tab){
  ['jq','checkin','radar'].forEach(k => {
    document.getElementById('stab-' + k).hidden = (k !== tab);
    document.querySelectorAll('[data-stab]').forEach(b => b.classList.toggle('active', b.dataset.stab === tab));
  });
  if (tab === 'radar') renderMitmRadar();
}
function copyStudioOut(elId, label){
  const txt = document.getElementById(elId).textContent || '';
  if (!txt || txt.startsWith('填写')) { toast('请先生成代码'); return; }
  copyText(txt, label);
}
function escRx(s){ return s.replace(/[.^$*+?()[\]{}\\|/]/g, '\\$&'); }
function delPathInObj(obj, p){
  const segs = p.split('.').filter(Boolean);
  let cur = obj;
  for (let i = 0; i < segs.length - 1; i++) {
    if (!cur || typeof cur !== 'object') return;
    cur = cur[segs[i]];
  }
  if (cur && typeof cur === 'object') delete cur[segs[segs.length - 1]];
}
function runJqForge(){
  const name = (document.getElementById('jqName').value || '自定义净化').trim();
  const rawUrl = (document.getElementById('jqUrl').value || '').trim();
  const keys = (document.getElementById('jqKeys').value || '').split(/[,，\n]+/).map(s => s.trim()).filter(Boolean);
  let u;
  try { u = new URL(rawUrl); } catch { toast('请输入合法的 http(s):// URL'); return; }
  if (!keys.length) { toast('请至少填写一个要删除的 JSON 字段路径'); return; }
  const rx = '^https?:\\/\\/' + escRx(u.hostname) + escRx(u.pathname);
  const jqDel = keys.map(k => '.' + k.replace(/^\.+/, '')).join(', ');
  const jqExpr = `if type == "object" then del(${jqDel}) else . end`;
  const today = new Date().toISOString().slice(0, 10);
  const icon = 'https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/assets/brand-icon-512.png';
  const loonDelArg = keys.length === 1 ? JSON.stringify(keys[0]) : JSON.stringify(keys);
  const loonCode = [
    `#!name = ${name}`,
    `#!desc = 零 JS 纯重写（Rewrite v2）：移除 ${keys.join(', ')} 广告/推广字段。`,
    `#!author = LinVireo`,
    `#!homepage = https://github.com/LinVireo/ios-pc`,
    `#!icon = ${icon}`,
    `#!system = iOS,iPadOS,macOS`,
    `#!loon_version = 3.5.1(983)`,
    `#!tag = 去广告`,
    `#!date = ${today}`,
    ``,
    `[Rewrite]`,
    `response if \${url} ~= /${rx}/i && \${response.status} == 200 then response.json.delete(${loonDelArg})`,
    ``,
    `[Mitm]`,
    `hostname = ${u.hostname}`,
  ].join('\n');
  const qxCode = [
    `#!name = ${name}`,
    `#!desc = 零 JS 纯重写（QX 原生 jsonjq）：移除 ${keys.join(', ')}`,
    `#!author = LinVireo`,
    ``,
    `${rx} url jsonjq-response-body '${jqExpr}'`,
    ``,
    `hostname = ${u.hostname}`,
  ].join('\n');
  document.getElementById('jqOutLoon').textContent = loonCode;
  document.getElementById('jqOutQx').textContent = qxCode;

  const sample = (document.getElementById('jqSample').value || '').trim();
  const prevBox = document.getElementById('jqPreviewBox');
  if (sample) {
    try {
      const parsed = JSON.parse(sample);
      keys.forEach(k => delPathInObj(parsed, k));
      document.getElementById('jqPreview').textContent = JSON.stringify(parsed, null, 2);
      prevBox.hidden = false;
    } catch (e) {
      document.getElementById('jqPreview').textContent = '样例 JSON 解析失败: ' + e.message;
      prevBox.hidden = false;
    }
  } else {
    prevBox.hidden = true;
  }
  toast('已生成零 JS 双端插件代码');
}
function runCheckinAnalyze(){
  const raw = (document.getElementById('ckRaw').value || '').trim();
  const urlM = raw.match(/https?:\/\/[^\s'"\\]+/i);
  if (!urlM) { toast('未识别到 http(s):// 接口地址'); return; }
  const cleanUrl = urlM[0];
  let u;
  try { u = new URL(cleanUrl); } catch { toast('URL 格式异常'); return; }
  const lower = raw.toLowerCase();
  const method = (/\b-x\s+get\b|^get\s+/i.test(raw) && !/\s-d\s|--data/i.test(raw)) ? 'GET' : document.getElementById('ckMethod').value;
  document.getElementById('ckMethod').value = method;
  const signs = ['x-sign','x-t','x-mini-wua','anti-content','x-gorgon','x-argus','x-signature','signature','x-nonce']
    .filter(k => lower.includes(k));
  const grade = signs.length === 0
    ? '<span class="tag ok">HIGH · 可直接抓包重放</span> 未检测到常见动态验签头，稳定性通常较好'
    : (signs.some(s => ['x-gorgon','x-argus','anti-content','x-mini-wua'].includes(s))
        ? `<span class="tag warn">LOW · 含强端侧签名 (${esc(signs.join(', '))})</span> 短期可重放，过期需重开抓包刷新`
        : `<span class="tag ac">MEDIUM · 含轻量签名 (${esc(signs.join(', '))})</span> 建议实测 24h 后观察是否过期`);
  document.getElementById('ckGrade').innerHTML = grade;
  document.getElementById('ckGradeBox').hidden = false;

  const autoSlug = (document.getElementById('ckSlug').value.trim() || u.hostname.split('.').slice(-2, -1)[0] || 'custom').toLowerCase().replace(/[^a-z0-9-]/g, '-');
  document.getElementById('ckSlug').value = autoSlug;
  const title = document.getElementById('ckTitle').value.trim() || autoSlug;
  const cron = document.getElementById('ckCron').value.trim() || '30 8 * * *';
  document.getElementById('ckOut').textContent = [
    `slug   : ${autoSlug}`,
    `title  : ${title}`,
    `url    : ${u.origin}${u.pathname}`,
    `method : ${method}`,
    `cron   : ${cron}`,
    `mitm   : ${u.hostname}`,
    `# 注：所有 Cookie / Authorization 已自动忽略，请点上方按钮打开 GitHub Actions 填入上述 5 项即可自动建 PR 并上线`,
  ].join('\n');
  toast('解析完成（未上传任何凭据）');
}
function renderMitmRadar(){
  const hostMap = new Map();
  for (const p of CATALOG.plugins) {
    for (const h of (p.mitmHosts || [])) {
      if (h.startsWith('-')) continue;
      const k = h.toLowerCase();
      if (!hostMap.has(k)) hostMap.set(k, []);
      hostMap.get(k).push(p.name);
    }
  }
  const overlaps = [...hostMap.entries()].filter(([, arr]) => arr.length > 1).sort((a, b) => b[1].length - a[1].length);
  const totalHosts = hostMap.size;
  const box = document.getElementById('radarList');
  let html = `<div class="radar-card"><div><div class="radar-host">全仓覆盖唯一 MitM 域名</div><div class="radar-used">单插件独立域名安全隔离，重叠域名如下</div></div><span class="tag ac mono">${totalHosts} 域</span></div>`;
  if (!overlaps.length) {
    html += `<div class="radar-card"><div class="radar-host">无多插件 MitM 域名重叠</div><span class="tag ok">CLEAN</span></div>`;
  } else {
    html += overlaps.map(([h, arr]) =>
      `<div class="radar-card"><div><div class="radar-host mono">${esc(h)}</div><div class="radar-used">${esc(arr.join(' · '))}</div></div><span class="tag warn">${arr.length} 插件共用</span></div>`
    ).join('');
  }
  box.innerHTML = html;
}

function cardActionHtml(p){
  if (STATE.client === 'qx') {
    if (p.qxImportUrl) {
      return `<a class="cta primary" href="${esc(p.qxImportUrl)}">${SVG.dl} 导入 QX</a>
              <button class="cta" onclick='copyText(${JSON.stringify(p.qxUrl)}, "QX 片段")'>${SVG.cp} 复制</button>`;
    }
    if (p.qxTaskOnly && CATALOG.qxGalleryImportUrl) {
      return `<a class="cta primary" href="${esc(CATALOG.qxGalleryImportUrl)}">${SVG.dl} QX 任务库</a>
              <button class="cta" onclick='copyText(${JSON.stringify(p.qxUrl)}, "QX 任务")'>${SVG.cp} 复制</button>`;
    }
    return `<a class="cta" href="${esc(p.loonWebImportUrl)}">${SVG.dl} 仅 Loon</a>`;
  }
  return `<a class="cta primary" href="${esc(p.loonWebImportUrl)}">${SVG.dl} 导入 Loon</a>
          ${p.qxImportUrl ? `<a class="cta" href="${esc(p.qxImportUrl)}">${SVG.dl} QX</a>` : `<button class="cta" onclick='copyText(${JSON.stringify(p.loonUrl)}, "Loon Raw")'>${SVG.cp} 复制</button>`}`;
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

  document.getElementById('countLabel').textContent = `${list.length} / ${CATALOG.counts.total} 项 · 当前模式 ${STATE.client.toUpperCase()}`;
  const grid = document.getElementById('grid');
  if (!list.length) {
    grid.innerHTML = '<div class="empty">没有匹配的插件</div>';
    return;
  }

  grid.innerHTML = list.map(p => `
    <article class="card ${p.supersededNote ? 'dim' : ''}">
      <div class="card-top" onclick='openDetail(${JSON.stringify(p.id)})'>
        ${iconHtml(p)}
        <div class="meta-col">
          <div class="card-title">${esc(p.name)}</div>
          <div class="card-sub mono">${esc(p.categoryLabel)} · ${esc(p.id)}</div>
        </div>
      </div>
      <div class="card-desc" onclick='openDetail(${JSON.stringify(p.id)})'>${esc(p.desc)}</div>
      <div class="tags">${tagsHtml(p)}</div>
      <div class="card-foot">
        ${cardActionHtml(p)}
        <button class="cta sq" aria-label="源码" title="详情与源码" onclick='openDetail(${JSON.stringify(p.id)})'>${SVG.code}</button>
      </div>
    </article>
  `).join('');
}

// Init
applyTheme(localStorage.getItem('iospc_theme') || 'dark');
document.getElementById('themeBtn').onclick = () => {
  applyTheme(document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark');
};
document.querySelectorAll('.cs-btn').forEach(b => b.onclick = () => applyClient(b.dataset.client));

document.getElementById('stats').innerHTML = [
  ['全部插件', CATALOG.counts.total, ''],
  ['零 JS', CATALOG.counts.zeroJs, 'ok'],
  ['免 MITM', CATALOG.counts.noMitm, 'ac'],
  ['签到', CATALOG.counts.checkin, ''],
].map(([l, n, c]) => `<div class="stat"><div class="stat-n mono ${c}">${n}</div><div class="stat-l">${l}</div></div>`).join('');

const qEl = document.getElementById('q');
const qClr = document.getElementById('qClear');
const kbd = document.getElementById('kbd');
qEl.addEventListener('input', e => {
  STATE.q = e.target.value;
  qClr.classList.toggle('show', Boolean(STATE.q));
  kbd.style.display = STATE.q ? 'none' : '';
  render();
});
qClr.onclick = () => { STATE.q = ''; qEl.value = ''; qClr.classList.remove('show'); kbd.style.display = ''; qEl.focus(); render(); };

document.getElementById('sheetClose').onclick = closeDetail;
document.getElementById('backdrop').addEventListener('click', e => { if (e.target.id === 'backdrop') closeDetail(); });
document.getElementById('studioClose').onclick = closeStudio;
document.getElementById('studioBackdrop').addEventListener('click', e => { if (e.target.id === 'studioBackdrop') closeStudio(); });
document.addEventListener('keydown', e => {
  if (e.key === 'Escape') { closeDetail(); closeStudio(); }
  if (e.key === '/' && document.activeElement !== qEl && !document.getElementById('studioBackdrop').classList.contains('open')) { e.preventDefault(); qEl.focus(); }
});

applyClient(STATE.client);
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

    # 复制站点图标与 PWA manifest（彻底告别浏览器空白地球图标）
    assets = root / "loon" / "assets"
    icon_copies = [
        ("brand-icon.svg", "favicon.svg"),
        ("favicon-64.png", "favicon.png"),
        ("apple-touch-icon.png", "apple-touch-icon.png"),
        ("brand-icon-512.png", "icon-512.png"),
    ]
    for src_name, dst_name in icon_copies:
        src = assets / src_name
        if src.is_file():
            shutil.copyfile(src, out_dir / dst_name)

    manifest = {
        "name": "iOS-PC 随身装机商店",
        "short_name": "iOS-PC",
        "start_url": "./",
        "display": "standalone",
        "background_color": "#090B10",
        "theme_color": "#090B10",
        "icons": [
            {"src": "./apple-touch-icon.png", "sizes": "180x180", "type": "image/png"},
            {"src": "./icon-512.png", "sizes": "512x512", "type": "image/png", "purpose": "any maskable"},
        ],
    }
    (out_dir / "manifest.webmanifest").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
        newline="\n",
    )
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
