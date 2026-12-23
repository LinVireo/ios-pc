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
import hashlib
import io
import ipaddress
import json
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


def load_v2fly_tarball(url: str) -> dict[str, str]:
    """Download v2fly/domain-list-community master tarball once and map `data/<name>` -> text."""
    raw = http_get_bytes(url, timeout=45, retries=2)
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


class V2FlyDAG:
    """Recursive expander for v2fly/domain-list-community data files with @attr semantics."""

    def __init__(self, files: dict[str, str]):
        self.files = files
        self._cache: dict[str, list[tuple[str, str, frozenset[str]]]] = {}
        self.skipped_regexp = 0

    def _expand_raw(self, name: str, visiting: set[str]) -> list[tuple[str, str, frozenset[str]]]:
        key = name.lower()
        if key in self._cache:
            return self._cache[key]
        if key in visiting:
            return []
        if key not in self.files:
            raise RuntimeError(f"v2fly dataset not found in tarball: {name}")

        visiting.add(key)
        out: list[tuple[str, str, frozenset[str]]] = []
        for raw_line in self.files[key].splitlines():
            line = raw_line.split("#", 1)[0].strip()
            if not line:
                continue
            tokens = line.split()
            head = tokens[0]
            attrs = frozenset(t[1:].lower() for t in tokens[1:] if t.startswith("@") and len(t) > 1)

            if head.startswith("include:"):
                target = head[len("include:"):].strip().lower()
                sub_items = self._expand_raw(target, visiting)
                if attrs:
                    # v2fly semantics: `include:foo @cn` selects items from foo having @cn
                    for rtype, val, item_attrs in sub_items:
                        if attrs.issubset(item_attrs):
                            out.append((rtype, val, item_attrs))
                else:
                    out.extend(sub_items)
                continue

            if head.startswith("regexp:"):
                self.skipped_regexp += 1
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

        visiting.remove(key)
        self._cache[key] = out
        return out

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

        items = self._expand_raw(name, set())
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


class LoonRouteSimulator:
    """Fast Loon rule matcher for Fail-Closed canary verification."""

    def __init__(self, ordered_sets: list[tuple[str, str, str, list[tuple[str, str]]]]):
        # Each entry: (slug, phase, policy, rules)
        self.domain_sets: list[tuple[str, str, set[str], set[str], list[str]]] = []
        self.ip_sets: list[tuple[str, str, list[ipaddress.IPv4Network | ipaddress.IPv6Network]]] = []
        for slug, phase, policy, rules in ordered_sets:
            if phase == "domain":
                exact = {v for rt, v in rules if rt == "DOMAIN"}
                suffix = {v for rt, v in rules if rt == "DOMAIN-SUFFIX"}
                kw = [v for rt, v in rules if rt == "DOMAIN-KEYWORD"]
                self.domain_sets.append((slug, policy, exact, suffix, kw))
            else:
                nets = [ipaddress.ip_network(v, strict=False) for _, v in rules]
                self.ip_sets.append((slug, policy, nets))

    def match_host(self, host: str) -> tuple[str, str]:
        h = host.lower().strip(".")
        parts = h.split(".")
        candidate_suffixes = [".".join(parts[i:]) for i in range(len(parts))]
        for slug, policy, exact, suffix, kw in self.domain_sets:
            if h in exact:
                return policy, slug
            for cs in candidate_suffixes:
                if cs in suffix:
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
            for rt, val in folded:
                if rt == "DOMAIN":
                    claimed_exact.add(val)
                elif rt == "DOMAIN-SUFFIX":
                    claimed_suffix.add(val)

            lines = [
                f"# ios-pc v2 Tier-0 compiled ruleset: {slug} (profile={profile})",
                f"# policy: {policy} | phase: domain | built_utc: {built_at}",
                f"# rules: {len(folded)} | trie_folded: {trie_dropped} | cross_dedup: {cross_dedup} | cdn_guard: {dropped_cdn} | excl: {dropped_excl + dropped_protect}",
            ] + [f"{rt},{val}" for rt, val in folded]
            content = "\n".join(lines) + "\n"
            rendered_files[f"{slug}.list"] = content
            sim_inputs.append((slug, "domain", policy, folded))
            stats_list.append(
                {
                    "slug": slug,
                    "phase": "domain",
                    "policy": policy,
                    "rules": len(folded),
                    "trie_folded": trie_dropped,
                    "cross_dedup": cross_dedup,
                    "sanitized_dropped": dropped_cdn + dropped_excl + dropped_protect,
                    "sha256": hashlib.sha256(content.encode("utf-8")).hexdigest()[:16],
                }
            )
        else:
            ip_src = rs["ip_source"]
            drop_v6 = bool(rs.get("drop_ipv6_in_cn", False)) and profile == "cn"
            merged_ips, collapsed_cnt = collapse_cidrs(ext_texts[ip_src], drop_ipv6=drop_v6)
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


def main() -> int:
    ap = argparse.ArgumentParser(description="Compile Tier-0 truth sources into CN & Roam Loon rulesets with canary gate")
    ap.add_argument("--spec", default=str(SPEC_PATH), help="Path to compiler-spec.json")
    ap.add_argument("--out", default="dist/site", help="Output site root (writes under <out>/rules/v2/)")
    args = ap.parse_args()

    spec = json.loads(Path(args.spec).read_text(encoding="utf-8-sig"))
    built_at = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    t0 = time.perf_counter()

    sources = spec["sources"]
    v2fly_files = load_v2fly_tarball(sources["v2fly_tarball"])
    dag = V2FlyDAG(v2fly_files)
    ip_source_keys = {rs.get("ip_source") for rs in spec.get("rulesets", []) if rs.get("phase") == "ip"}
    ext_texts: dict[str, str] = {}
    for k, u in sources.items():
        if k == "v2fly_tarball":
            continue
        raw_b = http_get_bytes(u, timeout=25, retries=2)
        # Strict UTF-8 decoding for BGP/CIDR sources so corrupted bytes fail closed instead of dropping routes
        ext_texts[k] = raw_b.decode("utf-8-sig", errors="strict" if k in ip_source_keys else "replace")

    out_v2 = Path(args.out).resolve() / "rules" / "v2"
    manifest: dict = {
        "schema_version": 2,
        "built_utc": built_at,
        "v2fly_datasets_loaded": len(v2fly_files),
        "v2fly_regexp_skipped": 0,
        "profiles": {},
    }

    # Phase 1: compile & run Fail-Closed canaries for ALL profiles before writing any output files
    staged_outputs: dict[str, tuple[dict[str, str], list[dict], int]] = {}
    all_failures: list[str] = []
    for profile in ("cn", "roam"):
        files, stats, sim_inputs = compile_profile(spec, profile, dag, ext_texts, built_at)
        canary_total, failures = run_canaries(spec, profile, sim_inputs)
        if failures:
            all_failures.extend(failures)
        else:
            staged_outputs[profile] = (files, stats, canary_total)

    manifest["v2fly_regexp_skipped"] = dag.skipped_regexp

    if all_failures:
        print(f"FAIL: Canary verification failed ({len(all_failures)} failure(s)):", file=sys.stderr)
        for f in all_failures:
            print("  -", f, file=sys.stderr)
        return 1

    # Phase 2: all profiles passed canaries — commit files & manifest atomically
    for profile, (files, stats, canary_total) in staged_outputs.items():
        pdir = out_v2 / profile
        pdir.mkdir(parents=True, exist_ok=True)
        for fname, content in files.items():
            (pdir / fname).write_text(content, encoding="utf-8")
        total_rules = sum(s["rules"] for s in stats)
        total_folded = sum(s.get("trie_folded", 0) for s in stats)
        manifest["profiles"][profile] = {
            "ruleset_count": len(stats),
            "total_rules": total_rules,
            "trie_folded_total": total_folded,
            "canaries_passed": f"{canary_total}/{canary_total}",
            "rulesets": stats,
        }

    out_v2.mkdir(parents=True, exist_ok=True)
    (out_v2 / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    elapsed = time.perf_counter() - t0
    cn_m = manifest["profiles"]["cn"]
    roam_m = manifest["profiles"]["roam"]
    print(
        f"COMPILE V2 PASS ({elapsed:.2f}s, v2fly_datasets={len(v2fly_files)}): "
        f"CN={cn_m['ruleset_count']} files / {cn_m['total_rules']} rules (folded={cn_m['trie_folded_total']}, canaries={cn_m['canaries_passed']}) | "
        f"ROAM={roam_m['ruleset_count']} files / {roam_m['total_rules']} rules (folded={roam_m['trie_folded_total']}, canaries={roam_m['canaries_passed']})"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
