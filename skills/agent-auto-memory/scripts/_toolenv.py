# -*- coding: utf-8 -*-
"""Automatic-memory path and budget resolution without machine-specific literals.

DSH uses two personal layers:
- policy_file(): protected rules under $DSH_HOME (default ~/.dsh/AGENTS.md)
- personal_file(): writable shared memory index under $DSH_AGENTS_HOME
  (default ~/.agents/AGENTS.md), with long-form entries in topics_dir().

Overrides: AMEM_DSH_HOME, AMEM_AGENTS_HOME, AMEM_POLICY_FILE,
AMEM_FILE_ANY, AMEM_PROJECT_ROOT, AMEM_PROJECT_MAX_LEVELS, AMEM_BUDGET_BYTES, AMEM_SCRATCH.
"""
import os
import re
import sys
import tempfile

for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8", errors="replace") if not _stream.isatty() else _stream.reconfigure(errors="replace")
    except Exception:
        pass

TOOLS_DIR = os.path.dirname(os.path.abspath(__file__))
SKILL_DIR = os.path.dirname(TOOLS_DIR)
MEMORY_FILENAME = "AGENTS.md"
PROJECT_MARKERS = (".agents", "AGENTS.md")
DEFAULT_PROJECT_MAX_LEVELS = 3
HARD_CAP_BYTES = 65536
DEFAULT_BUDGET_BYTES = HARD_CAP_BYTES
DEFAULT_TARGET_KB = 30
DEFAULT_LONGDOC_KB = 50
DEFAULT_LONGDOC_ENTRIES = 40
MEM_BUDGET_RE = re.compile(r"mem-budget\b([^\n\r]*)")
MEM_BUDGET_KV_RE = re.compile(r"([A-Za-z][A-Za-z0-9_-]*)\s*=\s*(\d+)")
ANCHOR_HEADING = "## 已沉淀的记忆"
TOPIC_INDEX_HEADING = "## 主题索引"


def home():
    return os.path.expanduser("~")


def _resolved(env_names, fallback):
    for key in env_names:
        value = os.environ.get(key)
        if value and value.strip():
            return os.path.abspath(os.path.expanduser(value.strip()))
    return os.path.abspath(os.path.expanduser(fallback))


def dsh_home():
    return _resolved(("AMEM_DSH_HOME", "DSH_HOME"), os.path.join(home(), ".dsh"))


def agents_home():
    return _resolved(("AMEM_AGENTS_HOME", "DSH_AGENTS_HOME"), os.path.join(home(), ".agents"))


def policy_file():
    explicit = os.environ.get("AMEM_POLICY_FILE")
    return os.path.abspath(os.path.expanduser(explicit)) if explicit and explicit.strip() else os.path.join(dsh_home(), MEMORY_FILENAME)


def personal_file():
    explicit = os.environ.get("AMEM_FILE_ANY")
    return os.path.abspath(os.path.expanduser(explicit)) if explicit and explicit.strip() else os.path.join(agents_home(), MEMORY_FILENAME)


def topics_dir(root=None):
    return os.path.join(os.path.abspath(root) if root else agents_home(), "topics")


def topic_file(name, root=None):
    raw = (name or "").strip()
    if not raw:
        raise SystemExit("--topic 不能为空")
    if not raw.lower().endswith(".md"):
        raw += ".md"
    if os.path.basename(raw) != raw or raw in (".", ".."):
        raise SystemExit("--topic 只接受 topics/ 下的单个 Markdown 文件名，不接受路径：%s" % name)
    return os.path.join(topics_dir(root), raw)


def project_topics_dir(root):
    return os.path.join(os.path.abspath(root), ".agents", "topics")


def project_topic_file(root, name):
    raw = (name or "").strip()
    if not raw:
        raise SystemExit("--topic 不能为空")
    if not raw.lower().endswith(".md"):
        raw += ".md"
    if os.path.basename(raw) != raw or raw in (".", ".."):
        raise SystemExit("--topic 只接受 .agents/topics/ 下的单个 Markdown 文件名，不接受路径：%s" % name)
    return os.path.join(project_topics_dir(root), raw)



def project_max_levels():
    raw = os.environ.get("AMEM_PROJECT_MAX_LEVELS")
    if raw and raw.strip():
        try:
            value = int(raw.strip())
        except ValueError:
            raise SystemExit("AMEM_PROJECT_MAX_LEVELS 必须是非负整数")
        if value < 0:
            raise SystemExit("AMEM_PROJECT_MAX_LEVELS 必须是非负整数")
        return value
    return DEFAULT_PROJECT_MAX_LEVELS


def canonical_path(path):
    return os.path.normcase(os.path.realpath(os.path.abspath(os.path.expanduser(path))))


def same_path(left, right):
    return canonical_path(left) == canonical_path(right)


def _is_link_like(path):
    if os.path.islink(path):
        return True
    isjunction = getattr(os.path, "isjunction", None)
    return bool(isjunction and isjunction(path))


def _has_physical_marker(root, marker):
    path = os.path.join(root, marker)
    return os.path.exists(path) and not _is_link_like(path)


def find_project_root(start=None, markers=PROJECT_MARKERS, max_levels=None):
    start = os.path.abspath(start or os.getcwd())
    current = start
    inspected = []
    limit = project_max_levels() if max_levels is None else max_levels
    for _level in range(limit + 1):
        inspected.append(current)
        if any(_has_physical_marker(current, marker) for marker in markers):
            return current
        parent = os.path.dirname(current)
        if parent == current:
            break
        current = parent
    raise SystemExit(
        "找不到项目根：从 %s 向上 %d 层均无 .agents 或 AGENTS.md；已检查 %s。"
        "请把会话开到项目树内，或设置 AMEM_PROJECT_ROOT。"
        % (start, limit, " | ".join(inspected))
    )


def project_file(start=None):
    explicit = os.environ.get("AMEM_FILE_ANY")
    if explicit and explicit.strip():
        return os.path.abspath(os.path.expanduser(explicit))
    configured = os.environ.get("AMEM_PROJECT_ROOT")
    root = (os.path.abspath(os.path.expanduser(configured.strip()))
            if configured and configured.strip() else find_project_root(start))
    return os.path.join(root, MEMORY_FILENAME)


def _mem_budget_pairs(path=None):
    try:
        with open(path or personal_file(), encoding="utf-8", errors="replace") as fh:
            text = fh.read()
    except OSError:
        return {}
    match = MEM_BUDGET_RE.search(text)
    if not match:
        return {}
    out = {}
    for key, val in MEM_BUDGET_KV_RE.findall(match.group(1)):
        try:
            out[key.lower()] = int(val)
        except (TypeError, ValueError):
            pass
    return out


def declared_int(name, path=None):
    return _mem_budget_pairs(path).get(name.lower())


def declared_kb(name, path=None):
    return _mem_budget_pairs(path).get(name.lower() + "-kb")


def budget_source():
    raw = os.environ.get("AMEM_BUDGET_BYTES")
    if raw and raw.strip():
        try:
            n = int(raw.strip())
            if n > 0:
                return max(n, 1024), "env", False
        except ValueError:
            pass
    kb = declared_kb("root")
    if kb:
        return max(kb * 1024, 1024), "declaration", False
    return DEFAULT_TARGET_KB * 1024, "default", True


def budget_bytes():
    return budget_source()[0]


def suggested_declaration():
    return ("**记忆预算（唯一真源）**：根 AGENTS.md ≤ **%d KB**；单个 topics/*.md ≤ **%d KB 或 %d 条**。"
            "机器可读：mem-budget root-kb=%d longdoc-kb=%d longdoc-entries=%d"
            % (DEFAULT_TARGET_KB, DEFAULT_LONGDOC_KB, DEFAULT_LONGDOC_ENTRIES,
               DEFAULT_TARGET_KB, DEFAULT_LONGDOC_KB, DEFAULT_LONGDOC_ENTRIES))


def longdoc_bytes():
    return max((declared_kb("longdoc") or DEFAULT_LONGDOC_KB) * 1024, 1024)


def longdoc_entries():
    return declared_int("longdoc-entries") or DEFAULT_LONGDOC_ENTRIES


def scratch_dir():
    return os.path.abspath(os.environ.get("AMEM_SCRATCH") or os.path.join(tempfile.gettempdir(), "amem-backup"))


def ensure_scratch():
    os.makedirs(scratch_dir(), exist_ok=True)
    return scratch_dir()


def _require_parent(path, label):
    parent = os.path.dirname(path)
    if not os.path.isdir(parent):
        raise SystemExit("找不到%s目录：%s。请先创建，或设置对应环境变量。" % (label, parent))
    return path


def require_policy():
    return _require_parent(policy_file(), "规则")


def require_personal():
    return _require_parent(personal_file(), "共享记忆")


def require_existing(path):
    if not os.path.isfile(path):
        raise SystemExit("记忆文件不存在：%s" % path)
    return path
