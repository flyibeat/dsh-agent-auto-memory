# -*- coding: utf-8 -*-
"""Stop 钩子：一轮即将结束时判断「今天有没有写过记忆」，没写就提示先沉淀。

谁在调它
--------
Claude Code 兼容的钩子桥（DSH 上是 `@deepseek-ai/dsh-hooks-claude-code`），
钩子配置里给 Stop 事件挂一条 command。桥会把一轮的载荷以 JSON 写在 stdin，
按我们写出的 stdout 决定这一轮怎么结束。

跨 harness 说明（可迁移性）
--------------------------
- **只依赖 Bridge 协议，不认任何具体 harness**：stdin 读 JSON、stdout 写
  `{"decision":"block","reason":...}`，这是 Claude Code 钩子的公共约定，
  DSH 的桥与 Claude Code 本身的 `Stop` 都能识别。没装桥的 harness 里它只是不被调用。
- **不写死任何本机路径**：家目录一律 `DSH_HOME` 优先、否则 `用户主目录/.dsh`；
  标记文件放在家目录 `logs/` 下，找不到家目录就直接放行。
- **手抄路径**：任何环境都可以用下面两行验证：
      echo {"tool_name":"read"} | python memory_stop_hook.py
      # 第一行有输出（提示 JSON）说明「今天还没写过」，空输出说明放行

输出约定
--------
- 什么都不输出          → 放行。
- `{"decision":"block"}` → 强制再走一步，`reason` 作为提示交给模型。

判据（宁可少打扰，绝不打断对话）
--------------------------------
1. 今天已经提示过（标记文件日期 = 今天）           → 静默。
2. 载荷里有工具活动痕迹，且今天还没提示过           → 提示一次并刷新标记。
3. 载荷里没有工具活动（纯问答）                    → 静默。
4. 任何异常（家目录缺失、JSON 损坏、写标记失败）    → 静默。

环境变量（变量名故意带 MEMSTOP_ 前缀，避免与别的技能撞车）
----------------------------------------------------------
    MEMSTOP_HOME       记忆文件所在的家目录（默认：DSH_HOME → 用户主目录/.dsh）
    MEMSTOP_DRY       设为 1 时只把判断结果写到 stderr，不输出决策（调试用）
    MEMSTOP_REASON    自定义提示语（可选，用于不同语言/口径）
"""
import json
import os
import sys
import time

for _s in (sys.stdout, sys.stderr):
    try:
        _s.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

DEFAULT_REASON = (
    "记忆沉淀检查：今天还没有写过记忆。如果本回合产生了新结论、踩了坑、被用户纠正，"
    "或用户说过「记住」，请先把结论写进记忆文件再结束；确实没有可沉淀的内容，"
    "就回一句「本轮无新记忆」然后正常结束。"
)


def home_dir():
    """记忆家目录：MEMSTOP_HOME → DSH_HOME → 用户主目录/.dsh；都不存在返回 None。"""
    for env in ("MEMSTOP_HOME", "DSH_HOME"):
        v = os.environ.get(env)
        if v and os.path.isdir(v):
            return os.path.abspath(v)
    v = os.path.join(os.path.expanduser("~"), ".dsh")
    return v if os.path.isdir(v) else None


def dry(msg):
    if os.environ.get("MEMSTOP_DRY") == "1":
        sys.stderr.write(str(msg) + "\n")
        sys.stderr.flush()


def main():
    home = home_dir()
    if not home:
        dry("no memory home -> pass")
        return 0

    try:
        payload = json.load(sys.stdin)
    except Exception:
        payload = {}
    if not isinstance(payload, dict):
        payload = {}

    today = time.strftime("%Y-%m-%d")
    marker_dir = os.path.join(home, "logs")
    try:
        os.makedirs(marker_dir, exist_ok=True)
    except OSError:
        dry("cannot create logs dir -> pass")
        return 0
    marker = os.path.join(marker_dir, "memory-stop-last.json")

    last = ""
    try:
        with open(marker, "r", encoding="utf-8") as f:
            last = str((json.load(f) or {}).get("date", ""))
    except Exception:
        last = ""

    dry("payload keys=%s marker_date=%s today=%s" % (sorted(payload.keys()), last or "-", today))

    if last == today:
        return 0

    # 桥能看到的字段有限；"干过活"的近似判据是载荷里出现工具相关键。
    touched = any(k in payload for k in ("tool_name", "tool_input", "tool_response"))
    if not touched:
        dry("no tool activity -> pass")
        return 0

    out = {"decision": "block", "reason": os.environ.get("MEMSTOP_REASON") or DEFAULT_REASON}
    if os.environ.get("MEMSTOP_DRY") == "1":
        dry(json.dumps(out, ensure_ascii=False))
        return 0

    try:
        with open(marker, "w", encoding="utf-8") as f:
            json.dump({"date": today, "at": time.strftime("%Y-%m-%dT%H:%M:%S")}, f)
    except OSError:
        pass

    sys.stdout.write(json.dumps(out, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
