# -*- coding: utf-8 -*-
"""Parse and validate memory topic indexes shared by append/audit scripts."""
import re

H2_RE = re.compile(r"^##\s+", re.M)
INDEX_HEADING_RE = re.compile(
    r"^##\s+(?:\d+(?:\.\d+)*[.、]?\s*)?主题索引(?:[（(][^\n]*[）)])?\s*$",
    re.M,
)
INDEX_ROW_RE = re.compile(
    r"^\|\s*([^|]+?)\s*\|\s*\x60([^\x60]+)\x60\s*\|\s*([^|]*?)\s*\|\s*$",
    re.M,
)
KEYWORD_MAX_BYTES = 400
KEYWORD_MAX_ITEMS = 10
KEYWORD_RECOMMENDED_MIN = 5
KEYWORD_SPLIT_RE = re.compile(r"[、,，]")


def index_sections(text):
    """Return (heading_start, content_start, section_end, content) for every topic-index H2."""
    out = []
    for match in INDEX_HEADING_RE.finditer(text):
        content_start = match.end()
        next_heading = H2_RE.search(text, content_start)
        section_end = next_heading.start() if next_heading else len(text)
        out.append((match.start(), content_start, section_end, text[content_start:section_end]))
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
    sections = index_sections(text)
    for section_no, (_head, _start, _end, body) in enumerate(sections, 1):
        for match in INDEX_ROW_RE.finditer(body):
            keywords = match.group(3).strip()
            rows.append({
                "section": section_no,
                "label": match.group(1).strip(),
                "path": match.group(2).strip(),
                "keywords": keywords,
                "items": split_keywords(keywords),
                "keywordBytes": len(keywords.encode("utf-8")),
            })
    return rows


def topic_basename(path):
    normalized = (path or "").replace("\\", "/").rstrip("/")
    return normalized.rsplit("/", 1)[-1]


def row_matches_topic(row_path, prefix, filename):
    row = (row_path or "").replace("\\", "/").rstrip("/")
    expected = ((prefix or "") + filename).replace("\\", "/")
    if expected.startswith("./"):
        expected = expected[2:]
    return row == expected or row.endswith("/" + expected)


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
    row = "| %s | \x60%s%s\x60 | %s |" % (label, prefix, filename, normalized)

    if not sections:
        addition = ("\n\n%s\n\n| 主题 | 文件 | 关键词 |\n|---|---|---|\n%s\n"
                    % (heading_text, row))
        return root_text.rstrip() + addition, True

    _head, content_start, section_end, section = sections[0]
    if not re.search(r"^\|\s*-{3,}", section, re.M):
        insertion = "\n\n| 主题 | 文件 | 关键词 |\n|---|---|---|\n" + row + "\n"
    else:
        insertion = "\n" + row
    return (root_text[:section_end].rstrip() + insertion + "\n" +
            root_text[section_end:].lstrip("\n")), True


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
