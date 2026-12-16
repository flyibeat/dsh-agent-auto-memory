# -*- coding: utf-8 -*-
"""Parse and validate memory topic indexes shared by append/audit scripts."""
import json
from pathlib import Path
import re

H2_RE = re.compile(r"^#{1,2}[ \t]+", re.M)
INDEX_HEADING_RE = re.compile(
    r"^##\s+(?:\d+(?:\.\d+)*[.、]?\s*)?主题索引(?:[（(][^\n]*[）)])?\s*$",
    re.M,
)
INDEX_ROW_RE = re.compile(r'^\|\s*([^|]+?)\s*\|\s*(`?)([^`|]+?)\2\s*\|\s*([^|]*?)\s*\|\s*$')
LEGACY_LINK = re.compile(r'^- \*\*(.+?)\*\*\s*→\s*`([^`]+)`(?:（(.*)）)?\s*$')
TOPIC_LINK = re.compile(r'^- `([^`]+)`(?:\s+—\s+(.+?))?\s*$')
SAFE_PATH = re.compile(r'^(?:~/\.agents/|\.agents/)?topics/[^/`<>:\x00-\x1f|?*"]+\.md$')
KEYWORD_MAX_BYTES = 400
KEYWORD_MAX_ITEMS = 10
KEYWORD_RECOMMENDED_MIN = 5
KEYWORD_SPLIT_RE = re.compile(r"[、,，]")


def index_sections(text):
    # Match structural headings only, never samples in fences or comments.
    visible = []
    fence, comment = '', False
    for raw in text.splitlines(keepends=True):
        line = raw.rstrip('\r\n')
        mark = re.match(r'^ {0,3}(`{3,}|~{3,})(.*)$', line)
        hidden = bool(fence or comment or mark or '<!--' in line)
        if fence:
            if mark and mark[1][0] == fence[0] and len(mark[1]) >= len(fence) and not mark[2].strip():
                fence = ''
        elif comment:
            comment = '-->' not in line
        elif mark:
            fence = mark[1]
        else:
            comment = '<!--' in re.sub(r'<!--.*?-->', '', line)
        visible.append(' ' * len(line) + raw[len(line):] if hidden else raw)
    if fence or comment:
        raise ValueError('未闭合的注释或代码块，不能确定索引边界')
    masked = ''.join(visible)
    out = []
    for match in INDEX_HEADING_RE.finditer(masked):
        start = masked.find('\n', match.start()) + 1 or len(masked)
        following = H2_RE.search(masked, start)
        end = following.start() if following else len(masked)
        out.append((match.start(), start, end, masked[start:end]))
    return out


def split_keywords(value):
    return [item.strip() for item in KEYWORD_SPLIT_RE.split(value or "") if item.strip()]


def normalize_keywords(value):
    seen = set()
    out = []
    for item in split_keywords(value):
        key = item.casefold()
        if key not in seen:
            seen.add(key)
            out.append(item)
    return "、".join(out), out


def search_form(value):
    return re.sub(r"\s+", "", value or "").casefold()


def missing_keywords(value, target_text):
    content = search_form(target_text)
    return [item for item in split_keywords(value) if search_form(item) not in content]


def keywords_from_topic(target_text, limit=8):
    """从 topic 正文逐字抽真检索词：先二级标题（去日期与序号），再加粗短语。

    候选去空白后必须逐字命中正文；剔除反引号、竖线、Markdown 链接、标题序号。
    返回 (normalized, items)，至多 limit 个、总数不超过 KEYWORD_MAX_BYTES。
    """
    body = target_text or ""
    content = search_form(body)
    candidates = []
    for heading in re.findall(r"^##\s+(.+)$", body, re.M):
        h = heading.strip()
        h = re.sub(r"^[（(][一二三四五六七八九十0-9]+[）)]\s*", "", h)
        h = re.sub(r"^[一二三四五六七八九十]+、\s*", "", h)
        h = re.sub(r"[（(]\d{4}-[^）)]*[）)]", "", h)
        h = re.sub(r"[（(][一二三四五六七八九十0-9]+[）)]\s*$", "", h)
        if h.strip():
            candidates.append(h.strip())
    for bold in re.findall(r"\*\*([^*]{2,24})\*\*", body):
        candidates.append(bold.strip())
    items = []
    seen = set()
    for raw in candidates:
        k = re.sub(r"\[([^\]]+)\]\([^)]*\)", r"\1", raw).strip().strip("*").strip()
        if not k or len(k) < 2 or len(k) > 24:
            continue
        if "|" in k or "\x60" in k or "\n" in k or "\r" in k:
            continue
        key = search_form(k)
        if not key or key in seen or key not in content:
            continue
        seen.add(key)
        items.append(k)
        if len(items) >= limit:
            break
    while items and len("、".join(items).encode("utf-8")) > KEYWORD_MAX_BYTES:
        items.pop()
    return "、".join(items), items


def validate_index_cell(value, label):
    text = (value or "").strip()
    if not text:
        raise ValueError("%s不能为空" % label)
    if "|" in text or "\n" in text or "\r" in text:
        raise ValueError("%s不能包含表格分隔符或换行" % label)
    return text


def validate_keywords(value):
    normalized, items = normalize_keywords(value)
    if not items:
        raise ValueError("索引关键词不能为空")
    bad = [item for item in items if "|" in item or "\x60" in item or "\n" in item or "\r" in item]
    if bad:
        raise ValueError("索引关键词含表格破坏符号，禁止写盘：%s" % "、".join(bad))
    size = len(normalized.encode("utf-8"))
    if len(items) > KEYWORD_MAX_ITEMS:
        raise ValueError(
            "索引关键词有 %d 个，超过上限 %d；请精简真检索词或拆分主题"
            % (len(items), KEYWORD_MAX_ITEMS)
        )
    if size > KEYWORD_MAX_BYTES:
        raise ValueError(
            "索引关键词共 %d 字节，超过上限 %d；长解释请留在 topic 正文"
            % (size, KEYWORD_MAX_BYTES)
        )
    return normalized, items, size


def parse_index_rows(text):
    rows = []
    for section, (_, _, _, body) in enumerate(index_sections(text), 1):
        for line in body.splitlines():
            if (m := INDEX_ROW_RE.fullmatch(line)):
                label, path, words = m[1], m[3], m[4]
            elif (m := LEGACY_LINK.fullmatch(line)):
                label, path, words = m[1], m[2], m[3]
            elif (m := TOPIC_LINK.fullmatch(line)):
                label, path, words = topic_basename(m[1])[:-3], m[1], m[2]
            else:
                continue
            path = path.strip().replace('\\', '/').removeprefix('./')
            if not SAFE_PATH.fullmatch(path) or '..' in path:
                continue
            keywords = (words or '').strip()
            rows.append(dict(section=section, label=label.strip(), path=path, keywords=keywords,
                             items=split_keywords(keywords), keywordBytes=len(keywords.encode('utf-8'))))
    return rows


def catalog_rows(text, topics_directory):
    # Merge the full v2 catalog with any new staged links; do not inspect other roots.
    local = Path(topics_directory).parent
    directory = local / '.amem-index'
    rows = parse_index_rows(text)
    if '<!-- amem:index-v2 -->' not in text:
        return rows
    if directory.resolve() != directory.absolute() or not directory.is_dir():
        raise ValueError('完整索引目录不可用')
    page_no = 0
    full = {}
    while True:
        source = directory / ('page-%d.json' % page_no)
        if source.resolve() != source.absolute() or not source.is_file() or source.stat().st_size > 1024 * 1024:
            raise ValueError('索引分册缺失、过大或为链接')
        page = json.loads(source.read_text(encoding='utf-8'))
        if page.get('version') != 2 or page.get('number') != page_no or not isinstance(page.get('more'), bool):
            raise ValueError('索引分册格式错误')
        for entry in page['rows']:
            path = entry['path']
            if not SAFE_PATH.fullmatch(path) or '..' in path:
                raise ValueError('索引路径不合法')
            key = path.removeprefix('~/.agents/').casefold()
            if key in full:
                raise ValueError('完整索引有重复路径')
            kw = '、'.join(entry['items'])
            full[key] = dict(label=entry['label'], path=path, keywords=kw, items=entry['items'],
                             isolated=bool(entry.get('hiddenAt')), keywordBytes=len(kw.encode('utf-8')))
        if not page['more']:
            break
        page_no += 1
    for row in rows:
        full.setdefault(row['path'].removeprefix('~/.agents/').casefold(), row)
    return list(full.values())


def topic_basename(path):
    normalized = (path or "").replace("\\", "/").rstrip("/")
    return normalized.rsplit("/", 1)[-1]


def row_matches_topic(row_path, prefix, filename):
    row = (row_path or "").replace("\\", "/").rstrip("/")
    expected = ((prefix or "") + filename).replace("\\", "/")
    if expected.startswith("./"):
        expected = expected[2:]
    return row == expected or (prefix == 'topics/' and row == '~/.agents/' + expected)


def ensure_index(root_text, heading_text, label, filename, keywords, prefix="topics/"):
    """Add exactly one topic row; prose mentions do not count as an index entry."""
    sections = index_sections(root_text)
    if len(sections) > 1:
        raise ValueError("发现多个“主题索引”段；请先合并，避免把新行写进错误位置")
    for row in parse_index_rows(root_text):
        if row_matches_topic(row["path"], prefix, filename):
            return root_text, False

    label = validate_index_cell(label, "主题名")
    normalized, _items, _size = validate_keywords(keywords or label)
    path = prefix + filename
    if not SAFE_PATH.fullmatch(path) or '..' in path:
        raise ValueError('非法主题路径')
    eol = '\r\n' if '\r\n' in root_text else '\n'
    row = '- `%s` — %s' % (path, '、'.join(_items[:6]))
    if len(row.encode('utf-8')) > KEYWORD_MAX_BYTES:
        raise ValueError('索引行过长')
    if not sections:
        return root_text + eol * 2 + heading_text + eol + eol + row + eol, True
    at = sections[0][1]
    before = root_text[:at]
    return before + ('' if before.endswith('\n') else eol) + row + eol + root_text[at:], True


def keyword_health(text):
    rows = parse_index_rows(text)
    sizes = [(row["label"], row["keywordBytes"]) for row in rows]
    counts = [(row["label"], len(row["items"])) for row in rows]
    return {
        "sectionCount": len(index_sections(text)),
        "rows": len(rows),
        "totalBytes": sum(size for _label, size in sizes),
        "maxBytes": max([size for _label, size in sizes] or [0]),
        "limitBytes": KEYWORD_MAX_BYTES,
        "maxItems": max([count for _label, count in counts] or [0]),
        "limitItems": KEYWORD_MAX_ITEMS,
        "longRows": [label for label, size in sizes if size > KEYWORD_MAX_BYTES],
        "tooManyRows": [label for label, count in counts if count > KEYWORD_MAX_ITEMS],
        "sparseRows": [label for label, count in counts if 0 < count < KEYWORD_RECOMMENDED_MIN],
        "emptyRows": [row["label"] for row in rows if not row["items"]],
    }
