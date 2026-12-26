#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""首次安装后的「配套能力」提醒判定（只读：不写任何文件）。

本技能有两块配套能力，都**不是**前置条件，都归用户决定装不装：

1. dsh-agent-auto-memory（本技能的 DSH 配套插件）——注册 write_shared_memory /
   write_shared_memory_pair / write_project_memory 三个零提权写记忆工具、轮末提醒、按会话授权项目根。
   缺了的表现：每写一次共享/项目记忆都要过沙箱授权，轮末也容易漏写。
2. dsh-tdai-memory（可选）——对话自动捕获与结构化提取（L0-L3）、按消息召回。

为什么不做「已提醒」标记文件
----------------------------
DSH 的 workspace-write 下，$DSH_HOME 属工作区外，子进程写它要么每次提权、
要么根本写不进去。所以状态一律**读出来**，不落盘。每个配套项各自判定：

  - installed       某个 profile 里已有该插件；
  - decided         共享记忆里已提过它（装过或明确拒绝都算表过态）；
  - pending         缺它、也没表过态 → 需要提醒；
  - stale           装机已超新鲜期（整条提醒默认 14 天后自然消失）；
  - not_applicable  找不到 $DSH_HOME/profiles，不是 DSH 环境，不推 DSH 插件；
  - unknown         读不到装机时间等异常，静默。

判定全部只读
------------
1. $DSH_HOME/profiles/<name>/package.json 的 dependencies 与 dsh.profile.bundles；
2. 同目录 cordis.patch.yml 里的「name: <插件>」行；
3. 共享记忆根 AGENTS.md 与 topics/*.md 里是否出现过插件名；
4. 装机时间：.skillhub/metadata.json 的 installedAt，缺了退到 SKILL.md 的 mtime。

用法
----
    python install_notice.py                  # 人读：state 行（有 pending 时才附提醒文案）
    python install_notice.py --json           # 机器读
    python install_notice.py --fresh-days 30  # 换新鲜期（默认 14 天）
    python install_notice.py --plugin dsh-tdai-memory            # 只判某一个
    python install_notice.py --plugin a --plugin b --no-memory   # 判多个、不查记忆
    python install_notice.py --force-notice   # 只预览文案，不改变判定

退出码恒为 0（只读诊断，不该打断调用方的记忆流程）；判定看 state 字段。
"""
import argparse
import datetime
import json
import os
import re
import sys
import time

# --- 输出编码守卫（跨 harness 必需）：Windows 控制台/管道默认 GBK，
# 直接打印 ⚠ / → / ✓ 会抛 UnicodeEncodeError。管道统一 UTF-8，交互终端降级不可编码字符。
for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(encoding="utf-8", errors="replace") if not _stream.isatty() \
            else _stream.reconfigure(errors="replace")
    except Exception:
        pass

from _toolenv import SKILL_DIR, dsh_home, personal_file, topics_dir

DEFAULT_FRESH_DAYS = 14
METADATA_REL = os.path.join(".skillhub", "metadata.json")
OWN_PLUGIN = "dsh-agent-auto-memory"
EXTRA_PLUGIN = "dsh-tdai-memory"

# 两条配套项：id 是包名；how 是装法（必须与真实分发渠道一致，别写会失败的命令）。
COMPANIONS = [
    {
        "id": OWN_PLUGIN,
        "label": "本技能的 DSH 配套插件",
        "gives": "注册 write_shared_memory / write_shared_memory_pair / write_project_memory 三个零提权写记忆工具，"
                 "支持轮末后台总结或主会话执行，并提供会话级工作区授权",
        "cost": "缺了会怎样：这些专用写入与提醒能力可能不可用；是否需审批按当前宿主和权限模式确认",
        "how": "dsh plugin --profile {profile} add github:flyibeat/dsh-agent-auto-memory#v1.8.0",
        "note": "先确认兼容性和安装范围。默认后台总结可能单独产生模型费用；可在插件设置的「轮末记忆总结」中切换执行方式。",
    },
    {
        "id": EXTRA_PLUGIN,
        "label": "可选：对话自动沉淀 + 检索召回",
        "gives": "把对话分成 L0 原始记录 / L1 结构化记忆 / L2-L3 场景画像，"
                 "并注册 tdai_memory_search（搜结构化记忆）、tdai_conversation_search（搜原始对话）；"
                 "数据默认落在 ~/.memory-tencentdb/memory-tdai",
        "cost": "要多配一步：需要 OpenAI 兼容的 LLM 端点做提取，再加一个 Embedding 端点（模型 + 维度），"
                "这两项要你自己填；是否即时生效以 Plugin Manager 的 application 字段为准",
        "how": "dsh plugin --profile {profile} add " + EXTRA_PLUGIN,
        "note": "捕获的对话留在本机，提取与 Embedding 请求会发到你配置的端点",
    },
]

STATE_INSTALLED = "installed"
STATE_DECIDED = "decided"
STATE_STALE = "stale"
STATE_NOT_APPLICABLE = "not_applicable"
STATE_PENDING = "pending"
STATE_UNKNOWN = "unknown"


def _iso_epoch(raw):
    """把 ISO 时间（含 Z / 带时区 / 不带时区）转成 epoch 秒；失败返回 None。"""
    text = str(raw or "").strip()
    if not text:
        return None
    if text.endswith("Z"):
        text = text[:-1] + "+00:00"
    try:
        dt = datetime.datetime.fromisoformat(text)
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=datetime.timezone.utc)
    return dt.timestamp()


def install_age_days():
    """返回 (天数, 来源)。来源 = metadata / mtime，都拿不到返回 (None, unknown)。"""
    meta = os.path.join(SKILL_DIR, METADATA_REL)
    try:
        with open(meta, encoding="utf-8") as fh:
            stamp = _iso_epoch(json.load(fh).get("installedAt"))
        if stamp:
            return max((time.time() - stamp) / 86400.0, 0.0), "metadata"
    except (OSError, ValueError, TypeError):
        pass
    skill_md = os.path.join(SKILL_DIR, "SKILL.md")
    try:
        return max((time.time() - os.path.getmtime(skill_md)) / 86400.0, 0.0), "mtime"
    except OSError:
        return None, "unknown"


def profiles_root():
    return os.path.join(dsh_home(), "profiles")


def _read(path):
    try:
        with open(path, encoding="utf-8", errors="replace") as fh:
            return fh.read()
    except OSError:
        return ""


def profile_hits(plugin, profile=None):
    """按指定 profile 或全部 profile 找插件痕迹。"""
    root = profiles_root()
    hits = {}
    if not os.path.isdir(root):
        return hits
    name_re = re.compile(r"^\s*(?:-\s*)?name:\s*[\"']?" + re.escape(plugin) + r"[\"']?\s*$", re.M)
    entries = [profile] if profile else sorted(os.listdir(root))
    for entry in entries:
        pdir = os.path.join(root, entry)
        if not os.path.isdir(pdir):
            continue
        reasons = []
        pkg_file = os.path.join(pdir, "package.json")
        if os.path.isfile(pkg_file):
            try:
                with open(pkg_file, encoding="utf-8") as fh:
                    pkg = json.load(fh)
            except (OSError, ValueError):
                pkg = {}
            for section in ("dependencies", "devDependencies", "optionalDependencies"):
                if isinstance(pkg.get(section), dict) and plugin in pkg[section]:
                    reasons.append("%s.%s" % (section, plugin))
            profile_block = (pkg.get("dsh") or {}).get("profile") or {}
            bundles = profile_block.get("bundles") or []
            if plugin in bundles:
                reasons.append("dsh.profile.bundles")
        if name_re.search(_read(os.path.join(pdir, "cordis.patch.yml"))):
            reasons.append("cordis.patch.yml")
        if reasons:
            hits[entry] = sorted(set(reasons))
    return hits


def _topic_files():
    td = topics_dir()
    try:
        return [os.path.join(td, n) for n in sorted(os.listdir(td))
                if n.lower().endswith(".md") and os.path.isfile(os.path.join(td, n))]
    except OSError:
        return []


def memory_mentions(plugin):
    """共享记忆根 + topics 里有没有提过这个插件（= 记录里已经表过态）。"""
    needle = plugin.lower()
    found = []
    for path in [personal_file()] + _topic_files():
        text = _read(path)
        if text and needle in text.lower():
            found.append(path)
    return found


def guessed_profile(hits_by_plugin):
    for hits in hits_by_plugin:
        if hits:
            return sorted(hits)[0]
    root = profiles_root()
    try:
        names = [n for n in sorted(os.listdir(root)) if os.path.isdir(os.path.join(root, n))]
    except OSError:
        names = []
    return names[0] if names else "<profile>"


def evaluate(companions, fresh_days, use_memory, profile=None):
    """Installed/decided are authoritative; freshness only suppresses unresolved reminders."""
    root = profiles_root()
    if not os.path.isdir(root):
        return STATE_NOT_APPLICABLE, {"reason": "找不到 profiles 目录，不是 DSH 环境，不推 DSH 插件",
                                     "profile": profile, "companions": []}
    if profile and not os.path.isdir(os.path.join(root, profile)):
        return STATE_NOT_APPLICABLE, {"reason": "指定 profile 不存在: %s" % profile,
                                     "profile": profile, "companions": []}

    age, source = install_age_days()
    base = {"ageDays": None if age is None else round(age, 1), "source": source,
            "freshDays": fresh_days, "profile": profile}
    per = []
    hits_all = []
    for comp in companions:
        hits = profile_hits(comp["id"], profile)
        hits_all.append(hits)
        item = {"id": comp["id"], "label": comp["label"], "state": STATE_PENDING}
        if hits:
            item.update(state=STATE_INSTALLED, detail={"profiles": hits})
        elif use_memory:
            mentioned = memory_mentions(comp["id"])
            if mentioned:
                item.update(state=STATE_DECIDED, detail={"memory": mentioned})
        per.append(item)

    unresolved = [item for item in per if item["state"] == STATE_PENDING]
    if unresolved:
        if age is None:
            for item in unresolved:
                item["state"] = STATE_UNKNOWN
            base["reason"] = "读不到装机时间；已安装/已表态项仍按实况报告，未决项静默"
        elif age > fresh_days:
            for item in unresolved:
                item["state"] = STATE_STALE
            base["reason"] = "未决项已超过新鲜期，不再提醒"

    base["profile"] = profile or guessed_profile(hits_all)
    base["profilesChecked"] = [profile] if profile else sorted({p for hits in hits_all for p in hits})
    base["companions"] = per
    states = [item["state"] for item in per]
    if STATE_PENDING in states:
        return STATE_PENDING, base
    if STATE_UNKNOWN in states:
        return STATE_UNKNOWN, base
    if STATE_STALE in states:
        return STATE_STALE, base
    return (STATE_INSTALLED if all(state == STATE_INSTALLED for state in states) else STATE_DECIDED), base


def build_notice(pending, profile, fresh_days):
    lines = ["【首次安装提示 · 可跳过】这套自动记忆有两块配套能力，缺哪块都能单独决定装不装："]
    for idx, comp in enumerate(pending, 1):
        lines.append("%d) %s（%s）" % (idx, comp["id"], comp["label"]))
        lines.append("   - 它给什么：%s" % comp["gives"])
        lines.append("   - %s" % comp["cost"])
        lines.append("   - 装法：%s" % comp["how"].format(profile=profile))
        if comp.get("note"):
            lines.append("     %s" % comp["note"])
    lines.append("")
    lines.append("要装哪些？只装其中一条、都装、都不装都行——你说一句我就照办（装前先备份 profile 配置、装完回读确认）；")
    lines.append("不装的我会记一条偏好，之后不再提。（这条提示只在刚装上本技能的 %d 天内出现一次。）" % int(fresh_days))
    return "\n".join(lines)


def main(argv=None):
    parser = argparse.ArgumentParser(description="首次安装后的配套能力提醒判定（只读）")
    parser.add_argument("--plugin", action="append", default=None,
                        help="只判指定插件（可重复）；默认判本技能的两条配套项")
    parser.add_argument("--profile", default=None, help="只判断指定 DSH profile，不让其它 profile 遮住缺失状态")
    parser.add_argument("--fresh-days", type=float,
                        default=float(os.environ.get("AMEM_NOTICE_FRESH_DAYS") or DEFAULT_FRESH_DAYS),
                        help="装机多少天内算「刚安装」，默认 %d" % DEFAULT_FRESH_DAYS)
    parser.add_argument("--no-memory", action="store_true", help="不查记忆里的表态记录")
    parser.add_argument("--json", action="store_true", help="输出 JSON")
    parser.add_argument("--force-notice", action="store_true", help="只预览提醒文案，不改判定")
    args = parser.parse_args(argv)

    by_id = {c["id"]: c for c in COMPANIONS}
    if args.plugin:
        companions = []
        for pid in args.plugin:
            companions.append(by_id.get(pid) or {"id": pid, "label": "指定插件", "gives": "（未登记说明）",
                                                 "cost": "（未登记说明）", "how": "dsh plugin --profile {profile} add " + pid,
                                                 "note": ""})
    else:
        companions = list(COMPANIONS)

    try:
        state, detail = evaluate(companions, args.fresh_days, not args.no_memory, args.profile)
    except Exception as exc:  # noqa: BLE001 - 诊断脚本不许把调用方带崩
        state, detail = STATE_UNKNOWN, {"reason": "%s: %s" % (type(exc).__name__, exc)}

    pending = [c for c in companions if (detail.get("companions") and
               [i for i in detail["companions"] if i["id"] == c["id"] and i["state"] == STATE_PENDING])]
    if args.force_notice and not pending:
        pending = list(companions)
    notice = build_notice(pending, detail.get("profile") or guessed_profile([]), args.fresh_days) if pending else ""

    payload = {"state": state, "skillDir": SKILL_DIR, "freshDays": args.fresh_days, "detail": detail}
    if notice:
        payload["notice"] = notice
        payload["guidance"] = ("把 notice 原文交给用户并等回答，逐个配套项听他的（可以只装一条）；"
                               "同意才装（先备份 profile 配置、装完回读确认）；拒绝或暂缓时，专用写入工具可用则使用，"
                               "否则仅走当前宿主获准的记忆渠道。无获准渠道要明确未记录；不得默认安装或绕过拒绝。")
    if args.json:
        print(json.dumps(payload, ensure_ascii=False, indent=2))
        return 0

    print("state=%s" % state)
    for item in detail.get("companions") or []:
        print("  %-26s %s" % (item["id"], item["state"]))
    if detail.get("reason"):
        print("detail=%s" % json.dumps({k: v for k, v in detail.items() if k != "companions"}, ensure_ascii=False, sort_keys=True))
    if notice:
        print("")
        print(notice)
    return 0


if __name__ == "__main__":
    sys.exit(main())
