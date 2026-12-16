#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""记忆文件只读体检：体积 / 规矩 / 锚点 / 重复 / 最大段落，另加三项「可靠性信号」。

不改任何文件。给收尾复盘、「记忆该不该下沉」和「规矩到底有没有被执行」提供数字。

用法
----
    python audit_memory.py                      # 共享个人记忆（$DSH_AGENTS_HOME/AGENTS.md）
    python audit_memory.py --scope project --root "<项目根>"
    python audit_memory.py --file "<任意记忆文件>"
    python audit_memory.py --json               # 机器可读（适合计划任务/脚本消费）
    python audit_memory.py --stale-days 14      # 多久没更新算「可能漏写」

可靠性信号（本版新增）
----------------------
1. **停滞**：最近一条记忆条目里的日期距今超过 `--stale-days`，提示「可能漏写」。
2. **硬触发**：规矩段里有没有「强制落盘 / 收尾语 / 同一回合」这类硬措辞；只有「记得总结」不算。
3. **Stop 钩子**：只读报告家目录 `hooks.json` 是否配了 Stop（有无机制兜底），不改任何东西。
4. **主题索引**：只认“主题索引”段的真实表格行，检查重复段、漏索引、悬空行、关键词数量/字节数及正文命中。

可迁移性：家目录走 `_toolenv`（环境变量 → 常见相对位置 → 报错），
判据不依赖具体 harness；钩子状态只是「有/没有」，不绑定 DSH。
"""
import argparse
import datetime
import io
import json
import os
import re
import sys
import tempfile
import time

# --- 输出编码守卫（跨 harness 必需）：Windows 控制台/管道默认 GBK，
# 直接打印 ⚠ / → / ✓ 会抛 UnicodeEncodeError。管道统一 UTF-8，交互终端降级不可编码字符。
for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8", errors="replace") if not _stream.isatty() \
            else _stream.reconfigure(errors="replace")
    except Exception:
        pass

from _index_io import (catalog_rows, index_sections, keyword_health, missing_keywords,
                       parse_index_rows, topic_basename)
from _toolenv import (ANCHOR_HEADING, HARD_CAP_BYTES, budget_source, personal_file,
                      policy_file, project_file, require_personal, require_policy,
                      suggested_declaration)

ANCHOR_RE = re.compile(r"^##\s*已沉淀的记忆\s*$", re.M)
H1_RE = re.compile(r"^#\s+(.+?)\s*$", re.M)
H2_RE = re.compile(r"^##\s+(.+?)\s*$", re.M)
H3_RE = re.compile(r"^###\s+(.+?)\s*$", re.M)
RULE_RE = re.compile(r"^##\s*首要规矩[^\n]*$", re.M)
HARD_TRIGGER_RE = re.compile(r"强制落盘|收尾语|同一回合")
DATE_RE = re.compile(r"20\d{2}-\d{2}-\d{2}")
DUP_THRESHOLD = 0.55
STOP = set("""
的 了 和 是 在 与 及 对 把 被 为 以 于 其 这 那 个 我 你 他 她 它 们
a an the of to in on for and or is are be with by it this that
""".split())


def read_text(path):
    with io.open(path, "r", encoding="utf-8", newline="") as f:
        return f.read().replace("\r\n", "\n")


def tokens(s):
    s = s.lower()
    out = set(re.findall(r"[a-z0-9_./\\-]{2,}", s))
    for run in re.findall(r"[\u4e00-\u9fff]+", s):
        if len(run) == 1:
            out.add(run)
        for i in range(len(run) - 1):
            out.add(run[i:i + 2])
    return {t for t in out if t not in STOP}


def similarity(a, b):
    ta, tb = tokens(a), tokens(b)
    if not ta or not tb:
        return 0.0
    return len(ta & tb) / float(len(ta | tb))


def section_bytes(text):
    """每个二级标题段落各占多少字节 —— 决定「该下沉哪一块」。"""
    marks = [(m.start(), m.group(1)) for m in H2_RE.finditer(text)]
    if not marks:
        return []
    marks.append((len(text), "<end>"))
    out = []
    for k in range(len(marks) - 1):
        start, title = marks[k]
        seg = text[start:marks[k + 1][0]]
        out.append((title, len(seg.encode("utf-8"))))
    return sorted(out, key=lambda x: -x[1])


def newest_entry_date(entries):
    """条目里出现过的最大日期（形如 2026-10-20），认不出返回 None。"""
    dates = []
    for t in entries:
        dates.extend(DATE_RE.findall(t))
    if not dates:
        return None
    try:
        return max(datetime.date.fromisoformat(d) for d in dates)
    except ValueError:
        return None


def stop_hook_state(path):
    """只读判断：家目录里的配置**声明**了 Stop 事件。返回 True/False/None。

    兼容两种写法（钩子桥把 `settings.hooks` 里的这一段当作事件表解析）：
      - 裸事件表：       {"Stop": [ ... ]}
      - 设置文件形态：   {"hooks": {"Stop": [ ... ]}}
    除家目录 `hooks.json` 外，也看 `.claude/settings.json`（Claude Code 的惯例位置）。

    **注意这是「声明」不是「在跑」**：配置里写了 `Stop`，还需要宿主真的存在读取它的组件
    才会被触发；组件缺失时是静默无操作——文件留着、不报错、永远不执行。
    想判断「有没有真的在跑」请用 `stop_hook_evidence()` 看执行痕迹，别用这个函数的返回值下结论。
    """
    home = os.path.expanduser("~")
    cands = [os.path.join(home, ".dsh", "hooks.json"),
             os.path.join(home, ".claude", "settings.json")]
    seen = False
    for cand in cands:
        if not os.path.isfile(cand):
            continue
        seen = True
        try:
            with io.open(cand, "r", encoding="utf-8-sig") as f:
                data = json.load(f)
        except Exception:
            return None
        if not isinstance(data, dict):
            continue
        events = data.get("hooks") if isinstance(data.get("hooks"), dict) else data
        if isinstance(events, dict) and events.get("Stop"):
            return True
    # 走到这里说明候选文件都没有 Stop（或一个都没有）：未配置（False）；
    # 有文件但解析失败的情况在上面已经返回 None（未知）。
    _ = seen
    return False


def stop_hook_evidence(path):
    """只读判断：钩子脚本有没有**真的跑过**。返回 (状态, 说明)。

    配置里写了 `Stop` 只说明「声明过」；宿主缺了读取它的组件时是静默无操作。
    唯一可靠的证据是脚本自己留下的执行痕迹。本技能的 `memory_stop_hook.py` 会在
    提示成功后写 `<家目录>/logs/memory-stop-last.json`，所以看这个文件：

      - 存在且日期是今天 → ("today", 说明)   今天跑过
      - 存在但日期更早   → ("stale", 说明)   曾经跑过，但最近没跑（值得查）
      - 不存在           → ("never", 说明)   从未跑过（配了也没用）

    家目录的推导必须与 `memory_stop_hook.py` 的 `home_dir()` 保持一致，
    否则两边指向不同的 `logs/`，体检会误报「从未执行」。
    只读，不创建、不修改任何文件。
    """
    home = None
    for env in ("AMEM_DSH_HOME", "MEMSTOP_HOME", "DSH_HOME"):
        v = os.environ.get(env)
        if v and os.path.isdir(v):
            home = os.path.abspath(v)
            break
    if home is None:
        v = os.path.join(os.path.expanduser("~"), ".dsh")
        home = v if os.path.isdir(v) else None
    if home is None:
        return "unknown", "找不到记忆家目录，无法判断执行痕迹"
    marker = os.path.join(home, "logs", "memory-stop-last.json")
    if not os.path.isfile(marker):
        return "never", "找不到 %s（钩子从未成功执行过）" % marker
    try:
        with io.open(marker, "r", encoding="utf-8") as f:
            data = json.load(f)
        last = str((data or {}).get("date") or "")
    except Exception:
        return "unknown", "%s 无法解析" % marker
    if not last:
        return "unknown", "%s 里没有日期字段" % marker
    today = time.strftime("%Y-%m-%d")
    if last == today:
        return "today", "最近一次执行：%s（今天）" % last
    return "stale", "最近一次执行：%s（不是今天）" % last


def _dsh_home():
    for env in ("AMEM_DSH_HOME", "DSH_HOME"):
        value = os.environ.get(env)
        if value:
            return os.path.abspath(os.path.expanduser(value))
    return os.path.join(os.path.expanduser("~"), ".dsh")


def _read(path):
    try:
        return read_text(path)
    except OSError:
        return ""


def _read_json(path, default=None):
    try:
        with io.open(path, "r", encoding="utf-8-sig") as fh:
            return json.load(fh)
    except (OSError, ValueError, TypeError):
        return default


def _version_at_least(value, floor):
    """Compare an installed semver-ish version against a floor tuple; unknown counts as older."""
    if not isinstance(value, str):
        return False
    found = re.match(r"([0-9]+)\.([0-9]+)\.([0-9]+)", value.strip())
    if not found:
        return False
    return tuple(int(part) for part in found.groups()) >= tuple(floor)


def _patch_ids(text):
    out = set()
    for line in text.splitlines():
        value = line.strip().replace("'", "").replace('"', "")
        if value.startswith("- id:"):
            out.add(value.split(":", 1)[1].strip())
    return out


def _profile_row_disabled(text, row_id):
    lines = text.splitlines()
    target = "- id: " + row_id
    for index, line in enumerate(lines):
        clean = line.strip().replace("'", "").replace('"', "")
        if clean != target:
            continue
        for later in lines[index + 1:]:
            value = later.strip().replace("'", "").replace('"', "")
            if value.startswith("- id:") or value.startswith("- insert:"):
                break
            if value.lower() == "disabled: true":
                return True
    return False


def plugin_health(profile=None):
    """Read-only static profile/package audit. Runtime tool calls still require a live Session probe."""
    home = _dsh_home()
    profiles = os.path.join(home, "profiles")
    rows = [
        "agent-auto-memory-root",
        "agent-auto-memory-checkpoint",
        "agent-auto-memory-writer",
        "agent-auto-memory-project-writer",
        "agent-auto-memory-background",
        "agent-auto-memory-workspace-grant",
    ]
    if profile:
        names = [profile]
    else:
        try:
            names = sorted(n for n in os.listdir(profiles) if os.path.isdir(os.path.join(profiles, n)))
        except OSError:
            names = []
    result = []
    for name in names:
        pdir = os.path.join(profiles, name)
        manifest = _read_json(os.path.join(pdir, "package.json"), {}) or {}
        dependencies = manifest.get("dependencies") if isinstance(manifest, dict) else {}
        dependencies = dependencies if isinstance(dependencies, dict) else {}
        spec = dependencies.get("dsh-agent-auto-memory")
        profile_data = ((manifest.get("dsh") or {}).get("profile") or {}) if isinstance(manifest, dict) else {}
        bundles = profile_data.get("bundles") if isinstance(profile_data, dict) else []
        bundle_selected = isinstance(bundles, list) and "dsh-agent-auto-memory" in bundles
        package_dir = os.path.join(pdir, "node_modules", "dsh-agent-auto-memory")
        package_manifest = _read_json(os.path.join(package_dir, "package.json"), {}) or {}
        live_version = package_manifest.get("version") if isinstance(package_manifest, dict) else None
        package_patch = _read(os.path.join(package_dir, "cordis.patch.yml"))
        package_rows = _patch_ids(package_patch)
        profile_patch = _read(os.path.join(pdir, "cordis.patch.yml"))
        # The row set grew over releases: 1.5+ adds root and background.
        # Older pinned profiles legitimately carry only the original four, so
        # the expectation follows the installed version instead of a constant.
        legacy_rows = [row for row in rows if row not in ("agent-auto-memory-root", "agent-auto-memory-background")]
        expected_rows = rows if _version_at_least(live_version, (1, 5, 0)) else legacy_rows
        active_rows = [row for row in expected_rows if row in package_rows and not _profile_row_disabled(profile_patch, row)]
        version_match = None
        if isinstance(spec, str) and live_version:
            found = re.search(r"#v([0-9]+(?:[.][0-9]+){2})", spec)
            if found:
                version_match = found.group(1) == str(live_version)
        result.append({
            "profile": name,
            "dependency": spec,
            "bundleSelected": bundle_selected,
            "liveVersion": live_version,
            "versionMatchesDependency": version_match,
            "packageRows": sorted(package_rows.intersection(expected_rows)),
            "activeRows": active_rows,
            "missingRows": [row for row in expected_rows if row not in package_rows],
            "expectedRowCount": len(expected_rows),
            "expectedTools": ["write_shared_memory", "write_shared_memory_pair", "write_project_memory"],
            "staticHealthy": bool(spec and bundle_selected and len(active_rows) == len(expected_rows)),
        })
    return result


def backup_health():
    root = os.path.join(tempfile.gettempdir(), "amem-backup")
    legacy = []
    previous = []
    metadata = []
    journals = []
    if os.path.isdir(root):
        for base, _dirs, files in os.walk(root):
            for name in files:
                full = os.path.join(base, name)
                if ".bak-" in name:
                    legacy.append(full)
                elif name.endswith(".previous"):
                    previous.append(full)
                elif "transaction" in name and name.endswith(".json"):
                    journals.append(full)
                elif name.endswith(".json"):
                    metadata.append(full)
    missing_metadata = [p for p in previous if os.path.splitext(p)[0] + ".json" not in metadata]
    return {
        "root": root,
        "legacyCount": len(legacy),
        "previousCount": len(previous),
        "metadataCount": len(metadata),
        "journalCount": len(journals),
        "journals": journals,
        "previousWithoutMetadata": missing_metadata,
    }


def local_rows(root_text, topics_directory, project):
    for row in catalog_rows(root_text, topics_directory):
        if row['path'].startswith('.agents/topics/') == project:
            yield row


def topic_index_health(root_text, topics_directory, project=False):
    try:
        topics = sorted(name for name in os.listdir(topics_directory)
                        if name.lower().endswith(".md") and
                        os.path.isfile(os.path.join(topics_directory, name)))
    except OSError:
        topics = []
    parsed_rows = list(local_rows(root_text, topics_directory, project))
    indexed_rows = [topic_basename(row["path"]) for row in parsed_rows]
    labels = [row["label"] for row in parsed_rows]
    indexed_set = set(indexed_rows)
    topic_set = set(topics)
    counts = {name: indexed_rows.count(name) for name in indexed_set}
    label_counts = {label: labels.count(label) for label in set(labels)}
    unindexed = sorted(topic_set - indexed_set)
    dangling = sorted(indexed_set - topic_set)
    return {
        "sectionCount": len(index_sections(root_text)),
        "topicCount": len(topics),
        "indexRowCount": len(indexed_rows),
        "uniqueIndexCount": len(indexed_set),
        "duplicateRows": sorted(name for name, count in counts.items() if count > 1),
        "duplicateLabels": sorted(label for label, count in label_counts.items() if count > 1),
        "unindexed": unindexed,
        "dangling": dangling,
        "indexedCount": len(topic_set & indexed_set),
    }


def keyword_content_health(root_text, topics_directory, project=False):
    """Every index keyword must literally identify content in its target topic."""
    missing = {}
    unreadable = []
    for row in local_rows(root_text, topics_directory, project):
        if row.get('isolated'):
            continue
        filename = topic_basename(row["path"])
        target = os.path.join(topics_directory, filename)
        try:
            content = read_text(target)
        except OSError:
            unreadable.append(filename)
            continue
        absent = missing_keywords(row["keywords"], content)
        if absent:
            missing[row["label"]] = absent
    return {"missingKeywords": missing, "unreadableTopics": sorted(set(unreadable))}


def turn_stopping_evidence(path):
    """只读判断整合插件 dsh-agent-auto-memory 的轮末检查能力与执行痕迹。

    新包的 checkpoint 与 writer 是两个独立 Cordis 行；旧 dsh-memory-checkpoint
    和旧 marker 仅作升级兼容，不再是推荐实现。
    返回 (状态, 说明, writer_installed)。
    """
    home = None
    for env in ("AMEM_DSH_HOME", "MEMSTOP_HOME", "DSH_HOME"):
        v = os.environ.get(env)
        if v and os.path.isdir(v):
            home = os.path.abspath(v)
            break
    if home is None:
        v = os.path.join(os.path.expanduser("~"), ".dsh")
        home = v if os.path.isdir(v) else None
    if home is None:
        return "unknown", "找不到记忆家目录", False

    new_installed = False
    legacy_installed = False
    profiles = os.path.join(home, "profiles")
    if os.path.isdir(profiles):
        try:
            for name in os.listdir(profiles):
                modules = os.path.join(profiles, name, "node_modules")
                if os.path.isdir(os.path.join(modules, "dsh-agent-auto-memory")):
                    new_installed = True
                if os.path.isdir(os.path.join(modules, "dsh-memory-checkpoint")):
                    legacy_installed = True
        except OSError:
            pass

    markers = [
        os.path.join(home, "logs", "agent-auto-memory-checkpoint-last.json"),
        os.path.join(home, "logs", "memory-checkpoint-last.json"),
    ]
    found = []
    for marker in markers:
        if not os.path.isfile(marker):
            continue
        try:
            with io.open(marker, "r", encoding="utf-8") as f:
                data = json.load(f)
            last = str((data or {}).get("date") or "")
            if last:
                found.append((last, marker))
        except Exception:
            return "unknown", "%s 无法解析" % marker, new_installed
    if not found:
        if new_installed:
            return "never", "整合插件已安装但暂无 checkpoint 执行痕迹", True
        if legacy_installed:
            return "never", "只检测到旧 dsh-memory-checkpoint，尚未迁移到整合插件", False
        return "absent", "未安装配套插件 dsh-agent-auto-memory", False
    last, marker = max(found, key=lambda item: item[0])
    today = time.strftime("%Y-%m-%d")
    label = "新标记" if marker.endswith("agent-auto-memory-checkpoint-last.json") else "旧标记（兼容）"
    state = "today" if last == today else "stale"
    return state, "最近一次提醒：%s（%s，%s）" % (last, "今天" if state == "today" else "不是今天", label), new_installed


def main():
    ap = argparse.ArgumentParser(description="记忆文件只读体检")
    ap.add_argument("--scope", choices=["personal", "project", "policy"], default="personal",
                    help="personal=共享可变记忆；project=项目记忆；policy=受保护全局规则")
    ap.add_argument("--file", default=None, help="直接指定记忆文件")
    ap.add_argument("--root", default=None, help="project 时的项目根")
    ap.add_argument("--profile", default=None, help="只检查这个 DSH profile；省略则列出全部")
    ap.add_argument("--top", type=int, default=5, help="列出最大的前 N 个段落")
    ap.add_argument("--stale-days", type=int, default=7,
                    help="最近条目距今超过 N 天算「可能漏写」（默认 7）")
    ap.add_argument("--json", action="store_true", help="机器可读输出")
    args = ap.parse_args()

    path = (os.path.abspath(os.path.expanduser(args.file)) if args.file
            else (require_personal() if args.scope == "personal"
                  else (require_policy() if args.scope == "policy"
                        else project_file(start=args.root))))
    budget, budget_src, suggest_write = budget_source()

    exists = os.path.isfile(path)
    text = read_text(path) if exists else ""
    size = len(text.encode("utf-8")) if exists else 0
    has_rule = bool(RULE_RE.search(text))
    has_anchor = bool(ANCHOR_RE.search(text))
    policy_path = policy_file()
    policy_text = read_text(policy_path) if os.path.isfile(policy_path) else ""
    policy_has_rule = bool(RULE_RE.search(policy_text))
    policy_has_hard_triggers = bool(HARD_TRIGGER_RE.search(policy_text))
    body_after_anchor = text.split(ANCHOR_HEADING)[-1] if has_anchor else ""
    h3 = H3_RE.findall(body_after_anchor)
    sections = section_bytes(text) if exists else []

    rule_body = ""
    if has_rule:
        start = RULE_RE.search(text).start()
        nxt = re.search(r"^##\s", text[start + 1:], re.M)
        rule_body = text[start:start + 1 + nxt.start()] if nxt else text[start:]
    hard_triggers = bool(HARD_TRIGGER_RE.search(rule_body)) if rule_body else False

    newest = newest_entry_date(h3)
    stale = None
    if newest is not None:
        stale = (datetime.date.today() - newest).days > args.stale_days
    hook = stop_hook_state(path)
    hook_state, hook_note = stop_hook_evidence(path)
    ts_state, ts_note, writer_installed = turn_stopping_evidence(path)
    plugin_profiles = plugin_health(args.profile)
    backups = backup_health()
    if args.scope == "personal":
        index_root_text = text
        topics_directory = os.path.join(os.path.dirname(path), "topics")
        index_scope_label = "共享 topics/"
    elif args.scope == "project":
        index_root_text = text
        topics_directory = os.path.join(os.path.dirname(path), ".agents", "topics")
        index_scope_label = "项目 .agents/topics/"
    else:
        shared_path = personal_file()
        index_root_text = read_text(shared_path) if os.path.isfile(shared_path) else ""
        topics_directory = os.path.join(os.path.dirname(shared_path), "topics")
        index_scope_label = "共享 topics/（policy 旁路检查）"
    topic_index = topic_index_health(index_root_text, topics_directory, args.scope == 'project')
    keyword_stats = keyword_health(index_root_text)
    keyword_content = keyword_content_health(index_root_text, topics_directory, args.scope == 'project')

    dups = []
    for i in range(len(h3)):
        for j in range(i + 1, len(h3)):
            s = similarity(h3[i], h3[j])
            if s >= DUP_THRESHOLD:
                dups.append((h3[i], h3[j], round(s, 2)))

    usage = (100.0 * size / budget) if budget else 0.0
    data = {
        "file": path,
        "exists": exists,
        "bytes": size,
        "budget": budget,
        "budget_source": budget_src,
        "budget_reference_file": personal_file(),
        "policy_file": policy_path,
        "policy_exists": os.path.isfile(policy_path),
        "policy_has_rule": policy_has_rule,
        "policy_has_hard_triggers": policy_has_hard_triggers,
        "budget_declaration_missing": suggest_write,
        "budget_declaration_suggestion": suggested_declaration() if suggest_write else None,
        "hard_cap_bytes": HARD_CAP_BYTES,
        "usage_pct": round(usage, 1),
        "has_rule": has_rule,
        "has_hard_triggers": hard_triggers,
        "has_anchor": has_anchor,
        "entries": len(h3),
        "newest_entry_date": newest.isoformat() if newest else None,
        "stale": stale,
        "stale_days": args.stale_days,
        "stop_hook_configured": hook,
        "stop_hook_evidence": hook_state,
        "turn_stopping_evidence": ts_state,
        "turn_stopping_note": ts_note,
        "shared_memory_writer_installed": writer_installed,
        "plugin_profiles": plugin_profiles,
        "backup_health": backups,
        "topic_index_scope": index_scope_label,
        "topic_index_health": topic_index,
        "index_keyword_health": keyword_stats,
        "index_keyword_content_health": keyword_content,
        "stop_hook_note": hook_note,
        "duplicate_candidates": dups,
        "largest_sections": sections[:args.top],
    }

    if args.json:
        print(json.dumps(data, ensure_ascii=False, indent=2))
        return 0

    print("文件：%s" % path)
    if not exists:
        print("状态：不存在")
        print("→ personal 先建立共享记忆根；policy/project 可运行 install_rule.py 建立规则。")
        return 1

    src_note = {"env": "环境变量 AMEM_BUDGET_BYTES 覆盖",
                "declaration": "主记忆文件「记忆预算」真源行（%s）" % personal_file(),
                "default": "默认值（主记忆文件 %s 缺真源行）" % personal_file()}[budget_src]
    print("体积：%d / %d 字节（%.1f%% 预算；机制硬上限 %d）%s"
          % (size, budget, usage, HARD_CAP_BYTES,
             "  ✗ 超预算" if size > budget else ("  ⚠ 过 80%" if usage > 80 else "")))
    print("预算来源：%s" % src_note)
    if suggest_write:
        print("  → 主记忆文件缺「记忆预算」真源行。建议**首次写入**这一行"
              "（数字取默认，先问用户要不要改，用户认了再写）：")
        print("    > %s" % suggested_declaration())
        print("    之后所有体检都只认这一行，不再各自写数字。")
    if args.scope == "personal":
        print("保护层规则：%s（%s）" %
              ("完整" if policy_has_rule and policy_has_hard_triggers else "缺失或不完整", policy_path))
        print("共享层职责：只放可变记忆与主题索引，不复制保护层规则")
    else:
        print("首要规矩：%s" % ("在" if has_rule else "缺失 ← 跑 install_rule.py 补上"))
        print("硬触发：%s" % ("在" if hard_triggers else
                            "缺 ← 规矩里建议写「收尾语 / 同一回合」这类强制落盘时刻，"
                            "只写「记得总结」不够强"))
    print("记忆锚点：%s" % ("在" if has_anchor else "缺失"))
    print("已沉淀条目：%d 条%s"
          % (len(h3), "（最近一条 %s）" % newest.isoformat() if newest else ""))
    if h3:
        print("  最近三条：")
        for t in h3[-3:]:
            print("    - %s" % t)
    if stale:
        print("  ⚠ 最近条目距今已超过 %d 天：先核对最近讨论的事有没有写进来，"
              "没写就是规矩没被执行。" % args.stale_days)
    # 轮末提醒有两条互不相干的技术路线，必须分开报，不能只看老的那条
    ts_label = {"today": "在工作（今天有痕迹）",
                "stale": "有痕迹但不是今天",
                "never": "装了但无痕迹",
                "absent": "未安装",
                "unknown": "无法判断"}.get(ts_state, ts_state)
    print("轮末提醒 · 原生扩展点（dsh-agent-auto-memory/checkpoint）：%s" % ts_label)
    print("共享记忆写入器 · write_shared_memory：%s" % ("已安装（仍须实时查工具目录确认可调用）" if writer_installed else "未检测到新整合包"))
    if ts_state == "today":
        print("  执行痕迹：%s" % ts_note)
    elif ts_state in ("stale", "never"):
        print("  ⚠ %s。要么最近没触发，要么中途失效了，值得查。" % ts_note)

    print("插件静态体检（实时工具仍须在会话中直接调用复验）：")
    if not plugin_profiles:
        print("  未找到可检查的 profile")
    for item in plugin_profiles:
        print("  %s：dependency=%s，live=%s，bundle=%s，rows=%d/%d，active=%d/%d，版本%s"
              % (item["profile"], item["dependency"] or "缺", item["liveVersion"] or "缺",
                 "已选" if item["bundleSelected"] else "未选",
                 len(item["packageRows"]), item["expectedRowCount"],
                 len(item["activeRows"]), item["expectedRowCount"],
                 "一致" if item["versionMatchesDependency"] is True else
                 ("不一致" if item["versionMatchesDependency"] is False else "无法静态比较")))
        if item["missingRows"]:
            print("    ⚠ 缺组件：%s" % ", ".join(item["missingRows"]))
    print("备份体检：legacy=%d，previous=%d，metadata=%d，journal=%d"
          % (backups["legacyCount"], backups["previousCount"], backups["metadataCount"], backups["journalCount"]))
    if backups["journals"]:
        print("  ⚠ 残留 transaction journal：%s" % backups["journals"])
    if backups["previousWithoutMetadata"]:
        print("  ⚠ previous 缺来源元数据：%s" % backups["previousWithoutMetadata"])
    print("主题索引（%s）：%d/%d 已登记，%d 行"
          % (index_scope_label, topic_index["indexedCount"], topic_index["topicCount"],
             topic_index["indexRowCount"]))
    if topic_index["sectionCount"] != 1:
        print("  ⚠ 主题索引段数量应为 1，当前为 %d" % topic_index["sectionCount"])
    if topic_index["duplicateRows"]:
        print("  ⚠ 重复索引路径：%s" % ", ".join(topic_index["duplicateRows"]))
    if topic_index["duplicateLabels"]:
        print("  ⚠ 重复主题名：%s" % ", ".join(topic_index["duplicateLabels"]))
    if topic_index["unindexed"]:
        print("  ⚠ 未登记 topic：%s" % ", ".join(topic_index["unindexed"]))
    if topic_index["dangling"]:
        print("  ⚠ 索引指向不存在的 topic：%s" % ", ".join(topic_index["dangling"]))
    print("索引关键词列：%d 行 / 共 %d 字节（最长 %d/%d 字节；最多 %d/%d 个）"
          % (keyword_stats["rows"], keyword_stats["totalBytes"],
             keyword_stats["maxBytes"], keyword_stats["limitBytes"],
             keyword_stats["maxItems"], keyword_stats["limitItems"]))
    if keyword_stats["longRows"]:
        print("  ⚠ 关键词列过长：%s" % "、".join(keyword_stats["longRows"]))
    if keyword_stats["tooManyRows"]:
        print("  ⚠ 关键词个数过多（应精简或拆主题）：%s" % "、".join(keyword_stats["tooManyRows"]))
    if keyword_stats["emptyRows"]:
        print("  ⚠ 空关键词行：%s" % "、".join(keyword_stats["emptyRows"]))
    if keyword_content["unreadableTopics"]:
        print("  ⚠ 无法读取索引目标：%s" % "、".join(keyword_content["unreadableTopics"]))
    if keyword_content["missingKeywords"]:
        print("  ⚠ 关键词未在目标正文命中：")
        for label, missing in sorted(keyword_content["missingKeywords"].items()):
            print("    %s：%s" % (label, "、".join(missing)))

    hooks_file = os.path.join(os.path.expanduser("~"), ".dsh", "hooks.json")
    hooks_empty = False
    if os.path.isfile(hooks_file):
        try:
            with io.open(hooks_file, "r", encoding="utf-8-sig") as f:
                d = json.load(f)
            hooks_empty = isinstance(d, dict) and not (d.get("hooks") or {})
        except Exception:
            hooks_empty = False
    if hooks_empty:
        print("Stop 钩子桥（hooks.json）：当前文件的 hooks 集合为空")
        print("  ℹ 空配置不证明宿主是否支持该协议；是否需要配置应按当前能力与实际执行痕迹确认。")
    else:
        print("Stop 钩子桥（hooks.json）：%s" % {True: "已声明",
                                                False: "未声明",
                                                None: "配置无法解析"}[hook])
    if not hooks_empty and hook is True and hook_state == "never":
        if ts_state == "today":
            print("  ℹ 找到声明但未找到桥执行标记；原生路线今天有痕迹。"
                  "这不足以判断桥协议是否受支持，请核对当前宿主能力与接线，不沿用历史弃用状态。")
        else:
            print("  ⚠ 声明了但找不到执行痕迹，且原生路线也不在工作：可能要兜底就得先确认宿主真有能力，"
                  "或安装配套插件 dsh-agent-auto-memory。")
    elif hook is True and hook_state == "stale":
        print("  ⚠ 有执行痕迹但不是今天：%s。" % hook_note)
    elif hook_state == "today":
        print("  执行痕迹：%s" % hook_note)

    if dups:
        print("疑似重复：")
        for a, b, s in dups[:5]:
            print("  %.2f  「%s」 ≈ 「%s」" % (s, a, b))
    else:
        print("疑似重复：无")

    if sections:
        print("最大段落（下沉候选）：")
        for title, n in sections[:args.top]:
            print("  %6d B  %s" % (n, title))
    if size > budget * 0.8:
        print("\n建议：把最大那块整体搬到 topics/<主题>.md，根文件只留一行指针；"
              "搬运不是重写。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
