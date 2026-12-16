#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""Append durable memory with deduplication, locking, backups, and atomic writes.

Personal memory defaults to the shared agent root (DSH: $DSH_AGENTS_HOME or
~/.agents), never the protected harness-policy root. Project topics live under
<project>/.agents/topics. Use --topic NAME for ordinary conclusions; a new
shared or project topic is indexed in its own root automatically.
"""
import argparse
import datetime
import os
import re
import sys

for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8", errors="replace") if not _stream.isatty() else _stream.reconfigure(errors="replace")
    except Exception:
        pass

from _atomic_io import (atomic_write_text, backup_previous, file_revision, memory_lock,
                        read_text, restore_previous)
from _index_io import catalog_rows, row_matches_topic, ensure_index, keywords_from_topic, missing_keywords
from _toolenv import (ANCHOR_HEADING, TOPIC_INDEX_HEADING, budget_source,
                      ensure_scratch, longdoc_bytes, longdoc_entries, personal_file,
                      policy_file, project_file, project_topic_file, require_personal,
                      same_path, topic_file)

ANCHOR_RE = re.compile(r"^##\s*已沉淀的记忆\s*$", re.M)
H2_RE = re.compile(r"^##\s+(.+?)\s*$", re.M)
H3_RE = re.compile(r"^###\s+(.+?)\s*$", re.M)
DUP_THRESHOLD = 0.55
STOP = set("""
的 了 和 是 在 与 及 对 把 被 为 以 于 其 这 那 个 我 你 他 她 它 们
a an the of to in on for and or is are be with by it this that
""".split())


def tokens(value):
    value = value.lower()
    out = set(re.findall(r"[a-z0-9_./\\-]{2,}", value))
    for run in re.findall(r"[\u4e00-\u9fff]+", value):
        if len(run) == 1:
            out.add(run)
        for i in range(len(run) - 1):
            out.add(run[i:i + 2])
    return {item for item in out if item not in STOP}


def similarity(left, right):
    a, b = tokens(left), tokens(right)
    return len(a & b) / float(len(a | b)) if a and b else 0.0


def split_entries(text, heading_re, after=None):
    body = text
    if after is not None:
        match = after.search(text)
        if not match:
            return []
        body = text[match.end():]
    marks = list(heading_re.finditer(body))
    out = []
    for index, mark in enumerate(marks):
        end = marks[index + 1].start() if index + 1 < len(marks) else len(body)
        out.append((mark.group(1), body[mark.end():end]))
    return out


def build_entry(title, body, tags, when, level):
    suffix = ("（%s）" % when) if when and when not in title else ""
    lines = ["%s %s%s" % ("#" * level, title.strip(), suffix)]
    body = (body or "").strip()
    if body:
        lines += [""] + [line.rstrip() for line in body.split("\n")]
    tag_list = [tag.strip() for tag in (tags or "").split(",") if tag.strip()]
    if tag_list:
        lines += ["", "`%s`" % "` `".join(tag_list)]
        lines[-1] = lines[-1].replace("`", "\x60")
    return "\n".join(lines).rstrip() + "\n"


def load_entries(args):
    entries = []
    for raw in args.entry or []:
        parts = [part.strip() for part in raw.split("|||")]
        if parts and parts[0]:
            entries.append((parts[0], parts[1] if len(parts) > 1 else "", parts[2] if len(parts) > 2 else ""))
    if args.stdin:
        chunks = sys.stdin.read().split("\n---\n")
        for chunk in chunks:
            text = chunk.strip()
            if text:
                first, _, rest = text.partition("\n")
                entries.append((first.lstrip("# ").strip(), rest.strip(), ""))
    if args.title:
        entries.append((args.title, args.body or "", args.tags or ""))
    return [(title, body, tags) for title, body, tags in entries if title.strip()]


def insert_after_heading(text, heading_re, blocks):
    match = heading_re.search(text)
    if not match:
        raise RuntimeError("记忆文件缺少追加锚点")
    payload = "\n\n" + "\n\n".join(block.rstrip() for block in blocks) + "\n"
    result = text[:match.end()] + payload + text[match.end():]
    result = re.sub(r"^（按主题追加在这里[^\n]*）\s*$", "", result, flags=re.M)
    return re.sub(r"\n{3,}", "\n\n", result)


def topic_skeleton(label, scope="personal"):
    where = ("个人级跨项目主题长文" if scope == "personal"
             else "项目级主题长文（只对本项目树成立）")
    return ("# %s\n\n> %s；按需定向读取，不参与每轮自动注入。"
            "新增条目使用二级标题，最新在前。\n" % (label, where))


def insert_topic_blocks(text, blocks):
    first_h2 = H2_RE.search(text)
    pos = first_h2.start() if first_h2 else len(text.rstrip())
    head = text[:pos].rstrip()
    tail = text[pos:].lstrip("\n")
    result = head + "\n\n" + "\n\n".join(block.rstrip() for block in blocks) + "\n"
    if tail:
        result += "\n" + tail
    return result


def main():
    parser = argparse.ArgumentParser(description="追加自动记忆（共享/项目主题路由、并发锁、原子写）")
    parser.add_argument("--scope", choices=["personal", "project"], default="personal")
    parser.add_argument("--file")
    parser.add_argument("--root")
    parser.add_argument("--topic", help="主题文件名：personal 落共享根 topics/，project 落项目 .agents/topics/；日常结论优先使用")
    parser.add_argument("--topic-label", help="新主题的索引显示名；默认取文件名")
    parser.add_argument("--keywords", help="新主题索引关键词，逗号/顿号分隔；最多 10 个且不超过 400 字节")
    parser.add_argument("--title")
    parser.add_argument("--body")
    parser.add_argument("--tags")
    parser.add_argument("--entry", action="append")
    parser.add_argument("--stdin", action="store_true")
    parser.add_argument("--when", help="日期后缀，默认今天")
    parser.add_argument("--check", action="store_true", help="兼容别名：只预演；现在默认即预演")
    parser.add_argument("--apply", action="store_true", help="非 DSH/无专用工具时显式允许脚本直写")
    parser.add_argument("--allow-similar", action="store_true")
    args = parser.parse_args()
    if args.apply and args.check:
        raise SystemExit("--apply 与 --check 不能同时使用")
    entries = load_entries(args)
    if not entries:
        raise SystemExit("没有条目可写")
    root_path = (os.path.abspath(os.path.expanduser(args.file)) if args.file else
                 (require_personal() if args.scope == "personal" else project_file(args.root)))
    if args.scope == "project" and same_path(root_path, policy_file()):
        raise SystemExit(
            "解析出的项目根是受保护规则层（%s），它不承接项目记忆。"
            "跨项目结论用 --scope personal --topic，项目结论请把会话开到项目树内或指定 --root。" % root_path)
    if args.topic:
        if args.scope == "personal":
            target = topic_file(args.topic, root=os.path.dirname(root_path))
            index_prefix = "topics/"
        else:
            target = project_topic_file(os.path.dirname(root_path), args.topic)
            index_prefix = ".agents/topics/"
    else:
        target = root_path
        index_prefix = ""
    when = args.when or datetime.date.today().isoformat()
    lock_path = root_path
    with memory_lock(lock_path):
        if args.topic:
            label = args.topic_label or os.path.splitext(os.path.basename(target))[0]
            text = (read_text(target) if os.path.isfile(target)
                    else topic_skeleton(label, args.scope))
            revision = file_revision(target)
            prior = split_entries(text, H2_RE)
            level = 2
        else:
            if not os.path.isfile(target):
                raise SystemExit("记忆文件不存在：%s；先运行 install_rule.py" % target)
            text = read_text(target)
            revision = file_revision(target)
            prior = split_entries(text, H3_RE, ANCHOR_RE)
            level = 3
        planned = []
        for title, body, tags in entries:
            probe = title + "\n" + body
            best, score = "", 0.0
            for old_title, old_body in prior:
                current = max(similarity(probe, old_title + "\n" + old_body), similarity(title, old_title))
                if current > score:
                    best, score = old_title, current
            if score >= DUP_THRESHOLD and not args.allow_similar:
                print("= 跳过（疑似重复 %.2f）：%s ← %s" % (score, title, best))
                continue
            planned.append(build_entry(title, body, tags, when, level))
            prior.append((title, body))
        if not planned:
            print("没有新内容需要写入。")
            return 0
        if args.topic and len(prior) > longdoc_entries():
            print("✗ 主题长文已有 %d 条，超过条目上限 %d；请先合并或拆分主题，未写盘。"
                  % (len(prior), longdoc_entries()))
            return 3
        new_text = insert_topic_blocks(text, planned) if args.topic else insert_after_heading(text, ANCHOR_RE, planned)
        budget, source, suggest = budget_source()
        size = len(new_text.encode("utf-8"))
        limit = budget if not args.topic else longdoc_bytes()
        if size > limit:
            print("✗ %s超预算，未写盘。" % ("主题长文" if args.topic else "根记忆"))
            return 3
        root_new, index_changed, root_revision = None, False, None
        if args.topic:
            if not os.path.isfile(root_path):
                raise SystemExit("记忆根不存在：%s" % root_path)
            root_text = read_text(root_path)
            root_revision = file_revision(root_path)
            existing = next((r for r in catalog_rows(root_text, os.path.dirname(target))
                             if row_matches_topic(r['path'], index_prefix, os.path.basename(target))), None)
            if existing and existing.get('isolated'):
                raise SystemExit('主题已隔离，须先恢复再追加。')
            supplied = args.keywords or args.tags
            if supplied:
                index_keywords = supplied
            else:
                index_keywords, _picked = keywords_from_topic(new_text)
                if not index_keywords:
                    index_keywords = label
            try:
                if existing:
                    root_new, index_changed = root_text, False
                else:
                    root_new, index_changed = ensure_index(
                        root_text, TOPIC_INDEX_HEADING, label, os.path.basename(target),
                        index_keywords, prefix=index_prefix)
            except ValueError as exc:
                raise SystemExit(str(exc))
            if index_changed:
                missing = missing_keywords(index_keywords, new_text)
                if missing:
                    print("✗ 索引关键词未在目标 topic 正文逐字命中：%s；未写盘。"
                          % "、".join(missing))
                    return 3
            if index_changed and len(root_new.encode("utf-8")) > budget:
                print("✗ 补索引后根记忆将超预算（%d > %d 字节），未写盘。"
                      % (len(root_new.encode("utf-8")), budget))
                return 3
        print("目标：%s" % target)
        print("体积：%d → %d 字节" % (len(text.encode("utf-8")), size))
        if not args.apply or args.check:
            print("[check] 未写盘%s；非 DSH/无专用工具时确认后加 --apply" % ("；将同步补主题索引" if index_changed else ""))
            return 0
        scratch = ensure_scratch()
        target_existed = os.path.isfile(target)
        target_backup = backup_previous(target, scratch)
        root_backup = (backup_previous(root_path, scratch)
                       if index_changed and root_path != target else None)
        backups = [item for item in (target_backup, root_backup) if item]
        atomic_write_text(target, new_text, revision)
        try:
            if index_changed:
                atomic_write_text(root_path, root_new, root_revision)
        except Exception:
            if target_existed:
                restore_previous(target, target_backup)
            else:
                try:
                    os.unlink(target)
                except FileNotFoundError:
                    pass
            raise
        print("已写入（原子替换；每目标仅保留上一版）。")
        for item in backups:
            print("上一版：%s" % item)
        if suggest:
            print("ⓘ 共享记忆根缺预算真源行：%s" % source)
    return 0


if __name__ == "__main__":
    sys.exit(main())
