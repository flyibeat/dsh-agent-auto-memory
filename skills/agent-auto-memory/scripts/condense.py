# -*- coding: utf-8 -*-
"""记忆文件预算下沉：把根规则文件里最大的若干节，整块搬到长文层，根里只留一行指针。

用法（路径全部显式传入，脚本不含任何默认工作区路径）：
    python condense.py --root <根规则文件> --topics-dir <长文目录> \
        --plan <下沉计划.json> [--budget-kb 30] [--apply]

不带 --apply 时只预演（打印计划表 + 校验），不动任何文件。
带 --apply 时：备份 → 搬运 → 逐字无损校验 → 重写根文件。

下沉计划 JSON 形如：
[
  {"match": "workbuddy 插件 Windows 直连 120s", "target": "cpa-workbuddy.md",
   "pointer": "workbuddy 120s 超时与流式直连", "keywords": "120s, sharedHTTPClient, GOOS"},
  ...
]
match 用「节标题（去掉 ## 后的那行）包含该子串」判定，必须唯一命中，否则报错退出。

安全闸（与插件 movableRootBlocks 对齐）：只有标题以 [可下沉] 结尾的节才允许搬走；
标题含 固定/勿删/用户偏好/用户明确要求/保护层，或正文含 <!-- / mem-budget 的节一律拒绝，
计划点到受保护节时报错退出，不动任何文件。
"""
import argparse, io, json, os, re, sys
from _atomic_io import atomic_write_text, backup_previous, file_revision, memory_lock
from _toolenv import budget_source, ensure_scratch, agents_home

for _s in (sys.stdout, sys.stderr):
    try:
        _s.reconfigure(encoding='utf-8', errors='replace')
    except Exception:
        pass

HEADING = re.compile(r'^##\s+(.*)$')
POINTER_FMT = '- **{title}** → `{rel}`（{keywords}）'


def read(p):
    with io.open(p, 'r', encoding='utf-8') as f:
        return f.read()


def index_prefix(topics_dir):
    """按作用域推导索引行该写的相对路径前缀。

    插件判定（memory-maintenance.mjs 的 prefixFor）：
      共享作用域 = topics/         （相对 $DSH_AGENTS_HOME）
      项目作用域 = .agents/topics/ （相对项目根）
    不能一律取目录名，否则项目层写成 topics/，指针在项目根里不被识别、主题悬空。
    """
    target = os.path.abspath(topics_dir)
    try:
        shared = os.path.join(os.path.abspath(agents_home()), "topics")
    except Exception:
        shared = None
    if shared and os.path.normcase(target) == os.path.normcase(shared):
        return 'topics/'
    return '.agents/topics/'


PROTECTED_TITLE = re.compile(r'固定|勿删|用户偏好|用户明确要求|保护层')
PROTECTED_BODY = re.compile(r'<!--|mem-budget')
SINK_MARK = '[可下沉]'
SINK_HEADING = '已沉淀的记忆'


def is_sinkable(title, block):
    """与插件 movableRootBlocks 对齐：只有显式授权的节才允许下沉。"""
    if PROTECTED_TITLE.search(title):
        return False, '标题含保护词'
    if PROTECTED_BODY.search(block):
        return False, '正文含 <!-- 或 mem-budget'
    if title.rstrip().endswith(SINK_MARK):
        return True, '显式 [可下沉]'
    return False, '未标注 [可下沉]'


def split_sections(text):
    """切成 (preamble, [(title, block_text)])；block_text 含标题行到下一个 ## 前。"""
    lines = text.split('\n')
    starts = [i for i, l in enumerate(lines) if HEADING.match(l)]
    if not starts:
        return text, []
    preamble = '\n'.join(lines[:starts[0]])
    secs = []
    for k, s in enumerate(starts):
        e = starts[k + 1] if k + 1 < len(starts) else len(lines)
        title = HEADING.match(lines[s]).group(1).strip()
        secs.append((title, '\n'.join(lines[s:e]).rstrip('\n')))
    return preamble, secs


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--root', required=True)
    ap.add_argument('--topics-dir', required=True)
    ap.add_argument('--plan', required=True)
    ap.add_argument('--budget-kb', type=int, default=None,
                    help='覆盖预算（KB）。省略时走 _toolenv.budget_source() 的真源解析')
    ap.add_argument('--apply', action='store_true')
    args = ap.parse_args()

    if not os.path.isfile(args.root):
        sys.exit('根文件不存在：%s' % args.root)
    if not os.path.isdir(args.topics_dir):
        sys.exit('长文目录不存在：%s' % args.topics_dir)

    text = read(args.root)
    size = len(text.encode('utf-8'))
    if args.budget_kb is None:
        budget, budget_where, budget_is_default = budget_source()
    else:
        budget, budget_where, budget_is_default = args.budget_kb * 1024, 'cli', False
    if budget_is_default:
        print('⚠ 预算取自脚本兜底常量（未读到真源行）；建议先确认 $DSH_AGENTS_HOME/AGENTS.md 的「记忆预算」行')
    print('根文件：%s' % args.root)
    print('体积：%d / %d 字节（%.1f%%），预算来源=%s' % (size, budget, 100.0 * size / budget, budget_where))

    plan = json.load(io.open(args.plan, 'r', encoding='utf-8'))
    preamble, secs = split_sections(text)

    moves, errors = [], []
    for item in plan:
        hits = [s for s in secs if item['match'] in s[0]]
        if len(hits) != 1:
            errors.append('match=%r 命中 %d 节（需恰好 1 节）' % (item['match'], len(hits)))
            continue
        title, block = hits[0]
        ok, why = is_sinkable(title, block)
        if not ok:
            errors.append("match=%r 指向受保护小节（%s）：%s" % (item['match'], why, title[:40]))
            continue
        moves.append({'title': title, 'block': block,
                      'target': item['target'],
                      'pointer': item.get('pointer') or title,
                      'keywords': item.get('keywords', '')})

    if errors:
        for e in errors:
            print('  ✗ %s' % e)
        sys.exit('下沉计划有误，未做任何改动')

    saved = sum(len(m['block'].encode('utf-8')) for m in moves)
    est = size - saved + sum(len(('## ' + m['pointer'] + '\n').encode('utf-8')) for m in moves)
    print('计划：搬走 %d 节 / %d 字节，预计剩余 ≈ %d 字节（%.1f%%）'
          % (len(moves), saved, est, 100.0 * est / budget))
    print()
    for m in moves:
        print('  %6d B  %-50s → topics/%s' % (len(m['block'].encode('utf-8')), m['title'][:48], m['target']))
    print()

    if not args.apply:
        print('（预演模式，未改动任何文件；确认后加 --apply）')
        return

    scratch = ensure_scratch()

    # 1) 搬运：整块追加到目标长文文件（原文逐字，不改写）；已存在则跳过（可重跑）
    for m in moves:
        dst = os.path.join(args.topics_dir, m['target'])
        head = ''
        if not os.path.isfile(dst):
            head = '# %s\n\n> 由记忆预算下沉生成；原文逐字搬运，未改写。\n\n' % m['target'][:-3]
        with memory_lock(dst):
            prev = read(dst) if os.path.isfile(dst) else ''
            if prev and m['block'].rstrip('\n') in prev:
                print('  已存在，跳过 → %s' % dst)
                continue
            body = (prev.rstrip('\n') + '\n\n' if prev else head) + m['block'] + '\n'
            if not prev:
                body = head + m['block'] + '\n'
            rev = file_revision(dst)
            previous = backup_previous(dst, scratch)
            atomic_write_text(dst, body, rev)
            if previous:
                print('  上一版 -> %s' % previous)
        print('  追加 -> %s（%d 字节）' % (dst, len(m['block'].encode('utf-8'))))

    # 2) 逐字无损校验：搬走的每一行都得在目标文件里找到
    bad = []
    for m in moves:
        dst = os.path.join(args.topics_dir, m['target'])
        got = set(read(dst).split('\n'))
        for ln in m['block'].split('\n'):
            if ln.strip() and ln not in got:
                bad.append((m['target'], ln[:60]))
    if bad:
        print('\n✗ 无损校验失败 %d 行：' % len(bad))
        for t, ln in bad[:10]:
            print('   %s | %s' % (t, ln))
        print('根文件未改动；已写入的主题副本保留，重跑会判重')
        sys.exit(1)
    print('✓ 无损校验通过：%d 节全部逐字存在于目标文件' % len(moves))

    # 3) 重写根文件：被搬走的节换成一行指针
    title_to_move = {m['title']: m for m in moves}
    out = [preamble]
    for title, block in secs:
        if title in title_to_move:
            m = title_to_move[title]
            tw = m['target'][:-3]
            out.append(POINTER_FMT.format(
                title=m['pointer'],
                rel='%s%s' % (index_prefix(args.topics_dir), m['target']),
                keywords=m['keywords'] or tw))
        else:
            out.append(block)
    new_text = '\n\n'.join(x for x in out if x.strip()) + '\n'
    with memory_lock(args.root):
        current = read(args.root)
        if current != text:
            sys.exit('根文件在下沉期间被其他进程修改；主题副本已保留，根文件未覆盖，请重新规划')
        bak = backup_previous(args.root, scratch)
        atomic_write_text(args.root, new_text, file_revision(args.root))
        if bak:
            print('根文件上一版：%s' % bak)

    after = len(new_text.encode('utf-8'))
    print('根文件：%d → %d 字节（%.1f%% 预算）' % (size, after, 100.0 * after / budget))
    if after > budget:
        print('⚠ 仍超预算，建议再跑一轮（增大 --top 或补计划）')


if __name__ == '__main__':
    main()
