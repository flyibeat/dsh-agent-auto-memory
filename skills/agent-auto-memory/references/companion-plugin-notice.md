# 首次安装的配套能力提醒（只出现一次，绝不默认安装）

本技能有两块配套能力。它们在**价值上不分主次**，但**性质不同**：一块决定技能好不好用（缺了要不停提权），
一块是额外的第二层能力（缺了只是少一层召回）。两块都归用户决定，都不得默认安装。

## 1. 两块配套能力

| 配套项 | 是什么 | 缺了会怎样 | 分发渠道 |
|---|---|---|---|
| dsh-agent-auto-memory | 本技能的 DSH 配套插件：writer 注册 `write_shared_memory` 与 `write_shared_memory_pair`、project-writer 注册 `write_project_memory`、checkpoint 判断何时检查，background 在后台提取并写入、workspace-grant 按会话授权项目根 | 没有三个写入工具 → 每写一次共享/项目记忆都要过沙箱授权；轮末提醒也没了，容易漏写 | 公开仓库 https://github.com/flyibeat/dsh-agent-auto-memory，安装命令固定正式版 tag #v1.8.0；升级插件正式版号时同步改 install_notice.py 的 COMPANIONS.how，安装前仍须核对目标 profile 与兼容性 |
| dsh-tdai-memory | 第二层记忆：L0 原始对话 / L1 结构化记忆 / L2-L3 场景与画像，注册 `tdai_memory_search`、`tdai_conversation_search` | 少一层「自动捕获 + 按消息召回」，本技能其余能力不受影响 | npm 包名 dsh-tdai-memory；安装前核对当前来源和兼容版本 |

**渠道差异必须照实核对**：公开仓库坐标用于定位固定依赖，不是目标机用户名。安装前读取当前分发说明；只有确认 npm 包可用时才给 npm 装法，仓库装法按对应 README 和目标 profile 执行。

## 1.1 为什么「安装时提醒」落在「安装后首次加载」

技能是 Markdown 加脚本，安装动作（复制目录、`skillhub install`）本身没有可挂的可执行钩子，
装的那一刻没有任何代码会跑。所以提醒落在**安装后的第一次加载**，再用「装机天数」把它约束在
安装当天前后（默认 14 天）。过了新鲜期就当从没提过，不会突然冒出。

## 2. 判定脚本：scripts/install_notice.py（只读）

```bash
python "<技能目录>/scripts/install_notice.py"            # 人读：state + 每个配套项一行
python "<技能目录>/scripts/install_notice.py" --json     # 机器读
python "<技能目录>/scripts/install_notice.py" --plugin dsh-tdai-memory   # 只判一条
python "<技能目录>/scripts/install_notice.py" --profile desktop           # 只看指定 profile
```

整条提醒有一个总态，底下每个配套项还各有自己的态：

| 态 | 含义 | 该做什么 |
|---|---|---|
| pending | 缺这一项、记忆里也没表过态 | 把 notice 里对应的那一条给用户，等回答 |
| installed | 某个 profile 里已经有它 | 这一项一个字都不说 |
| decided | 共享记忆里已提过它（装过或明确拒绝） | 这一项一个字都不说 |
| stale | 装机已超过新鲜期（默认 14 天，--fresh-days 可调） | 整条提醒静默 |
| not_applicable | 找不到 $DSH_HOME/profiles，非 DSH 环境 | 静默，别给别的 harness 推 DSH 插件 |
| unknown | 读不到装机时间等异常 | 静默，也别报错打断记忆流程 |

判定顺序：先查指定 profile 的 installed，再查记忆里的 decided；只有仍未决的项才受新鲜期影响变 stale/unknown。总态有 pending 就 pending，全装才 installed。
可覆盖：AMEM_NOTICE_FRESH_DAYS（新鲜期）；脚本退出码**恒为 0**，看 state 不看退出码。

### 为什么没有「已提醒」标记文件

状态设计成「只读推导」：插件装没装、记忆里表没表态、装了多久，优先从获准读取的数据推导。额外标记会引入写权限、并发及清理负担；是否允许写入由当前宿主和权限模式判断，不沿用其他机器的权限测试结果。
唯一需要落盘的「用户已拒绝」直接进记忆（那是真正的偏好，本来就该记）。

## 3. 协议（照做，顺序不能换）

1. **触发**：只在技能加载后的第一次记忆操作前跑一次判定；有 pending 才提醒。
   同一轮对话提醒过一次就不再提；不要每条回答末尾都附这句。
2. **措辞**：用脚本 notice 的原文，不自己加戏，不夸大成「必须装」「不装就不能用」。
3. **等回答**：问完就停，不要一边问一边装。两块可以分开答（只装一条也算答）。
4. **用户同意**：先说清「改哪个 profile、能否 HMR 生效、缺哪些端点得自己填」，备份配置，再执行装法命令；
   装完回读确认：依赖行、`dsh.profile.bundles` 行；writer 装好则工具目录里同时出现 `write_shared_memory` 与 `write_shared_memory_pair`，project-writer 出现 `write_project_memory`。
   配置改动按该项目的配置校验流程走一遍。
5. **用户拒绝或暂缓**：用 write_shared_memory 在共享层记一条用户偏好
   （「不需要 / 暂缓 X 插件（日期）」）；之后 decided 态自动静默，不需要再问第二次。
   **注意这一步的自锁**：用户可能拒绝的正是提供 write_shared_memory 的 writer 插件——那时工具不存在，
   仅在当前宿主允许且目标已获授权时，使用其普通文件编辑能力单次记录；没有获准渠道则说「未能记录这条，
   下次可能还会提醒」，不要假装已记录（否则下次必然重问）。
6. **用户没答**（跳过、换话题了）：不写任何状态；下次加载若仍在新鲜期内会再问一次，
   超出新鲜期就永久不再提。

## 4. 常见偏差（都算违规）

- **每次加载都提醒**：把 pending 当成「每次都 pending」。判定要先看 state。
- **默认替用户装**：两块都会改运行配置（tdai 还会拉起模型调用），属于「改配置 + 可能花钱」，必须用户点头。
- **未经核实就给安装命令**：渠道与版本必须按当前公开分发说明确认，不把历史查询结果当成永久事实。
- **把自有插件当默认项装上**：它虽然更关键，也只是「更好用」，不是前置条件。
- **把插件说成必需**：两块都不装仍可按宿主获准能力使用技能；缺少的工具、权限与召回能力须如实说明。
- **为了记住「提醒过」而在技能目录里建文件**：技能目录只放技能本体与安装元数据，不存运行状态。
- **在非 DSH 环境推 DSH 插件**：not_applicable 就是给这种情况的。
- **拒绝后没把偏好写进去**：拒绝的恰好是 writer 插件时最容易发生 → 提醒会一次次重来 → 用 `edit` 兜底写入，别假装已记录。
- **把「只提醒一次」理解成终生一次**：实际是「一个新鲜期内每个会话最多一次 + 拒绝即永久静默」；超过新鲜期自动消失。

## 5. 文案以脚本输出为准

改文案就改 install_notice.py 里的 COMPANIONS 与 build_notice()，不要在本文件维护第二份（两份必然漂移）。
想预览：python install_notice.py --force-notice。
