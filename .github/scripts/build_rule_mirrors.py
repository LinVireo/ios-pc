#!/usr/bin/env python3
"""Daily self-hosted rule mirror builder with sanitization, drop circuit-breaker, and raw static export.

Pure Python 3 stdlib (zero external dependencies).
Designed to run inside GitHub Actions (`pages.yml`) and locally for verification.

Outputs under `--out` (typically `dist/site`):
  - `rules/mirror/<slug>.list` : 29 sanitized Loon rulesets matching `[Remote Rule]` in `loon/loon.conf`
  - `rules/mirror/manifest.json`: Build metadata, per-ruleset counts/statuses, and upstream watch (`blackmatrix7`)
  - `raw/{loon,qx,rules,scripts,boxjs}/...`: Static mirror of public assets for CDN / EdgeOne direct acceleration
"""

from __future__ import annotations

import argparse
import concurrent.futures
import hashlib
import json
import os
import re
import shutil
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
LOON_CONF = ROOT / "loon" / "loon.conf"
REPO_RAW_PREFIX = "https://raw.githubusercontent.com/LinVireo/ios-pc/main/"
PAGES_RAW_PREFIX = "https://linvireo.github.io/ios-pc/raw/"
DEFAULT_CACHE_BASE = "https://linvireo.github.io/ios-pc/rules/mirror"
UA = "Loon/1026 CFNetwork/3896.100.1.1.1 Darwin/27.0.0"

# Official upstream mirror fallbacks (e.g. when Cloudflare blocks GitHub Actions datacenter IPs)
FALLBACK_SOURCE_URLS: dict[str, list[str]] = {
    "ai-kelee": [
        "https://raw.githubusercontent.com/luestr/ProxyResource/main/Tool/Loon/Lsr/AI.lsr",
    ],
}

VALID_RULE_TYPES = {
    "DOMAIN",
    "DOMAIN-SUFFIX",
    "DOMAIN-KEYWORD",
    "DOMAIN-WILDCARD",
    "IP-CIDR",
    "IP-CIDR6",
    "IP-ASN",
    "GEOIP",
    "USER-AGENT",
    "URL-REGEX",
    "DEST-PORT",
    "PROTOCOL",
    "AND",
    "OR",
    "NOT",
}

# Stable canonical slug mapping for all active [Remote Rule] sources in loon/loon.conf
CANONICAL_SLUGS: dict[str, str] = {
    "https://ruleset.skk.moe/List/non_ip/lan.conf": "lan-sukka",
    "https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/rules/reject.list": "reject-personal",
    "https://raw.githubusercontent.com/TG-Twilight/AWAvenue-Ads-Rule/main/Filters/AWAvenue-Ads-Rule-Surge-RULE-SET.list": "reject-awavenue",
    "https://ruleset.skk.moe/List/non_ip/reject.conf": "reject-sukka",
    "https://kelee.one/Tool/Loon/Lsr/AI.lsr": "ai-kelee",
    "https://ruleset.skk.moe/List/non_ip/ai.conf": "ai-sukka",
    "https://raw.githubusercontent.com/Repcz/Tool/X/Loon/Rules/Crypto.list": "crypto",
    "https://raw.githubusercontent.com/Repcz/Tool/X/Loon/Rules/PayPal.list": "paypal",
    "https://raw.githubusercontent.com/Repcz/Tool/X/Loon/Rules/TikTok.list": "tiktok",
    "https://raw.githubusercontent.com/Repcz/Tool/X/Loon/Rules/Telegram_NoIP.list": "telegram-domain",
    "https://raw.githubusercontent.com/Repcz/Tool/X/Loon/Rules/YouTube.list": "youtube",
    "https://raw.githubusercontent.com/Repcz/Tool/X/Loon/Rules/Netflix.list": "netflix",
    "https://raw.githubusercontent.com/Repcz/Tool/X/Loon/Rules/Disney.list": "disney",
    "https://raw.githubusercontent.com/Repcz/Tool/X/Loon/Rules/HBO.list": "hbo",
    "https://raw.githubusercontent.com/Repcz/Tool/X/Loon/Rules/PrimeVideo.list": "primevideo",
    "https://raw.githubusercontent.com/Repcz/Tool/X/Loon/Rules/Spotify.list": "spotify",
    "https://raw.githubusercontent.com/Repcz/Tool/X/Loon/Rules/Google.list": "google",
    "https://raw.githubusercontent.com/Repcz/Tool/X/Loon/Rules/Twitter.list": "twitter",
    "https://raw.githubusercontent.com/Repcz/Tool/X/Loon/Rules/Instagram.list": "instagram",
    "https://raw.githubusercontent.com/Repcz/Tool/X/Loon/Rules/Reddit.list": "reddit",
    "https://raw.githubusercontent.com/Repcz/Tool/X/Loon/Rules/Github.list": "github",
    "https://raw.githubusercontent.com/Repcz/Tool/X/Loon/Rules/AppleProxy.list": "apple-proxy",
    "https://raw.githubusercontent.com/Repcz/Tool/X/Loon/Rules/Apple.list": "apple",
    "https://raw.githubusercontent.com/Repcz/Tool/X/Loon/Rules/Microsoft.list": "microsoft",
    "https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/rules/forum-direct.list": "forum-direct",
    "https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/rules/forum-proxy.list": "forum-proxy",
    "https://raw.githubusercontent.com/Repcz/Tool/X/Loon/Rules/ChinaDomain.list": "china-domain",
    "https://ruleset.skk.moe/List/ip/telegram.conf": "telegram-ip",
    "https://raw.githubusercontent.com/LinVireo/ios-pc/main/loon/rules/geoip-cn.list": "geoip-cn",
    "https://linvireo.github.io/ios-pc/raw/loon/rules/geoip-cn.list": "geoip-cn",
}

# Verified false-positive / cross-contamination domains stripped during daily mirror build
SANITIZE_DROP_BY_SLUG: dict[str, set[str]] = {
    "tiktok": {
        "bytedance.com",
        "bytedance.net",
        "pstatp.com",
        "cocacola.co.jp",
    },
    "reject-sukka": {
        "juejin.cn",
        "juejin.im",
    },
    "reject-awavenue": {
        "juejin.cn",
        "juejin.im",
    },
}

# Domains that must never be blocked by any adblock mirror (CN banking/gov/core media guard)
REJECT_GLOBAL_PROTECT: set[str] = {
    "alipay.com",
    "tenpay.com",
    "unionpay.com",
    "95516.com",
    "icbc.com.cn",
    "cmbchina.com",
    "ccb.com",
    "abchina.com",
    "boc.cn",
    "12306.cn",
    "gov.cn",
    "douyin.com",
    "douyinpic.com",
    "byteimg.com",
    "weixin.qq.com",
}

RAW_EXPORT_DIRS = ("loon", "qx", "rules", "scripts", "boxjs")


def parse_remote_rules(conf_path: Path) -> list[dict[str, str]]:
    """Parse active [Remote Rule] entries from loon/loon.conf in exact order."""
    entries: list[dict[str, str]] = []
    in_sec = False
    for raw in conf_path.read_text(encoding="utf-8-sig").splitlines():
        s = raw.strip()
        if s.startswith("[") and s.endswith("]"):
            in_sec = s == "[Remote Rule]"
            continue
        if not in_sec or not s or s.startswith("#") or s.startswith(";"):
            continue
        parts = [p.strip() for p in s.split(",")]
        url = parts[0]
        kv: dict[str, str] = {}
        for p in parts[1:]:
            if "=" in p:
                k, v = p.split("=", 1)
                kv[k.strip().lower()] = v.strip()
        if kv.get("enabled", "true").lower() == "false":
            continue
        slug = CANONICAL_SLUGS.get(url)
        if not slug:
            stem = re.sub(r"[^a-zA-Z0-9_-]+", "-", Path(url.split("?")[0]).stem).strip("-").lower()
            h = hashlib.sha256(url.encode("utf-8")).hexdigest()[:6]
            slug = f"{stem or 'rule'}-{h}"
        entries.append(
            {
                "url": url,
                "slug": slug,
                "tag": kv.get("tag", slug),
                "policy": kv.get("policy", ""),
            }
        )
    return entries


def http_get_text(url: str, timeout: int = 20, retries: int = 2) -> str:
    last_err: Exception | None = None
    headers = {"User-Agent": UA, "Accept": "text/plain, */*"}
    gh_token = os.environ.get("GITHUB_TOKEN", "").strip()
    if gh_token and url.startswith("https://api.github.com/"):
        headers["Authorization"] = f"Bearer {gh_token}"
    for attempt in range(retries + 1):
        try:
            req = urllib.request.Request(url, headers=headers)
            with urllib.request.urlopen(req, timeout=timeout) as r:
                if r.status != 200:
                    raise RuntimeError(f"HTTP {r.status}")
                body = r.read().decode("utf-8-sig", errors="replace")
                if len(body) > 0 and body.lstrip()[:15].lower().startswith(("<!doctype html", "<html")):
                    raise RuntimeError("Upstream returned HTML page instead of ruleset")
                return body
        except Exception as exc:
            last_err = exc
            if attempt < retries:
                time.sleep(1.2 * (attempt + 1))
    raise RuntimeError(f"Fetch failed for {url}: {last_err}")


def normalize_rule_line(line: str, slug: str) -> tuple[str | None, str | None]:
    """Normalize one Loon ruleset line.

    Returns (normalized_line_or_None, dropped_reason_or_None).
    Strips upstream third-column policy overrides while preserving `no-resolve` / `extended-matching`.
    """
    s = line.strip()
    if not s or s.startswith("#") or s.startswith(";") or s.startswith("//"):
        return None, None
    # Strip inline comments (` # ...` or ` // ...`)
    s = re.split(r"\s+(?:#|//)", s, maxsplit=1)[0].strip()
    if not s:
        return None, None

    # Logical compound rules (AND/OR/NOT) pass through intact when balanced
    upper_prefix = s.split(",", 1)[0].strip().upper()
    if upper_prefix in ("AND", "OR", "NOT"):
        return s, None

    # Normalize IP6-CIDR -> IP-CIDR6
    if upper_prefix == "IP6-CIDR":
        s = "IP-CIDR6," + s.split(",", 1)[1]
        upper_prefix = "IP-CIDR6"

    if upper_prefix not in VALID_RULE_TYPES:
        return None, f"unsupported_type:{upper_prefix}"

    parts = [p.strip() for p in s.split(",")]
    if len(parts) < 2 or not parts[1]:
        return None, "missing_value"

    rtype = upper_prefix
    val = parts[1]
    val_low = val.lower().lstrip(".")

    # Sanitization drops (known upstream contamination)
    drop_set = SANITIZE_DROP_BY_SLUG.get(slug, set())
    if rtype in ("DOMAIN", "DOMAIN-SUFFIX", "DOMAIN-KEYWORD") and val_low in drop_set:
        return None, f"sanitized:{val_low}"

    # Global safety floor for adblock lists
    if slug.startswith("reject-") and rtype in ("DOMAIN", "DOMAIN-SUFFIX"):
        if val_low in REJECT_GLOBAL_PROTECT:
            return None, f"protected_core:{val_low}"

    # Keep only valid Loon ruleset flags (e.g. no-resolve), drop upstream policy column
    flags: list[str] = []
    for extra in parts[2:]:
        el = extra.lower()
        if el in ("no-resolve", "extended-matching", "pre-matching"):
            if el not in flags:
                flags.append(el)

    out_parts = [rtype, val] + flags
    return ",".join(out_parts), None


def sanitize_ruleset(raw_text: str, slug: str, source_url: str, built_at: str) -> tuple[str, int, list[str]]:
    seen: set[str] = set()
    kept: list[str] = []
    dropped: list[str] = []
    for raw in raw_text.splitlines():
        norm, reason = normalize_rule_line(raw, slug)
        if reason:
            if reason.startswith(("sanitized:", "protected_core:")):
                dropped.append(reason)
            continue
        if norm and norm not in seen:
            seen.add(norm)
            kept.append(norm)

    header = [
        f"# ios-pc daily sanitized rule mirror: {slug}",
        f"# source: {source_url}",
        f"# built_utc: {built_at}",
        f"# rules: {len(kept)} | sanitized_dropped: {len(dropped)}",
    ]
    if dropped:
        header.append(f"# dropped_items: {', '.join(dropped[:20])}")
    content = "\n".join(header) + "\n" + "\n".join(kept) + "\n"
    return content, len(kept), dropped


def count_active_rules(text: str) -> int:
    return sum(
        1
        for l in text.splitlines()
        if l.strip() and not l.strip().startswith(("#", ";", "//"))
    )


def load_previous_manifest(cache_base: str) -> dict:
    if not cache_base:
        return {}
    url = cache_base.rstrip("/") + "/manifest.json"
    try:
        return json.loads(http_get_text(url, timeout=12, retries=1))
    except Exception:
        return {}


def probe_blackmatrix7() -> dict:
    """Check whether archived blackmatrix7/ios_rule_script ever unarchives or pushes again."""
    url = "https://api.github.com/repos/blackmatrix7/ios_rule_script"
    try:
        data = json.loads(http_get_text(url, timeout=10, retries=0))
        archived = bool(data.get("archived", True))
        return {
            "repo": "blackmatrix7/ios_rule_script",
            "status": "ok",
            "archived": archived,
            "pushed_at": data.get("pushed_at"),
            "updated_at": data.get("updated_at"),
            "alert": None if archived else "UNARCHIVED",
        }
    except Exception as exc:
        return {
            "repo": "blackmatrix7/ios_rule_script",
            "status": "probe_skipped",
            "error": str(exc)[:160],
        }


def build_one(
    entry: dict[str, str],
    prev_rules_map: dict[str, int],
    cache_base: str,
    built_at: str,
    drop_threshold: float,
) -> tuple[dict, str]:
    url = entry["url"]
    slug = entry["slug"]
    prev_count = int(prev_rules_map.get(slug, 0) or 0)

    # Local repo rules are read straight from workspace (zero external latency & avoids Pages cold-start 404)
    local_prefix = next((p for p in (REPO_RAW_PREFIX, PAGES_RAW_PREFIX) if url.startswith(p)), None)
    if local_prefix:
        rel = url[len(local_prefix):]
        local_file = ROOT / rel
        if not local_file.is_file():
            raise RuntimeError(f"Local repo rule file missing: {local_file}")
        raw_text = local_file.read_text(encoding="utf-8-sig")
        content, count, dropped = sanitize_ruleset(raw_text, slug, url, built_at)
        return (
            {
                "slug": slug,
                "tag": entry["tag"],
                "policy": entry["policy"],
                "source": url,
                "status": "local_ok",
                "rules": count,
                "prev_rules": prev_count,
                "sanitized_dropped": dropped,
                "sha256": hashlib.sha256(content.encode("utf-8")).hexdigest()[:16],
            },
            content,
        )

    # External upstream rule with fallback mirror + drop circuit-breaker
    err_reason = ""
    candidate_urls = [url] + FALLBACK_SOURCE_URLS.get(slug, [])
    for idx_u, cand_url in enumerate(candidate_urls):
        try:
            raw_text = http_get_text(cand_url, timeout=20, retries=2)
            content, count, dropped = sanitize_ruleset(raw_text, slug, cand_url, built_at)
            if count == 0:
                err_reason = f"empty_ruleset_after_sanitize({cand_url})"
                continue
            if prev_count >= 20 and count < int(prev_count * (1.0 - drop_threshold)):
                err_reason = f"circuit_breaker_drop:{prev_count}->{count}"
                continue
            return (
                {
                    "slug": slug,
                    "tag": entry["tag"],
                    "policy": entry["policy"],
                    "source": cand_url,
                    "status": "fresh_ok" if idx_u == 0 else "mirror_fallback_ok",
                    "rules": count,
                    "prev_rules": prev_count,
                    "sanitized_dropped": dropped,
                    "sha256": hashlib.sha256(content.encode("utf-8")).hexdigest()[:16],
                },
                content,
            )
        except Exception as exc:
            err_reason = str(exc)[:200]

    # Fallback to previous published mirror if available
    if cache_base:
        cached_url = f"{cache_base.rstrip('/')}/{slug}.list"
        try:
            cached_text = http_get_text(cached_url, timeout=12, retries=1)
            cached_count = count_active_rules(cached_text)
            if cached_count > 0:
                banner = f"# CIRCUIT-BREAKER FALLBACK ({built_at}): {err_reason}\n"
                merged = banner + cached_text
                return (
                    {
                        "slug": slug,
                        "tag": entry["tag"],
                        "policy": entry["policy"],
                        "source": url,
                        "status": "fallback_cached",
                        "reason": err_reason,
                        "rules": cached_count,
                        "prev_rules": prev_count,
                        "sanitized_dropped": [],
                        "sha256": hashlib.sha256(merged.encode("utf-8")).hexdigest()[:16],
                    },
                    merged,
                )
        except Exception:
            pass

    raise RuntimeError(f"Rule mirror build failed with no cache fallback [{slug}]: {err_reason}")


def export_raw_mirror(out_root: Path) -> int:
    """Copy public static directories to `<out>/raw/` so CDN/EdgeOne can serve everything directly."""
    raw_root = out_root / "raw"
    if raw_root.exists():
        shutil.rmtree(raw_root)
    raw_root.mkdir(parents=True, exist_ok=True)
    copied = 0
    for dname in RAW_EXPORT_DIRS:
        src = ROOT / dname
        if not src.is_dir():
            continue
        dst = raw_root / dname
        shutil.copytree(src, dst)
        copied += sum(1 for p in dst.rglob("*") if p.is_file())
    return copied


def main() -> int:
    ap = argparse.ArgumentParser(description="Build daily sanitized Loon rule mirrors + raw static mirror")
    ap.add_argument("--out", default="dist/site", help="Site output directory (default: dist/site)")
    ap.add_argument(
        "--cache-base-url",
        default=DEFAULT_CACHE_BASE,
        help="Previous published mirror base URL for circuit-breaker fallback (empty to disable)",
    )
    ap.add_argument("--drop-threshold", type=float, default=0.50, help="Max allowed rule-count drop ratio (default: 0.50)")
    ap.add_argument("--workers", type=int, default=8, help="Concurrent fetch workers (default: 8)")
    ap.add_argument("--skip-raw-export", action="store_true", help="Skip copying public files into <out>/raw/")
    ap.add_argument("--skip-watch", action="store_true", help="Skip GitHub API archived-repo watch probe")
    args = ap.parse_args()

    out_root = Path(args.out).resolve()
    mirror_dir = out_root / "rules" / "mirror"
    mirror_dir.mkdir(parents=True, exist_ok=True)

    built_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    entries = parse_remote_rules(LOON_CONF)
    # If loon/loon.conf already switched to our own /rules/v2/ output, skip mirroring self-hosted v2 URLs
    # (keep mirroring local repo rules + any external upstream URLs to avoid circular self-fetch).
    entries = [e for e in entries if "/rules/v2/" not in e["url"]]
    if not entries:
        print("RULE MIRROR SKIP: all [Remote Rule] entries are already self-hosted /rules/v2/")
        return 0

    prev_manifest = load_previous_manifest(args.cache_base_url)
    prev_rules_map = {
        item["slug"]: item.get("rules", 0)
        for item in prev_manifest.get("rulesets", [])
        if isinstance(item, dict) and "slug" in item
    }

    results: list[dict] = []
    errors: list[str] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, args.workers)) as pool:
        futs = {
            pool.submit(build_one, e, prev_rules_map, args.cache_base_url, built_at, args.drop_threshold): e
            for e in entries
        }
        by_slug: dict[str, tuple[dict, str]] = {}
        for fut in concurrent.futures.as_completed(futs):
            entry = futs[fut]
            try:
                meta, content = fut.result()
                by_slug[entry["slug"]] = (meta, content)
            except Exception as exc:
                errors.append(f"{entry['slug']}: {exc}")

    if errors:
        for err in errors:
            print(f"FAIL: {err}", file=sys.stderr)
        return 1

    total_rules = 0
    total_dropped = 0
    fallback_count = 0
    for e in entries:
        meta, content = by_slug[e["slug"]]
        (mirror_dir / f"{e['slug']}.list").write_text(content, encoding="utf-8")
        results.append(meta)
        total_rules += meta["rules"]
        total_dropped += len(meta.get("sanitized_dropped", []))
        if meta["status"] == "fallback_cached":
            fallback_count += 1

    watch_info = {} if args.skip_watch else {"blackmatrix7": probe_blackmatrix7()}
    raw_files = 0 if args.skip_raw_export else export_raw_mirror(out_root)

    manifest = {
        "schema_version": 1,
        "built_utc": built_at,
        "ruleset_count": len(results),
        "total_rules": total_rules,
        "sanitized_dropped_total": total_dropped,
        "fallback_cached_count": fallback_count,
        "raw_mirror_files": raw_files,
        "watch": watch_info,
        "rulesets": results,
    }
    (mirror_dir / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
    )

    print(
        f"RULE MIRROR PASS: {len(results)} rulesets, {total_rules} rules, "
        f"sanitized_dropped={total_dropped}, fallback={fallback_count}, raw_files={raw_files} -> {mirror_dir}"
    )
    if watch_info.get("blackmatrix7"):
        bm = watch_info["blackmatrix7"]
        print(f"  WATCH blackmatrix7: archived={bm.get('archived')}, pushed_at={bm.get('pushed_at')}, alert={bm.get('alert')}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
