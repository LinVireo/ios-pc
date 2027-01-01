#!/usr/bin/env python3
"""Tier-0 first-order rule compiler for ios-pc (Loon & QX).

Pure Python 3 stdlib (zero external dependencies).
Reads declarative intent from `rules/compiler-spec.json`, fetches Tier-0 truth sources
(v2fly/domain-list-community tarball, gaoyifan BGP china-operator-ip, Telegram official CIDR,
AWAvenue mobile SDK ads), and compiles two profile-specialized outputs:
  - `<out>/rules/v2/cn/*.list`   : CN主力档 (FINAL=PROXY, IPv4-only BGP supernets, ~18 atomic files)
  - `<out>/rules/v2/roam/*.list` : 海外漫游极简档 (FINAL=DIRECT, zero CN bloat, ~10 atomic files)
  - `<out>/rules/v2/manifest.json`

Pipeline:
  1. Fetch Tier-0 sources (single tarball for entire v2fly DAG, zero API rate limits)
  2. Recursive DAG expansion (`include:` + `@attr` / `@!attr` filtering + cycle guard)
  3. Set algebra (union / diff / shared-CDN guard / reject safety floor)
  4. Reversed-label Trie folding (within-group lossless compression) & priority dedup
  5. IPv4/IPv6 CIDR supernet collapse (`ipaddress.collapse_addresses`) + v4-only pruning
  6. Built-in Loon routing simulator running Fail-Closed canary suite (CN + Roam)
"""

from __future__ import annotations

import argparse
import fnmatch
import hashlib
import io
import ipaddress
import json
import os
import re
import sys
import tarfile
import time
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent.parent
SPEC_PATH = ROOT / "rules" / "compiler-spec.json"
LOON_UA = "Loon/1026 CFNetwork/3896.100.1.1.1 Darwin/27.0.0"
DEFAULT_PREV_MANIFEST_URL = "https://linvireo.github.io/ios-pc/rules/v2/manifest.json"

# 4:0 Roundtable Unanimous Hard Caps (NE 50MB guard without brittle per-domain memory weights)
DEFAULT_LIMITS = {
    "cn": {"max_total_rules": 30000, "max_total_bytes": 1_800_000},
    "roam": {"max_total_rules": 8000, "max_total_bytes": 500_000},
}
# Delta Guard: fail-closed when a major ruleset drops sharply vs previous published manifest
DEFAULT_DELTA_GUARD = {
    "min_prev_rules": 100,
    "default_max_drop_pct": 15.0,
    "per_slug_max_drop_pct": {
        "china-ip-bgp": 5.0,
        "china-domain": 8.0,
        "reject": 25.0,
        "ai": 10.0,
        "crypto": 10.0,
        "payment": 10.0,
    },
}

# Canonical Rule entry: (rtype, value) where rtype in {"DOMAIN", "DOMAIN-SUFFIX", "DOMAIN-KEYWORD"}
RuleItem = tuple[str, str]


def http_get_bytes(url: str, timeout: int = 30, retries: int = 2) -> bytes:
    last_err: Exception | None = None
    for attempt in range(retries + 1):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": LOON_UA})
            with urllib.request.urlopen(req, timeout=timeout) as r:
                if r.status != 200:
                    raise RuntimeError(f"HTTP {r.status}")
                return r.read()
        except Exception as exc:
            last_err = exc
            if attempt < retries:
                time.sleep(1.5 * (attempt + 1))
    raise RuntimeError(f"Failed fetching {url}: {last_err}")


def fetch_source_with_lkg(
    source_key: str,
    url: str,
    cache_dir: Path | None,
    timeout: int = 30,
    retries: int = 2,
) -> tuple[bytes, bool, str]:
    """Fetch source bytes; on transient upstream failure, fall back to Last-Known-Good (LKG) snapshot."""
    cache_file = (cache_dir / f"{source_key}.bin") if cache_dir else None
    try:
        raw = http_get_bytes(url, timeout=timeout, retries=retries)
        if not raw:
            raise RuntimeError("empty upstream response")
        if cache_file:
            cache_file.parent.mkdir(parents=True, exist_ok=True)
            cache_file.write_bytes(raw)
        return raw, False, hashlib.sha256(raw).hexdigest()[:16]
    except Exception as exc:
        if cache_file and cache_file.is_file() and cache_file.stat().st_size > 0:
            raw = cache_file.read_bytes()
            print(
                f"WARN: source [{source_key}] fetch failed ({exc}); frozen to LKG snapshot ({len(raw)} bytes)",
                file=sys.stderr,
            )
            return raw, True, hashlib.sha256(raw).hexdigest()[:16]
        raise


def load_v2fly_tarball_bytes(raw: bytes) -> dict[str, str]:
    """Parse v2fly/domain-list-community tarball bytes and map `data/<name>` -> text."""
    files: dict[str, str] = {}
    with tarfile.open(fileobj=io.BytesIO(raw), mode="r:gz") as tf:
        for member in tf.getmembers():
            if not member.isfile():
                continue
            parts = member.name.split("/")
            if len(parts) == 3 and parts[1] == "data":
                f = tf.extractfile(member)
                if f is not None:
                    files[parts[2].lower()] = f.read().decode("utf-8", errors="replace")
    if not files:
        raise RuntimeError("v2fly tarball contained no data/ files")
    return files


def load_v2fly_tarball(url: str) -> dict[str, str]:
    """Download v2fly/domain-list-community master tarball once and map `data/<name>` -> text."""
    return load_v2fly_tarball_bytes(http_get_bytes(url, timeout=45, retries=2))


class V2FlyDAG:
    """Recursive expander for v2fly/domain-list-community data files with @attr semantics."""

    def __init__(self, files: dict[str, str]):
        self.files = files
        self._cache: dict[str, list[tuple[str, str, frozenset[str]]]] = {}
        self._regexp_seen: set[tuple[str, str]] = set()
        self.cycles_detected: list[tuple[str, str]] = []

    @property
    def skipped_regexp(self) -> int:
        return len(self._regexp_seen)

    def _expand_raw(self, name: str, visiting: set[str]) -> tuple[list[tuple[str, str, frozenset[str]]], bool]:
        """Return (items, tainted_by_cycle). Never memoize cycle-tainted partial results."""
        key = name.lower()
        if key in self._cache:
            return self._cache[key], False
        if key in visiting:
            return [], True
        if key not in self.files:
            raise RuntimeError(f"v2fly dataset not found in tarball: {name}")

        visiting.add(key)
        tainted = False
        out: list[tuple[str, str, frozenset[str]]] = []
        try:
            for raw_line in self.files[key].splitlines():
                line = raw_line.split("#", 1)[0].strip()
                if not line:
                    continue
                tokens = line.split()
                head = tokens[0]
                attrs = frozenset(t[1:].lower() for t in tokens[1:] if t.startswith("@") and len(t) > 1)

                if head.startswith("include:"):
                    target = head[len("include:"):].strip().lower()
                    if target in visiting:
                        self.cycles_detected.append((key, target))
                        tainted = True
                        continue
                    sub_items, sub_tainted = self._expand_raw(target, visiting)
                    if sub_tainted:
                        tainted = True
                    if attrs:
                        # v2fly semantics: `include:foo @cn` selects items from foo having @cn
                        for rtype, val, item_attrs in sub_items:
                            if attrs.issubset(item_attrs):
                                out.append((rtype, val, item_attrs))
                    else:
                        out.extend(sub_items)
                    continue

                if head.startswith("regexp:"):
                    self._regexp_seen.add((key, head))
                    continue
                if head.startswith("full:"):
                    val = head[len("full:"):].strip().lower().lstrip(".")
                    if val:
                        out.append(("DOMAIN", val, attrs))
                elif head.startswith("keyword:"):
                    val = head[len("keyword:"):].strip().lower()
                    if val:
                        out.append(("DOMAIN-KEYWORD", val, attrs))
                elif head.startswith("domain:"):
                    val = head[len("domain:"):].strip().lower().lstrip(".")
                    if val:
                        out.append(("DOMAIN-SUFFIX", val, attrs))
                else:
                    val = head.strip().lower().lstrip(".")
                    if val and ":" not in val:
                        out.append(("DOMAIN-SUFFIX", val, attrs))
        finally:
            visiting.discard(key)

        if not tainted:
            self._cache[key] = out
        return out, tainted

    def query(self, expr: str) -> set[RuleItem]:
        """Resolve expression like `openai`, `apple@!cn`, `google@cn`, `geolocation-cn@!ads`."""
        s = expr.strip()
        attr_filter: str | None = None
        negate = False
        if "@" in s:
            name, attr = s.split("@", 1)
            name = name.strip()
            attr = attr.strip().lower()
            if attr.startswith("!"):
                negate = True
                attr_filter = attr[1:]
            else:
                attr_filter = attr
        else:
            name = s

        items, _ = self._expand_raw(name, set())
        result: set[RuleItem] = set()
        for rtype, val, item_attrs in items:
            if attr_filter is None:
                result.add((rtype, val))
            elif negate:
                if attr_filter not in item_attrs:
                    result.add((rtype, val))
            else:
                if attr_filter in item_attrs:
                    result.add((rtype, val))
        return result


def parse_loon_domain_text(text: str) -> set[RuleItem]:
    """Extract DOMAIN / DOMAIN-SUFFIX / DOMAIN-KEYWORD items from a Loon/Surge ruleset."""
    items: set[RuleItem] = set()
    for raw in text.splitlines():
        s = raw.strip()
        if not s or s.startswith(("#", ";", "//")):
            continue
        s = re.split(r"\s+(?:#|//)", s, maxsplit=1)[0].strip()
        parts = [p.strip() for p in s.split(",")]
        if len(parts) < 2:
            continue
        rt = parts[0].upper()
        val = parts[1].lower().lstrip(".")
        if rt in ("DOMAIN", "DOMAIN-SUFFIX", "DOMAIN-KEYWORD") and val:
            items.add((rt, val))
    return items


def domain_matches_suffix(host: str, suffix: str) -> bool:
    return host == suffix or host.endswith("." + suffix)


def trie_fold_domains(items: set[RuleItem]) -> tuple[list[RuleItem], int]:
    """Losslessly fold redundant subdomains within a single policy set via reversed-label Trie.

    If `DOMAIN-SUFFIX,example.com` is present, drops any `DOMAIN,a.example.com` or
    `DOMAIN-SUFFIX,b.example.com` inside the same policy group.
    Returns (sorted_folded_items, folded_away_count).
    """
    suffixes = sorted(
        {val for rt, val in items if rt == "DOMAIN-SUFFIX"},
        key=lambda d: (d.count("."), d),
    )
    # Build suffix Trie
    root: dict = {}
    kept_suffixes: list[str] = []
    dropped = 0
    for dom in suffixes:
        labels = dom.split(".")[::-1]
        node = root
        covered = False
        for lb in labels:
            if "$" in node:
                covered = True
                break
            node = node.setdefault(lb, {})
        if covered or "$" in node:
            dropped += 1
        else:
            node["$"] = True
            kept_suffixes.append(dom)

    def covered_by_trie(dom: str) -> bool:
        node = root
        for lb in dom.split(".")[::-1]:
            if "$" in node:
                return True
            if lb not in node:
                return False
            node = node[lb]
        return "$" in node

    kept_exact: list[str] = []
    for rt, val in sorted(items):
        if rt == "DOMAIN":
            if covered_by_trie(val):
                dropped += 1
            else:
                kept_exact.append(val)

    kept_kw = sorted({val for rt, val in items if rt == "DOMAIN-KEYWORD"})

    ordered: list[RuleItem] = (
        [("DOMAIN", d) for d in sorted(set(kept_exact))]
        + [("DOMAIN-SUFFIX", d) for d in sorted(kept_suffixes)]
        + [("DOMAIN-KEYWORD", k) for k in kept_kw]
    )
    return ordered, dropped


def collapse_cidrs(raw_text: str, drop_ipv6: bool = False) -> tuple[list[tuple[str, str]], int]:
    """Parse CIDR lines, merge adjacent/overlapping networks via ipaddress.collapse_addresses."""
    v4_nets: list[ipaddress.IPv4Network] = []
    v6_nets: list[ipaddress.IPv6Network] = []
    raw_count = 0
    for line in raw_text.splitlines():
        s = line.split("#", 1)[0].strip()
        if not s:
            continue
        # Handle either bare CIDR (`1.2.3.0/24`) or Loon `IP-CIDR,1.2.3.0/24,...`
        if "," in s:
            parts = [p.strip() for p in s.split(",")]
            if parts[0].upper() not in ("IP-CIDR", "IP-CIDR6", "IP6-CIDR"):
                continue
            cidr_str = parts[1]
        else:
            cidr_str = s
        try:
            net = ipaddress.ip_network(cidr_str, strict=False)
        except ValueError:
            continue
        raw_count += 1
        if isinstance(net, ipaddress.IPv4Network):
            v4_nets.append(net)
        elif not drop_ipv6:
            v6_nets.append(net)

    merged_v4 = list(ipaddress.collapse_addresses(v4_nets))
    merged_v6 = list(ipaddress.collapse_addresses(v6_nets)) if not drop_ipv6 else []
    out: list[tuple[str, str]] = (
        [("IP-CIDR", str(n)) for n in merged_v4]
        + [("IP-CIDR6", str(n)) for n in merged_v6]
    )
    return out, max(0, raw_count - len(out))


def inline_cidr_text(slug: str, cidrs: object) -> str:
    """Fail-Closed validator for declarative inline `ip_cidrs` in phase=ip rulesets."""
    if not isinstance(cidrs, list) or not cidrs:
        raise RuntimeError(f"Ruleset [{slug}] ip_cidrs must be a non-empty list of CIDR strings")
    lines: list[str] = []
    for raw in cidrs:
        if not isinstance(raw, str):
            raise RuntimeError(f"Ruleset [{slug}] ip_cidrs entry must be a string: {raw!r}")
        s = raw.strip()
        try:
            net = ipaddress.ip_network(s, strict=True)
        except ValueError as exc:
            raise RuntimeError(f"Ruleset [{slug}] invalid strict CIDR '{s}': {exc}") from exc
        lines.append(str(net))
    return "\n".join(lines)


class LoonRouteSimulator:
    """Fast Loon rule matcher for Fail-Closed canary verification."""

    def __init__(self, ordered_sets: list[tuple[str, str, str, list[tuple[str, str]]]]):
        # Each entry: (slug, phase, policy, rules)
        self.domain_sets: list[tuple[str, str, set[str], set[str], list[str], list[str]]] = []
        self.ip_sets: list[tuple[str, str, list[ipaddress.IPv4Network | ipaddress.IPv6Network]]] = []
        for slug, phase, policy, rules in ordered_sets:
            if phase == "domain":
                exact = {v for rt, v in rules if rt == "DOMAIN"}
                suffix = {v for rt, v in rules if rt == "DOMAIN-SUFFIX"}
                kw = [v for rt, v in rules if rt == "DOMAIN-KEYWORD"]
                wc = [v for rt, v in rules if rt == "DOMAIN-WILDCARD"]
                self.domain_sets.append((slug, policy, exact, suffix, kw, wc))
            else:
                nets = [ipaddress.ip_network(v, strict=False) for _, v in rules]
                self.ip_sets.append((slug, policy, nets))

    def match_host(self, host: str) -> tuple[str, str]:
        h = host.lower().strip(".")
        parts = h.split(".")
        candidate_suffixes = [".".join(parts[i:]) for i in range(len(parts))]
        for slug, policy, exact, suffix, kw, wc in self.domain_sets:
            if h in exact:
                return policy, slug
            for cs in candidate_suffixes:
                if cs in suffix:
                    return policy, slug
            for pat in wc:
                if fnmatch.fnmatchcase(h, pat):
                    return policy, slug
            for k in kw:
                if k in h:
                    return policy, slug
        return "FINAL", "FINAL"

    def match_ip(self, ip_str: str) -> tuple[str, str]:
        addr = ipaddress.ip_address(ip_str)
        for slug, policy, nets in self.ip_sets:
            for n in nets:
                if addr.version == n.version and addr in n:
                    return policy, slug
        return "FINAL", "FINAL"


def compile_profile(
    spec: dict,
    profile: str,
    dag: V2FlyDAG,
    ext_texts: dict[str, str],
    built_at: str,
) -> tuple[dict[str, str], list[dict], list[tuple[str, str, str, list[tuple[str, str]]]]]:
    shared_cdn = {d.lower() for d in spec.get("shared_cdn_roots_forbidden", [])}
    reject_protect = {d.lower() for d in spec.get("reject_global_protect", [])}

    rendered_files: dict[str, str] = {}
    stats_list: list[dict] = []
    sim_inputs: list[tuple[str, str, str, list[tuple[str, str]]]] = []

    # Track already-claimed exact & suffix items across earlier higher-priority domain sets
    claimed_exact: set[str] = set()
    claimed_suffix: set[str] = set()
    shadow_warnings: list[str] = []

    for rs in spec["rulesets"]:
        if profile not in rs.get("profiles", ["cn"]):
            continue
        slug = rs["slug"]
        phase = rs["phase"]
        policy = rs["policy"]

        if phase == "domain":
            if rs.get("ip_cidrs") is not None:
                raise RuntimeError(f"Ruleset [{slug}] ip_cidrs is only allowed for phase=ip")
            items: set[RuleItem] = set()
            for expr in rs.get("v2fly", []):
                items |= dag.query(expr)
            for ext_key in rs.get("external_lists", []):
                items |= parse_loon_domain_text(ext_texts[ext_key])
            for rel_path in rs.get("local_files", []):
                p = ROOT / rel_path
                if not p.is_file():
                    raise RuntimeError(f"Required local_files missing for [{slug}]: {rel_path}")
                items |= parse_loon_domain_text(p.read_text(encoding="utf-8-sig"))
            extra_set = {d.lower().lstrip(".") for d in rs.get("extra_domains", [])}
            for d in extra_set:
                items.add(("DOMAIN-SUFFIX", d))

            # Explicit exclusions (v2fly_exclude + exclude_domains)
            excl_items: set[RuleItem] = set()
            for expr in rs.get("v2fly_exclude", []):
                excl_items |= dag.query(expr)
            excl_doms = {d.lower().lstrip(".") for d in rs.get("exclude_domains", [])}
            excl_doms |= {v for rt, v in excl_items if rt in ("DOMAIN", "DOMAIN-SUFFIX")}

            filtered: set[RuleItem] = set()
            dropped_cdn = 0
            dropped_protect = 0
            dropped_excl = 0
            for rt, val in items:
                if rt in ("DOMAIN", "DOMAIN-SUFFIX"):
                    # Only block shared CDN root unless explicitly pinned in extra_domains
                    if val in shared_cdn and val not in extra_set:
                        dropped_cdn += 1
                        continue
                    if any(domain_matches_suffix(val, ed) for ed in excl_doms):
                        dropped_excl += 1
                        continue
                    if slug == "reject" and any(domain_matches_suffix(val, pd) for pd in reject_protect):
                        dropped_protect += 1
                        continue
                elif rt == "DOMAIN-KEYWORD":
                    if any(val == ed or ed in val for ed in excl_doms):
                        dropped_excl += 1
                        continue
                    if slug == "reject" and any(val == pd or pd in val for pd in reject_protect):
                        dropped_protect += 1
                        continue
                filtered.add((rt, val))

            # Cross-group priority dedup (exact + already-shadowed by higher-priority suffix)
            deduped: set[RuleItem] = set()
            cross_dedup = 0
            for rt, val in filtered:
                if rt == "DOMAIN" and val in claimed_exact:
                    cross_dedup += 1
                    continue
                if rt == "DOMAIN-SUFFIX" and val in claimed_suffix:
                    cross_dedup += 1
                    continue
                if rt in ("DOMAIN", "DOMAIN-SUFFIX"):
                    parts = val.split(".")
                    parent_hit = next(
                        (".".join(parts[i:]) for i in range(1, len(parts)) if ".".join(parts[i:]) in claimed_suffix),
                        None,
                    )
                    if parent_hit:
                        shadow_warnings.append(f"{slug}:{val} shadowed by higher-priority suffix {parent_hit}")
                        cross_dedup += 1
                        continue
                deduped.add((rt, val))

            folded, trie_dropped = trie_fold_domains(deduped)
            wildcards = sorted({w.lower().strip() for w in rs.get("extra_wildcards", []) if w.strip()})
            emitted_rules: list[RuleItem] = list(folded) + [("DOMAIN-WILDCARD", w) for w in wildcards]
            for rt, val in folded:
                if rt == "DOMAIN":
                    claimed_exact.add(val)
                elif rt == "DOMAIN-SUFFIX":
                    claimed_suffix.add(val)

            lines = [
                f"# ios-pc v2 Tier-0 compiled ruleset: {slug} (profile={profile})",
                f"# policy: {policy} | phase: domain | intent: {rs.get('intent', 'route')} | built_utc: {built_at}",
                f"# rules: {len(emitted_rules)} | trie_folded: {trie_dropped} | wildcards: {len(wildcards)} | cross_dedup: {cross_dedup} | cdn_guard: {dropped_cdn} | excl: {dropped_excl + dropped_protect}",
            ] + [f"{rt},{val}" for rt, val in emitted_rules]
            content = "\n".join(lines) + "\n"
            rendered_files[f"{slug}.list"] = content
            sim_inputs.append((slug, "domain", policy, emitted_rules))
            stats_list.append(
                {
                    "slug": slug,
                    "phase": "domain",
                    "policy": policy,
                    "intent": rs.get("intent", "route"),
                    "qx_downgrade": rs.get("qx_downgrade"),
                    "rules": len(emitted_rules),
                    "trie_folded": trie_dropped,
                    "cross_dedup": cross_dedup,
                    "sanitized_dropped": dropped_cdn + dropped_excl + dropped_protect,
                    "sha256": hashlib.sha256(content.encode("utf-8")).hexdigest()[:16],
                }
            )
        else:
            drop_v6 = bool(rs.get("drop_ipv6_in_cn", False)) and profile == "cn"
            ip_src = rs.get("ip_source")
            inline_cidrs = rs.get("ip_cidrs")
            if ip_src and inline_cidrs is not None:
                raise RuntimeError(f"Ruleset [{slug}] must not set both ip_source and ip_cidrs")
            if inline_cidrs is not None:
                inline_raw = inline_cidr_text(slug, inline_cidrs)
                src_label = "inline"
            elif ip_src:
                inline_raw = ext_texts[ip_src]
                src_label = ip_src
            else:
                raise RuntimeError(f"Ruleset [{slug}] phase=ip requires ip_source or ip_cidrs")
            merged_ips, collapsed_cnt = collapse_cidrs(inline_raw, drop_ipv6=drop_v6)
            no_res = bool(rs.get("no_resolve", False))
            flag = ",no-resolve" if no_res else ""
            lines = [
                f"# ios-pc v2 Tier-0 compiled IP ruleset: {slug} (profile={profile})",
                f"# policy: {policy} | phase: ip | no_resolve: {no_res} | built_utc: {built_at}",
                f"# rules: {len(merged_ips)} | cidr_collapsed: {collapsed_cnt} | drop_ipv6: {drop_v6}",
            ] + [f"{rt},{val}{flag}" for rt, val in merged_ips]
            content = "\n".join(lines) + "\n"
            rendered_files[f"{slug}.list"] = content
            sim_inputs.append((slug, "ip", policy, merged_ips))
            stats_list.append(
                {
                    "slug": slug,
                    "phase": "ip",
                    "policy": policy,
                    "ip_source": src_label,
                    "rules": len(merged_ips),
                    "cidr_collapsed": collapsed_cnt,
                    "no_resolve": no_res,
                    "sha256": hashlib.sha256(content.encode("utf-8")).hexdigest()[:16],
                }
            )

    return rendered_files, stats_list, sim_inputs


def run_canaries(spec: dict, profile: str, sim_inputs: list) -> tuple[int, list[str]]:
    sim = LoonRouteSimulator(sim_inputs)
    cases = spec.get("canaries", {}).get(profile, [])
    failures: list[str] = []
    for case in cases:
        expect = case["expect"]
        if "host" in case:
            got_policy, got_slug = sim.match_host(case["host"])
            if got_policy != expect:
                failures.append(f"[{profile}] host={case['host']} expected={expect} got={got_policy} ({got_slug})")
        elif "ip" in case:
            got_policy, got_slug = sim.match_ip(case["ip"])
            if got_policy != expect:
                failures.append(f"[{profile}] ip={case['ip']} expected={expect} got={got_policy} ({got_slug})")
    return len(cases), failures


def check_size_limits(profile: str, files: dict[str, str], stats: list[dict], spec: dict) -> tuple[int, int, list[str]]:
    """Enforce simple, zero-calibration NE scale hard caps (total rules + total bytes)."""
    limits = spec.get("limits", {}).get(profile) or DEFAULT_LIMITS.get(profile, {})
    total_rules = sum(s["rules"] for s in stats)
    total_bytes = sum(len(c.encode("utf-8")) for c in files.values())
    failures: list[str] = []
    max_rules = limits.get("max_total_rules")
    max_bytes = limits.get("max_total_bytes")
    if isinstance(max_rules, int) and total_rules > max_rules:
        failures.append(f"[{profile}] total_rules={total_rules} exceeds hard cap max_total_rules={max_rules}")
    if isinstance(max_bytes, int) and total_bytes > max_bytes:
        failures.append(f"[{profile}] total_bytes={total_bytes} exceeds hard cap max_total_bytes={max_bytes}")
    return total_rules, total_bytes, failures


def check_delta_guard(
    profile: str,
    curr_stats: list[dict],
    prev_manifest: dict | None,
    spec: dict,
) -> tuple[list[dict], list[str]]:
    """Compare current ruleset counts against previous published manifest; trip fuse on sharp drops."""
    if not prev_manifest:
        return [], []
    prev_profile = (prev_manifest.get("profiles") or {}).get(profile) or {}
    prev_by_slug = {r["slug"]: int(r.get("rules", 0)) for r in (prev_profile.get("rulesets") or []) if "slug" in r}
    dg_cfg = spec.get("delta_guard") or DEFAULT_DELTA_GUARD
    min_prev = int(dg_cfg.get("min_prev_rules", 100))
    default_max_drop = float(dg_cfg.get("default_max_drop_pct", 15.0))
    per_slug = dg_cfg.get("per_slug_max_drop_pct") or {}

    diffs: list[dict] = []
    failures: list[str] = []
    for s in curr_stats:
        slug = s["slug"]
        curr = int(s["rules"])
        if slug not in prev_by_slug:
            diffs.append({"slug": slug, "prev": None, "curr": curr, "delta": curr, "drop_pct": 0.0})
            continue
        prev = prev_by_slug[slug]
        delta = curr - prev
        drop_pct = ((prev - curr) / prev * 100.0) if prev > 0 and curr < prev else 0.0
        diffs.append({"slug": slug, "prev": prev, "curr": curr, "delta": delta, "drop_pct": round(drop_pct, 2)})
        if prev >= min_prev and delta < 0:
            max_drop = float(per_slug.get(slug, default_max_drop))
            if drop_pct > max_drop:
                failures.append(
                    f"[{profile}] Delta Guard tripped on {slug}: {prev} -> {curr} (-{drop_pct:.1f}% > max -{max_drop:.1f}%)"
                )
    return diffs, failures


def load_prev_manifest(prev_path_or_url: str | None) -> dict | None:
    if not prev_path_or_url:
        return None
    try:
        if prev_path_or_url.startswith(("http://", "https://")):
            raw = http_get_bytes(prev_path_or_url, timeout=15, retries=1)
            return json.loads(raw.decode("utf-8"))
        p = Path(prev_path_or_url)
        if p.is_file():
            return json.loads(p.read_text(encoding="utf-8-sig"))
    except Exception as exc:
        print(f"INFO: previous manifest unavailable ({exc}); skipping Delta Guard baseline", file=sys.stderr)
    return None


def write_step_summary(manifest: dict, diffs_by_profile: dict[str, list[dict]]) -> None:
    summary_path = os.environ.get("GITHUB_STEP_SUMMARY")
    if not summary_path:
        return
    lines = [
        "### Tier-0 Rules v2 Compiler Summary",
        f"- Built UTC: `{manifest['built_utc']}`",
        f"- Frozen LKG sources: `{manifest.get('frozen_sources') or 'none'}`",
        f"- DAG cycles detected: `{len(manifest.get('dag_cycles') or [])}`",
        "",
    ]
    for profile, pmeta in (manifest.get("profiles") or {}).items():
        lines.append(
            f"#### Profile `{profile}` — {pmeta['total_rules']} rules "
            f"({pmeta['total_bytes']:,} B, folded={pmeta['trie_folded_total']}, canaries={pmeta['canaries_passed']})"
        )
        diffs = diffs_by_profile.get(profile) or []
        if diffs:
            lines.append("| Ruleset | Prev | Curr | Delta |")
            lines.append("| --- | ---: | ---: | ---: |")
            for d in diffs:
                if d["delta"] != 0 or d["prev"] is None:
                    prev_s = "-" if d["prev"] is None else str(d["prev"])
                    delta_s = f"+{d['delta']}" if d["delta"] > 0 else str(d["delta"])
                    lines.append(f"| `{d['slug']}` | {prev_s} | {d['curr']} | {delta_s} |")
        lines.append("")
    with open(summary_path, "a", encoding="utf-8") as fh:
        fh.write("\n".join(lines) + "\n")


def emit_qx_ruleset(loon_content: str, qx_downgrade: str | None = None) -> tuple[str, int]:
    """One-source dual-target emitter: convert compiled Loon ruleset text into native Quantumult X filter syntax."""
    qx_map = {
        "DOMAIN": "host",
        "DOMAIN-SUFFIX": "host-suffix",
        "DOMAIN-KEYWORD": "host-keyword",
        "DOMAIN-WILDCARD": "host-wildcard",
        "IP-CIDR": "ip-cidr",
        "IP-CIDR6": "ip6-cidr",
    }
    out_lines: list[str] = []
    if qx_downgrade:
        out_lines.append(f"# QX explicit downgrade: Loon intent mapped to force-policy={qx_downgrade}")
    count = 0
    for raw in loon_content.splitlines():
        s = raw.strip()
        if not s or s.startswith("#"):
            out_lines.append(raw.replace("Loon", "Quantumult X") if s.startswith("#") else raw)
            continue
        parts = [p.strip() for p in s.split(",")]
        head = parts[0].upper()
        if head in qx_map and len(parts) >= 2:
            # Preserve QX-compatible payload (policy is injected via filter_remote force-policy=)
            qx_head = qx_map[head]
            val = parts[1]
            extra = [p for p in parts[2:] if p.lower() == "no-resolve"]
            out_lines.append(",".join([qx_head, val] + extra))
            count += 1
    return "\n".join(out_lines) + "\n", count


def main() -> int:
    ap = argparse.ArgumentParser(description="Compile Tier-0 truth sources into CN & Roam Loon rulesets with canary gate")
    ap.add_argument("--spec", default=str(SPEC_PATH), help="Path to compiler-spec.json")
    ap.add_argument("--out", default="dist/site", help="Output site root (writes under <out>/rules/v2/)")
    ap.add_argument("--cache-dir", default="", help="Optional LKG snapshot directory for per-source freeze fallback")
    ap.add_argument(
        "--prev-manifest",
        default=DEFAULT_PREV_MANIFEST_URL,
        help="Previous manifest path or URL for Delta Guard (pass empty string to disable)",
    )
    args = ap.parse_args()

    spec = json.loads(Path(args.spec).read_text(encoding="utf-8-sig"))
    built_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    t0 = time.perf_counter()
    cache_dir = Path(args.cache_dir).resolve() if args.cache_dir else None

    sources = spec["sources"]
    source_hashes: dict[str, str] = {}
    frozen_sources: list[str] = []

    v2_raw, v2_frozen, v2_sha = fetch_source_with_lkg("v2fly_tarball", sources["v2fly_tarball"], cache_dir, timeout=45, retries=2)
    source_hashes["v2fly_tarball"] = v2_sha
    if v2_frozen:
        frozen_sources.append("v2fly_tarball")
    v2fly_files = load_v2fly_tarball_bytes(v2_raw)
    dag = V2FlyDAG(v2fly_files)

    ip_source_keys = {rs.get("ip_source") for rs in spec.get("rulesets", []) if rs.get("phase") == "ip"}
    ext_texts: dict[str, str] = {}
    for k, u in sources.items():
        if k == "v2fly_tarball":
            continue
        raw_b, is_frozen, sha = fetch_source_with_lkg(k, u, cache_dir, timeout=25, retries=2)
        source_hashes[k] = sha
        if is_frozen:
            frozen_sources.append(k)
        # Strict UTF-8 decoding for BGP/CIDR sources so corrupted bytes fail closed instead of dropping routes
        ext_texts[k] = raw_b.decode("utf-8-sig", errors="strict" if k in ip_source_keys else "replace")

    prev_manifest = load_prev_manifest(args.prev_manifest)
    out_v2 = Path(args.out).resolve() / "rules" / "v2"
    manifest: dict = {
        "schema_version": 2,
        "built_utc": built_at,
        "source_hashes": source_hashes,
        "frozen_sources": frozen_sources,
        "v2fly_datasets_loaded": len(v2fly_files),
        "v2fly_regexp_skipped": 0,
        "dag_cycles": [],
        "profiles": {},
    }

    # Phase 1: compile & run Fail-Closed gates (Canaries + Scale Hard Caps + Delta Guard) before writing any output
    staged_outputs: dict[str, tuple[dict[str, str], list[dict], int, int, int]] = {}
    diffs_by_profile: dict[str, list[dict]] = {}
    all_failures: list[str] = []
    for profile in ("cn", "roam"):
        files, stats, sim_inputs = compile_profile(spec, profile, dag, ext_texts, built_at)
        canary_total, c_fail = run_canaries(spec, profile, sim_inputs)
        total_rules, total_bytes, s_fail = check_size_limits(profile, files, stats, spec)
        diffs, d_fail = check_delta_guard(profile, stats, prev_manifest, spec)
        diffs_by_profile[profile] = diffs
        all_failures.extend(c_fail + s_fail + d_fail)
        if not (c_fail or s_fail or d_fail):
            staged_outputs[profile] = (files, stats, canary_total, total_rules, total_bytes)

    manifest["v2fly_regexp_skipped"] = dag.skipped_regexp
    manifest["dag_cycles"] = [f"{a}->{b}" for a, b in dag.cycles_detected]

    if all_failures:
        print(f"FAIL: Compile v2 gate blocked publish ({len(all_failures)} failure(s)):", file=sys.stderr)
        for f in all_failures:
            print("  -", f, file=sys.stderr)
        return 1

    # Phase 2: all profiles passed every gate — commit Loon + QX dual-target files & manifest atomically
    qx_total_files = 0
    for profile, (files, stats, canary_total, total_rules, total_bytes) in staged_outputs.items():
        pdir = out_v2 / profile
        pdir.mkdir(parents=True, exist_ok=True)
        stats_by_file = {f"{s['slug']}.list": s for s in stats}
        for fname, content in files.items():
            (pdir / fname).write_text(content, encoding="utf-8")
            # Emit native Quantumult X dual-target lists under rules/v2/qx/ (from canonical cn profile)
            if profile == "cn":
                qx_dir = out_v2 / "qx"
                qx_dir.mkdir(parents=True, exist_ok=True)
                qx_down = (stats_by_file.get(fname) or {}).get("qx_downgrade")
                qx_txt, _ = emit_qx_ruleset(content, qx_downgrade=qx_down)
                (qx_dir / fname).write_text(qx_txt, encoding="utf-8")
                qx_total_files += 1
        total_folded = sum(s.get("trie_folded", 0) for s in stats)
        manifest["profiles"][profile] = {
            "ruleset_count": len(stats),
            "total_rules": total_rules,
            "total_bytes": total_bytes,
            "trie_folded_total": total_folded,
            "canaries_passed": f"{canary_total}/{canary_total}",
            "rulesets": stats,
        }
    manifest["qx_dual_target_files"] = qx_total_files

    out_v2.mkdir(parents=True, exist_ok=True)
    (out_v2 / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    write_step_summary(manifest, diffs_by_profile)
    elapsed = time.perf_counter() - t0
    cn_m = manifest["profiles"]["cn"]
    roam_m = manifest["profiles"]["roam"]
    print(
        f"COMPILE V2 PASS ({elapsed:.2f}s, v2fly_datasets={len(v2fly_files)}, frozen={len(frozen_sources)}): "
        f"CN={cn_m['ruleset_count']} files / {cn_m['total_rules']} rules ({cn_m['total_bytes']:,}B, folded={cn_m['trie_folded_total']}, canaries={cn_m['canaries_passed']}) | "
        f"ROAM={roam_m['ruleset_count']} files / {roam_m['total_rules']} rules ({roam_m['total_bytes']:,}B, folded={roam_m['trie_folded_total']}, canaries={roam_m['canaries_passed']})"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
