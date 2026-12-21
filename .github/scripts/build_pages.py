#!/usr/bin/env python3
"""构建 24/7 免电脑 GitHub Pages 手机装机商店静态站（零第三方依赖，仅读公开目录）。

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
    "adblock": "去广告",
    "tools": "诊断与工具",
    "checkin": "定时签到",
}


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
    has_qx = (root / qx_rel).is_file()
    loon_raw = f"{RAW_PREFIX}{rel}"
    qx_raw = f"{RAW_PREFIX}{qx_rel}" if has_qx else None
    pos_hosts = [h for h in hosts if not h.startswith("-")]

    return {
        "id": rel_sub,
        "category": cat,
        "categoryLabel": CATEGORY_LABELS.get(cat, cat),
        "name": meta.get("name") or path.stem,
        "desc": meta.get("desc") or "",
        "author": meta.get("author") or "",
        "icon": meta.get("icon") or "",
        "tag": meta.get("tag") or "",
        "date": meta.get("date") or "",
        "loonUrl": loon_raw,
        "loonWebImportUrl": f"https://www.nsloon.com/openloon/import?plugin={urllib.parse.quote(loon_raw, safe='')}",
        "loonSchemeUrl": f"loon://import?plugin={urllib.parse.quote(loon_raw, safe='')}",
        "qxUrl": qx_raw,
        "zeroJs": not has_script,
        "noMitm": len(pos_hosts) == 0,
        "hasCaptureSwitch": "capture" in args,
        "mitmHosts": hosts,
    }


def build_public_catalog(root: Path = ROOT) -> dict[str, object]:
    items: list[dict[str, object]] = []
    plugins_dir = root / "loon" / "plugins"
    if plugins_dir.is_dir():
        for p in sorted(plugins_dir.rglob("*.lpx")):
            items.append(parse_lpx(p, root))
    items.sort(key=lambda x: (str(x["category"]), str(x["name"]).lower()))

    boxjs_rel = "boxjs/ios-pc.boxjs.json"
    boxjs_url = f"{RAW_PREFIX}{boxjs_rel}" if (root / boxjs_rel).is_file() else None
    loon_conf_url = f"{RAW_PREFIX}loon/loon.conf"
    qx_conf_url = f"{RAW_PREFIX}qx/baseline.conf"

    return {
        "repo": f"https://github.com/{REPO_SLUG}",
        "loonConfUrl": loon_conf_url,
        "loonConfImportUrl": f"https://www.nsloon.com/openloon/import?sub={urllib.parse.quote(loon_conf_url, safe='')}",
        "qxConfUrl": qx_conf_url,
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
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="iOS-PC 装机站">
<title>iOS-PC 随身装机商店</title>
<style>
:root{--bg:#f5f6f8;--card:#ffffff;--ink:#14171a;--muted:#5c6670;--line:#e3e7ec;--accent:#007aff;--accent-bg:#e8f2ff;--ok:#15803d;--ok-bg:#dcfce7;--warn:#b45309;--warn-bg:#fef3c7;--code:#f0f2f5}
@media (prefers-color-scheme:dark){:root{--bg:#0d1117;--card:#161b22;--ink:#e6edf3;--muted:#8b949e;--line:#2b313a;--accent:#4da3ff;--accent-bg:#132944;--ok:#4ade80;--ok-bg:#122c1d;--warn:#fbbf24;--warn-bg:#2d2208;--code:#0b0f14}}
*{box-sizing:border-box}
body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text","PingFang SC",sans-serif;background:var(--bg);color:var(--ink);line-height:1.45;-webkit-font-smoothing:antialiased}
.wrap{max-width:980px;margin:0 auto;padding:16px 14px 56px}
header{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:flex-end;gap:10px;margin-bottom:12px}
h1{margin:0;font-size:22px;letter-spacing:-.2px}
.sub{font-size:12px;color:var(--muted);margin-top:4px}
.quick{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:12px}
.stats{display:flex;flex-wrap:wrap;gap:6px;margin-bottom:12px}
.pill{font-size:12px;padding:4px 9px;border-radius:999px;background:var(--card);border:1px solid var(--line);color:var(--muted)}
.pill strong{color:var(--ink)}
.controls{display:flex;flex-wrap:wrap;gap:8px;margin-bottom:14px;position:sticky;top:0;background:var(--bg);padding:8px 0;z-index:5}
.search{flex:1 1 220px;padding:9px 12px;border-radius:10px;border:1px solid var(--line);background:var(--card);color:var(--ink);font-size:14px;outline:none}
.search:focus{border-color:var(--accent)}
.tabs{display:flex;flex-wrap:wrap;gap:6px}
.tab{border:1px solid var(--line);background:var(--card);color:var(--ink);padding:7px 11px;border-radius:10px;font-size:13px;cursor:pointer}
.tab.active{background:var(--accent);border-color:var(--accent);color:#fff;font-weight:600}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(290px,1fr));gap:12px}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:13px;display:flex;flex-direction:column;gap:9px}
.head{display:flex;gap:10px;align-items:center}
.ico{width:40px;height:40px;border-radius:10px;object-fit:cover;background:var(--code);flex:0 0 40px}
.ico.ph{display:flex;align-items:center;justify-content:center;font-weight:700;color:var(--accent)}
.title{font-weight:650;font-size:15px}
.meta{font-size:11px;color:var(--muted)}
.desc{font-size:12.5px;color:var(--muted);display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden}
.badges{display:flex;flex-wrap:wrap;gap:5px}
.b{font-size:11px;padding:2px 7px;border-radius:6px;font-weight:500}
.b.ok{background:var(--ok-bg);color:var(--ok)}
.b.info{background:var(--accent-bg);color:var(--accent)}
.b.warn{background:var(--warn-bg);color:var(--warn)}
.actions{display:flex;flex-wrap:wrap;gap:6px;margin-top:auto}
.btn{display:inline-flex;align-items:center;justify-content:center;padding:7px 10px;border-radius:9px;font-size:12.5px;text-decoration:none;border:1px solid var(--line);background:var(--bg);color:var(--ink);cursor:pointer;font-weight:500}
.btn.primary{background:var(--accent);border-color:var(--accent);color:#fff}
.hosts{font-size:11px;color:var(--muted);background:var(--code);padding:6px 8px;border-radius:8px;word-break:break-all}
pre.src{margin:0;max-height:260px;overflow:auto;background:var(--code);padding:8px;border-radius:8px;font-size:11px;white-space:pre-wrap;word-break:break-all}
.toast{position:fixed;left:50%;bottom:20px;transform:translateX(-50%);background:var(--ink);color:var(--bg);padding:8px 14px;border-radius:999px;font-size:13px;opacity:0;pointer-events:none;transition:opacity .2s}
.toast.show{opacity:.95}
.empty{grid-column:1/-1;text-align:center;color:var(--muted);padding:36px 12px}
</style>
</head>
<body>
<div class="wrap">
  <header>
    <div>
      <h1>iOS-PC 随身装机商店</h1>
      <div class="sub">24 小时免电脑直装（Loon 3.5.1+ / Quantumult X）· Safari 可「添加到主屏幕」</div>
    </div>
  </header>
  <div class="quick" id="quick"></div>
  <div class="stats" id="stats"></div>
  <div class="controls">
    <input class="search" id="q" type="search" placeholder="搜索插件名、说明、文件名或 MitM 域名...">
    <div class="tabs" id="tabs"></div>
  </div>
  <div class="grid" id="grid"></div>
</div>
<div class="toast" id="toast"></div>
<script>
const CATALOG = __CATALOG_JSON__;
const STATE = { tab: 'all', q: '' };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function toast(msg){const t=document.getElementById('toast');t.textContent=msg;t.classList.add('show');clearTimeout(t._id);t._id=setTimeout(()=>t.classList.remove('show'),1800);}
async function copyText(txt, label){
  try { await navigator.clipboard.writeText(txt); toast('已复制 ' + label); }
  catch { prompt('请手动复制 ' + label, txt); }
}
async function toggleSource(btn, url, preId){
  const el = document.getElementById(preId);
  if (!el.hidden) { el.hidden = true; btn.textContent = '源码'; return; }
  el.hidden = false;
  if (!el.dataset.loaded) {
    el.textContent = '拉取中...';
    try {
      const r = await fetch(url);
      el.textContent = await r.text();
      el.dataset.loaded = '1';
    } catch (e) { el.textContent = '拉取失败: ' + e; }
  }
  btn.textContent = '收起';
}
function renderTabs(c){
  const defs = [
    ['all', `全部 (${c.total})`],
    ['checkin', `定时签到 (${c.checkin})`],
    ['adblock', `去广告 (${c.adblock})`],
    ['tools', `诊断与工具 (${c.tools})`],
    ['zerojs', `零 JS (${c.zeroJs})`],
    ['nomitm', `免 MITM (${c.noMitm})`],
  ];
  document.getElementById('tabs').innerHTML = defs.map(([k, lbl]) =>
    `<button class="tab ${STATE.tab===k?'active':''}" data-tab="${k}">${esc(lbl)}</button>`
  ).join('');
  document.querySelectorAll('.tab').forEach(b => b.onclick = () => { STATE.tab = b.dataset.tab; render(); });
}
function render(){
  renderTabs(CATALOG.counts);
  const q = STATE.q.trim().toLowerCase();
  const list = CATALOG.plugins.filter(p => {
    if (STATE.tab === 'zerojs' && !p.zeroJs) return false;
    if (STATE.tab === 'nomitm' && !p.noMitm) return false;
    if (['checkin','adblock','tools'].includes(STATE.tab) && p.category !== STATE.tab) return false;
    if (!q) return true;
    return [p.name, p.desc, p.id, p.tag, ...(p.mitmHosts||[])].join(' ').toLowerCase().includes(q);
  });
  const grid = document.getElementById('grid');
  if (!list.length) { grid.innerHTML = '<div class="empty">没有匹配的插件</div>'; return; }
  grid.innerHTML = list.map((p, i) => {
    const preId = 'src_' + i;
    const ico = p.icon ? `<img class="ico" src="${esc(p.icon)}" loading="lazy" onerror="this.style.display='none'">` : `<div class="ico ph">${esc(p.name.slice(0,1))}</div>`;
    const badges = [
      p.zeroJs ? '<span class="b ok">零 JS</span>' : '<span class="b info">JS 脚本</span>',
      p.noMitm ? '<span class="b ok">免 MITM</span>' : `<span class="b warn">MITM ${p.mitmHosts.length} 域</span>`,
      p.hasCaptureSwitch ? '<span class="b info">抓包开关</span>' : '',
      p.qxUrl ? '<span class="b info">QX 同源</span>' : '',
    ].filter(Boolean).join('');
    const hostsHtml = p.mitmHosts.length ? `<div class="hosts">MitM: ${esc(p.mitmHosts.join(', '))}</div>` : '';
    return `<article class="card">
      <div class="head">${ico}<div><div class="title">${esc(p.name)}</div><div class="meta">${esc(p.categoryLabel)} · ${esc(p.id)}.lpx${p.date?' · '+esc(p.date):''}</div></div></div>
      <div class="badges">${badges}</div>
      <div class="desc" title="${esc(p.desc)}">${esc(p.desc)}</div>
      ${hostsHtml}
      <div class="actions">
        <a class="btn primary" href="${esc(p.loonWebImportUrl)}">导入 Loon</a>
        <button class="btn" onclick="copyText(${JSON.stringify(p.loonUrl)}, 'Loon 地址')">复制 Loon</button>
        ${p.qxUrl ? `<button class="btn" onclick="copyText(${JSON.stringify(p.qxUrl)}, 'QX 片段')">复制 QX</button>` : ''}
        <button class="btn" onclick="toggleSource(this, ${JSON.stringify(p.loonUrl)}, '${preId}')">源码</button>
      </div>
      <pre class="src" id="${preId}" hidden></pre>
    </article>`;
  }).join('');
}
document.getElementById('quick').innerHTML = [
  `<a class="btn primary" href="${esc(CATALOG.loonConfImportUrl)}">导入 Loon 主配置</a>`,
  `<button class="btn" onclick="copyText(${JSON.stringify(CATALOG.qxConfUrl)}, 'QX 基线地址')">复制 QX 基线</button>`,
  CATALOG.boxjsUrl ? `<button class="btn" onclick="copyText(${JSON.stringify(CATALOG.boxjsUrl)}, 'BoxJs 订阅')">复制 BoxJs 凭据订阅</button>` : '',
  `<a class="btn" href="${esc(CATALOG.repo)}/actions" target="_blank" rel="noopener">手机云端生成签到 (Actions)</a>`,
].filter(Boolean).join('');
document.getElementById('stats').innerHTML = [
  `共 <strong>${CATALOG.counts.total}</strong> 个插件`,
  `零 JS <strong>${CATALOG.counts.zeroJs}</strong>`,
  `免 MITM <strong>${CATALOG.counts.noMitm}</strong>`,
  `签到 <strong>${CATALOG.counts.checkin}</strong>`,
].map(x => `<span class="pill">${x}</span>`).join('');
document.getElementById('q').addEventListener('input', (e) => { STATE.q = e.target.value; render(); });
render();
</script>
</body>
</html>
"""


def render_site(out_dir: Path, root: Path = ROOT) -> dict[str, object]:
    catalog = build_public_catalog(root)
    out_dir.mkdir(parents=True, exist_ok=True)
    # 防止 </script> 闭合注入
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
