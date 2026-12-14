#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""只读检查记忆与规则文件里的装饰性图标；有命中即非零退出。

用法：
    python check_icons.py
    python check_icons.py --paths 某个.md 某个目录
    python check_icons.py --quiet

判定范围是装饰性表情码位段，不含箭头 U+2190-U+21FF；行内代码与围栏代码块里的符号算引用，跳过；数字后面的星号算数据（如 0★）。
"""
import argparse
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import _toolenv

DECOR_RANGES = (
    (0x2600, 0x27BF),
    (0x2B00, 0x2BFF),
    (0x1F000, 0x1F2FF),
    (0x1F300, 0x1FAFF),
)
SKIP_CHARS = frozenset((0xFE0E, 0xFE0F, 0x200D))


def is_decor(ch):
    cp = ord(ch)
    if cp in SKIP_CHARS:
        return False
    for lo, hi in DECOR_RANGES:
        if lo <= cp <= hi:
            return True
    return False


def strip_code(line):
    out = []
    i = 0
    n = len(line)
    while i < n:
        ch = line[i]
        if ch == "`":
            j = line.find("`", i + 1)
            if j == -1:
                out.append(line[i:])
                break
            i = j + 1
            continue
        out.append(ch)
        i += 1
    return "".join(out)


def scan_file(path):
    hits = []
    try:
        with open(path, "r", encoding="utf-8", newline="") as fh:
            lines = fh.read().splitlines()
    except (OSError, UnicodeDecodeError) as exc:
        return hits, str(exc)
    in_fence = False
    for no, line in enumerate(lines, 1):
        stripped = line.lstrip()
        if stripped.startswith("```") or stripped.startswith("~~~"):
            in_fence = not in_fence
            continue
        if in_fence:
            continue
        body = strip_code(line)
        prev = ""
        for ch in body:
            if ch == "\u2605" and prev.isdigit():
                prev = ch
                continue
            if is_decor(ch):
                hits.append((no, "U+%04X" % ord(ch), line.strip()[:120]))
            prev = ch
    return hits, None


def add_md(out, p):
    if os.path.isdir(p):
        for name in sorted(os.listdir(p)):
            if name.endswith(".md"):
                out.append(os.path.join(p, name))
    elif os.path.isfile(p):
        out.append(p)


def collect_default():
    out = []
    for p in (_toolenv.policy_file(), _toolenv.personal_file()):
        if os.path.isfile(p):
            out.append(p)
    add_md(out, _toolenv.topics_dir())
    root = _toolenv.find_project_root(start=os.getcwd())
    if root:
        add_md(out, os.path.join(root, _toolenv.MEMORY_FILENAME))
        add_md(out, _toolenv.project_topics_dir(root))
    return out


def main():
    ap = argparse.ArgumentParser(description="检查记忆与规则文件里的装饰性图标（只读）")
    ap.add_argument("--paths", nargs="*", default=None, help="要检查的文件或目录；省略则扫默认三层")
    ap.add_argument("--quiet", action="store_true", help="只输出每个文件的命中数量")
    args = ap.parse_args()

    if args.paths:
        targets = []
        for raw in args.paths:
            p = os.path.abspath(os.path.expanduser(raw))
            if not os.path.exists(p):
                print("跳过不存在的路径：%s" % p)
                continue
            add_md(targets, p)
    else:
        targets = collect_default()

    seen = set()
    uniq = []
    for p in targets:
        key = os.path.normcase(os.path.abspath(p))
        if key not in seen:
            seen.add(key)
            uniq.append(p)

    total = 0
    for p in uniq:
        hits, err = scan_file(p)
        if err:
            print("读取失败：%s（%s）" % (p, err))
            continue
        if not hits:
            continue
        total += len(hits)
        if args.quiet:
            print("%s：%d 处" % (p, len(hits)))
        else:
            for no, cp, excerpt in hits:
                print("%s:%d  %s  %s" % (p, no, cp, excerpt))

    print("检查文件 %d 个，命中 %d 处" % (len(uniq), total))
    if total:
        print("处理办法：装饰删；纯符号结论先改「可用/不可用」；承担语义的符号保留。")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
