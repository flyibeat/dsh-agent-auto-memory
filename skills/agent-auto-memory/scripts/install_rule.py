#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""安装「首要规矩」到记忆文件（幂等，重复跑不会写第二份）。

用法
----
    # 装到受保护的个人规则文件（DSH: $DSH_HOME/AGENTS.md）
    python install_rule.py --scope personal

    # 装到当前项目的记忆文件（向上找 .git，找不到就用 cwd）
    python install_rule.py --scope project
    python install_rule.py --scope project --root "<项目根>"

    # 指定文件 + 只预演
    python install_rule.py --scope personal --file "~/.dsh/AGENTS.md" --dry-run

行为
----
1. 文件不存在 → 建骨架（标题 + 规则段 + `## 已沉淀的记忆` 锚点）。
2. 文件已存在但没规则 → 把规则段插到最前面的标题之后（**不覆盖已有内容**）。
3. 已经有规则（检测 `amem:rule` 标记）→ 跳过，只报告。
4. 个人规则文件不再承接日常条目；个人级可变记忆写共享 agents 根，项目级仍使用本地锚点。
"""
import argparse
import io
import os
import re
import sys

# --- 输出编码守卫（跨 harness 必需）：Windows 控制台/管道默认 GBK，
# 直接打印 ⚠ / → / ✓ 会抛 UnicodeEncodeError。管道统一 UTF-8，交互终端降级不可编码字符。
for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8", errors="replace") if not _stream.isatty() \
            else _stream.reconfigure(errors="replace")
    except Exception:
        pass


from _atomic_io import (atomic_write_text, backup_previous, file_revision,
                        memory_lock, read_text)
from _toolenv import (ANCHOR_HEADING, TOOLS_DIR, budget_source,
                      ensure_scratch, project_file, require_policy, suggested_declaration)

SKILL_DIR = os.path.dirname(TOOLS_DIR)
TEMPLATE = os.path.join(SKILL_DIR, "references", "rule-template.md")
RULE_MARK = "amem:rule"

TITLE_PERSONAL = "# 个人偏好与全局记忆"
NOTE_PERSONAL = "> 本文件 = 受保护的用户全局规则，对本机所有项目生效并逐次注入；可变记忆写入共享 agents 根。"
TITLE_PROJECT = "# 项目记忆"
NOTE_PROJECT = "> 本文件 = 本项目的指令与记忆，只对本项目树生效并逐次注入。"


def rule_block(scope):
    """从模板里抠出对应 scope 的规则段（含 HTML 标记）。"""
    if not os.path.isfile(TEMPLATE):
        raise SystemExit("找不到规则模板：%s（技能包不完整，请重新获取）" % TEMPLATE)
    text = read_text(TEMPLATE)
    start_tag = "<!-- amem:rule:%s -->" % scope
    i = text.find(start_tag)
    if i < 0:
        raise SystemExit("模板里没有 scope=%s 的规则段" % scope)
    j = text.find("<!-- /amem:rule -->", i)
    if j < 0:
        raise SystemExit("模板里 scope=%s 的规则段没有结束标记" % scope)
    return text[i:j + len("<!-- /amem:rule -->")].strip("\n")


def has_rule(text):
    return RULE_MARK in text


def has_rule_heading(text):
    """文件里是否已有「首要规矩」这类手写规矩段（没有标记也算），避免重复插入。"""
    return re.search(r"^##\s*(?:首要规矩|.*沉淀记忆|.*记忆规矩)[^\n]*$", text, re.M) is not None


def adopt_rule(text, scope):
    """给手写规矩段就地补上标记（正文一个字都不动），使它此后可被幂等识别。"""
    m = re.search(r"^##\s*(?:首要规矩|.*沉淀记忆|.*记忆规矩)[^\n]*$", text, re.M)
    if not m:
        return None
    head, tail = text[:m.start()], text[m.start():]
    nxt = re.search(r"^##\s+", tail[len(m.group(0)):], re.M)
    if nxt:
        cut = len(m.group(0)) + nxt.start()
        body, rest = tail[:cut], tail[cut:]
    else:
        body, rest = tail, ""
    body = body.rstrip()
    return "%s<!-- amem:rule:%s -->\n\n%s\n\n<!-- /amem:rule -->\n\n%s" % (
        head, scope, body, rest.lstrip("\n"))


def has_anchor(text):
    return re.search(r"^##\s*已沉淀的记忆\s*$", text, re.M) is not None


def build_skeleton(scope, rule):
    title = TITLE_PERSONAL if scope == "personal" else TITLE_PROJECT
    note = NOTE_PERSONAL if scope == "personal" else NOTE_PROJECT
    if scope == "personal":
        return "%s\n\n%s\n\n%s\n" % (title, note, rule)
    return "%s\n\n%s\n\n%s\n\n%s\n\n（按主题追加在这里；目前为空，等待第一次任务收尾。）\n" % (
        title, note, rule, ANCHOR_HEADING)


def insert_rule(text, scope, rule):
    """把规则段插到首个一级标题之后；没有标题就放最前面。已有内容一律保留。"""
    lines = text.split("\n")
    idx = 0
    for n, line in enumerate(lines[:40]):
        if line.startswith("# "):
            idx = n + 1
            break
    head = "\n".join(lines[:idx]).strip()
    tail = "\n".join(lines[idx:]).strip()
    parts = [p for p in (head, rule, tail) if p.strip()]
    return "\n\n".join(parts) + "\n"


def drop_old_rule(text):
    text = re.sub(r"<!-- amem:rule(:[a-z]+)? -->.*?<!-- /amem:rule -->\s*", "", text, flags=re.S)
    return re.sub(r"\n{3,}", "\n\n", text)


def ensure_anchor(text):
    if has_anchor(text):
        return text, False
    return (text.rstrip() + "\n\n" + ANCHOR_HEADING + "\n\n"
            "（按主题追加在这里；目前为空，等待第一次任务收尾。）\n"), True


def report(path, size, budget, added, created, anchor_added, adopt_note="",
           suggest_write=False):
    used = (100.0 * size / budget) if budget else 0.0
    print("目标：%s" % path)
    print("状态：%s" % ("新建文件" if created else ("已写入规则" if added else "已有规则，跳过")))
    if adopt_note:
        print("  * %s，此后可幂等识别" % adopt_note)
    if anchor_added:
        print("  + 补上锚点「%s」（append_memory.py 靠它定位落笔处）" % ANCHOR_HEADING)
    print("体积：%d / %d 字节（%.1f%% 预算）" % (size, budget, used))
    if suggest_write:
        print("  ⓘ 这个预算取的是**默认值**：主记忆文件还没有「记忆预算」真源行。"
              "先问用户要不要改数字，用户认了再首次写入这一行：")
        print("    > %s" % suggested_declaration())
        print("    此后本机上下一切体检/追加都只认那一行，不再各自写数字。")
    if used > 80:
        print("  ⚠ 已过 80% 注入预算：把最长主题块搬到 topics/<主题>.md，根文件只留指针。")
    print("下一步：")
    print("  追加记忆：python append_memory.py --scope <personal|project> --title ... --body ...")
    print("  查看现状：python audit_memory.py --scope <personal|project>")


def main():
    ap = argparse.ArgumentParser(description="安装「任务结束沉淀记忆」首要规矩（幂等）")
    ap.add_argument("--scope", choices=["personal", "project"], required=True,
                    help="personal=跨项目生效；project=当前项目树")
    ap.add_argument("--file", default=None, help="直接指定记忆文件（覆盖全部推导）")
    ap.add_argument("--root", default=None, help="project 时的项目根（默认向上最多 3 层找 .agents / AGENTS.md）")
    ap.add_argument("--force", action="store_true", help="已有规则时也重写规则段")
    ap.add_argument("--dry-run", action="store_true", help="只预演，不落盘")
    args = ap.parse_args()

    if args.file:
        path = os.path.abspath(os.path.expanduser(args.file))
    elif args.scope == "personal":
        path = require_policy()
    else:
        path = project_file(start=args.root)

    initial_revision = file_revision(path)
    rule = rule_block(args.scope)
    budget, budget_src, suggest_write = budget_source()
    anchor_added = False

    if not os.path.isfile(path):
        text, created, added = build_skeleton(args.scope, rule), True, True
        adopt_note = ""
    else:
        text, created = read_text(path), False
        if has_rule(text) and not args.force:
            added, adopt_note = False, ""
        elif has_rule_heading(text) and not args.force:
            # 已有手写规矩段：就地打标记接管，正文不动（避免插入第二条首要规矩）
            adopted = adopt_rule(text, args.scope)
            if adopted:
                text, added, adopt_note = adopted, False, "已接管现有手写规矩段（正文未改动）"
            else:
                text, added, adopt_note = insert_rule(text, args.scope, rule), True, ""
        else:
            if has_rule(text):
                text = drop_old_rule(text)
            text, added, adopt_note = insert_rule(text, args.scope, rule), True, ""

    if args.scope == "project":
        text, anchor_was_missing = ensure_anchor(text)
        anchor_added = anchor_was_missing and created
    else:
        anchor_added = False
    size = len(text.encode("utf-8"))

    if args.dry_run:
        report(path, size, budget, added, created, anchor_added, adopt_note,
           suggest_write=suggest_write)
        print("\n[dry-run] 未落盘。")
        return 0

    with memory_lock(path):
        previous = backup_previous(path, ensure_scratch())
        atomic_write_text(path, text, initial_revision)
    report(path, size, budget, added, created, anchor_added, adopt_note,
           suggest_write=suggest_write)
    if previous:
        print("上一版：%s" % previous)
    return 0


if __name__ == "__main__":
    sys.exit(main())
