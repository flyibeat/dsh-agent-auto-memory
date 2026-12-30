# dsh-agent-auto-memory

DeepSeek Harness（DSH）的自动记忆基础设施插件，配套使用本仓库的 [agent-auto-memory（自动记忆技能）](skills/agent-auto-memory/)。

## 分工

- **Skill：agent-auto-memory** —— 告诉 Agent 什么值得记、跨项目/项目级怎么分流、怎样判重、维护索引与控制预算。
- **插件：dsh-agent-auto-memory** —— 判断何时需要检查，按所选方式处理，并提供带版本保护的共享与项目记忆写入。

## 选择轮末记忆总结方式

在 **插件 → Agent 自动记忆 → 轮末记忆总结 → 执行方式** 选择。也可从「轮末检查」组件打开同一设置。自动保存，下次检查生效；无需手改配置。

- **后台执行（默认）**：回复结束后单独调用提取模型，可能产生费用。不会往主聊天插入检查指令。写入结果可在会话侧栏「记忆写入」查看。
- **主会话执行（插入检查指令）**：保留前端注入方式。需要检查时，主会话会收到「记忆沉淀检查」提示并处理。

**1.9.0**：后台提取可复用独立会话 ID，优化重复输入前缀，在会话面板和插件详情显示输入缓存命中率。无需额外插件，不强制上游缓存参数。

**升级到 1.8**：未指定执行方式的设备将使用后台执行，明确设置过的选择不变。后台写入后的下一轮通知单独控制，默认关闭，已明确开启的设置保留。后台组件不可用时，后台检查暂停并提示原因，不会改在聊天里插入检查指令。

### 还有哪些设置？

| 位置 | 可调整的功能 |
|---|---|
| 检查条件与频率 | 按工作变化、工作变化或关键词、仅处理写入异常；常规间隔、触发词、检测命令直写 |
| 后台提取与用量限制 | 仅预演、超时、独立后台会话 ID、单块长度、每次块数与每块条数。预演仍可能收费，不写记忆、不推进检查进度。 |
| 记忆整理与索引 | 自动整理、根索引常驻主题数、冷主题隔离天数（0 关闭）。预演时不整理。 |
| 记录与诊断 | 检查标记历史、去重上限、工作区授权日志 |
| 记忆提取模型 | 模型、思考强度和失败时回退到会话模型；仅后台使用 |

选择项更改后自动保存；数字和触发词编辑完点击「保存」，或点「恢复默认」。切换检查策略与自定义触发词可能重新载入检查组件。组件启停仍由宿主组件列表控制。路径、目录白名单、放宽根目录授权及自定义提示词等部署策略不通过此页修改。

## 目录用途

仓库内各目录与文件的分工：

| 路径 | 用途 |
|---|---|
| `index.js` | `exports` 的 `./full` 入口：一次挂载 checkpoint、writer、background 三项能力（不是六个插件行各自的入口） |
| `root-entry.js`、`*-entry.js` | `cordis.patch.yml` 六个插件行的入口：root（空聚合行）、checkpoint、writer、project-writer、background、workspace-grant |
| `cordis.patch.yml` | bundle 声明：向宿主插入上面六个插件行 |
| `checkpoint.mjs`、`memory-scope.mjs` | 轮末检查与主会话身份校验（子智能体拒绝写入） |
| `memory-tool.mjs` | 注册 `write_shared_memory`、`write_shared_memory_pair`、`search_memory_topics`、`manage_memory_topic` |
| `memory-store.mjs`、`atomic-memory-store.mjs`、`memory-transaction.mjs` | 共享记忆存储：路径校验、revision 校验、原子替换、单版备份与成对事务恢复 |
| `project-memory-tool.mjs`、`project-memory-store.mjs` | `write_project_memory`：按会话工作区向上找项目根，写项目 `AGENTS.md` 与 `.agents/topics/` |
| `workspace-grant.mjs`、`workspace-grant-entry.js` | 按会话把项目根登记为可写根，让文件工具能写父项目 |
| `background.mjs`、`background-entry.js` | 后台提取与写盘、回执队列 |
| `compose.mjs`、`model-policy.mjs`、`settings-state.mjs` | 后台写入的机械合成规则、提取模型选择与回退、回执开关状态 |
| `memory-maintenance.mjs`、`write-queue.mjs`、`rollback-index.mjs` | 预算整理与主题检索、待写队列、索引回滚 |
| `topic-catalog.mjs`、`topic-access.mjs` | 分页目录（热/冷索引）维护与成功读取的热度记录 |
| `writes-projection.mjs`、`writes-route.mjs`、`client.js` | 会话面板投影、已鉴权路由回退、Web 界面客户端 |
| `tool-audit.mjs` | 专用工具写入的审计记录（写入后台日志） |
| `locale/` | 插件行与设置界面的中英文文案（`locale/*.json` 为包元信息，`locale/<组件>/*.json` 为各组件文案） |
| `icon-*.svg` | 插件行在插件管理器里的图标 |
| `skills/agent-auto-memory/` | 配套技能源码：`SKILL.md`（规则）、`references/`（参考分册）、`scripts/`（无专用工具时的 Python 兼容脚本） |
| `test-*.mjs`、`test-skill-index.py` | 开发验证用测试（`npm test` 与手动 `node`/`python` 命令） |
| `.github/workflows/release.yml` | 推送 `v*` 标签时校验版本并构建源码归档、创建 GitHub Release |
| `package.json` | 包名、版本、exports、bundle 声明与 `files` 清单 |
| `node_modules/` | 本地开发依赖，不入库（见 `.gitignore`） |

插件运行时写入的文件（不在仓库内）：

- 共享记忆根 `$DSH_AGENTS_HOME/`（默认 `~/.agents/`）：`AGENTS.md` 为根索引，`topics/` 为主题长文，`.amem-index/` 为插件维护的分页目录（`original.md` 是首次迁移前的原根，`page-N.json` 是可分页增长的索引）。
- 项目记忆根 `<项目根>/`：`AGENTS.md` 与 `.agents/topics/`；项目目录 `.agents/.amem-index/` 同个人 `.amem-index/`。
- `$DSH_HOME/logs/`：`agent-auto-memory-background.jsonl`（后台与工具写盘审计）、`agent-auto-memory-checkpoint-last.json`（最近一次审计事实）、`agent-auto-memory-checkpoint-history.json`（最近 100 条）、`agent-auto-memory-receipts.json`（回执队列）、`agent-auto-memory-workspace-grant.log`（workspace 授权日志）。
- `$DSH_HOME/memory-pending/`：后台提取的进度与待写候选，按会话 ID 摘要命名，不存整段对话。
- `$DSH_HOME/skills/agent-auto-memory/`：按安装说明复制后的配套技能目录（`SKILL.md`、`references/`、`scripts/`）。
- 系统临时目录下的 `amem-backup/<哈希>/`：每个写入目标的上一版备份（`*.previous`）与来源元数据（`*.json`）。

## 一个包，六项独立能力

Bundle 安装六个 Cordis 插件行，可在插件管理器分别启停：

| 行 ID | 能力 | 默认 |
|---|---|---|
| `agent-auto-memory-root` | 包的聚合入口，让整个 bundle 有一个稳定的根行可启停；自身不注册能力 | 开 |
| `agent-auto-memory-checkpoint` | 在 `agent/turn-stopping` 仅主会话按用户轮次间隔检查是否可能漏写记忆，或是否用命令通道直写了记忆文件，按所选方式调度后台或在主会话插入提示 | 开 |
| `agent-auto-memory-writer` | 注册 `write_shared_memory` 与 `write_shared_memory_pair`，只写共享 Agent 记忆根 | 开 |
| `agent-auto-memory-project-writer` | 注册 `write_project_memory`，写会话所属项目的 `AGENTS.md` 与 `.agents/topics/` | 开 |
| `agent-auto-memory-background` | 轮末之后独立跑后台写盘（不占交付路径），并注册会话面板的「记忆写入」投影 `agentAutoMemoryWrites`（附自建路由作回退） | 开 |
| `agent-auto-memory-workspace-grant` | 按会话授权项目根，让文件工具可写项目内其它文件 | 开 |

也可在 profile patch 中按 ID 设置 `disabled: true`，互不影响。

## 轮末检查能力

**仅主会话，常规检查默认每 3 个真实用户轮次最多一次。** 子智能体（普通、分叉、嵌套及恢复）不计数、不检查；普通分叉主会话可用，但不继承父会话倒计时。恢复原会话由宿主会话投影重建进度，不另建计数日志。

| mode | 常规检查信号 | 不等间隔的提醒 |
|---|---|---|
| `strict` | 未检查的状态变更工具信号，累计用户轮次达到 minUserTurns | 明确“记住”、收尾语、命令直写和专用 writer 失败 |
| `trigger-aware` | strict 的工作信号，另加 triggerWords 一般字面信号 | 同左 |
| `manual` | 无常规提醒 | 仅命令直写和专用 writer 失败 |

- 默认 minUserTurns=3，可配置 1–100 的正整数。插件提醒、自动续跑、子智能体消息不计数；一轮中的多条真实用户消息只算一次。
- 成功写入或完成检查回复后重新计数；没有待检查信号，即使轮数达到间隔也不提醒。写入只认 settled 成功，尝试和失败都不能冒充成功。
- 一个目标的成功不能掩盖另一个目标失败；同一目标重试成功才清除该失败。
- 检查轮不递归提醒；同一（会话，轮次）最多提醒一次。取消或中断的检查不视为已完成。
- 原生 tool/call + tool/result 与 PTC tool/ptc-dispatch 走同一事件折叠。依赖宿主 sessionProjections 服务；缺失时不静默退回每轮提醒。
- 降频只管额外兜底，用户明确记忆指令以及有价值的坑、纠正仍应由主会话及时按技能处理。

**命令直写检测看的是「写入目标」，不是「文本里出现过记忆路径」。** 只有解析出的写入目标（`>` / `>>` 的重定向对象、`Set-Content -Path`、`cp`/`mv` 的目的地、`rm`/`mkdir`/`touch` 的操作数、Python `open(path,'w')` 的路径）本身落在记忆路径上才提醒。否则
`echo "见 ~/.agents/topics/x.md" > /dev/null`、`grep foo ~/.agents/topics/a.md > /tmp/o.txt`、
`cp ~/.agents/topics/a.md D:/work/backup.md` 这些都会误报——误报多了提醒就会被忽略，正好抵消检测的意义。解析不出目标时保守放行（宁可多提醒一次，也不漏掉真实直写）。

`$DSH_HOME/logs/agent-auto-memory-checkpoint-last.json` 只保存最后一次审计事实；`agent-auto-memory-checkpoint-history.json` 默认有界保留最后 100 条。会话内去重 key 默认最多 256 个，长会话不会无限增长；两者都不是提醒闸门。

## 安全写入能力

三个专用工具均在执行入口检查 `exec.agent.session.header`：子会话拒绝为 `MEMORY_SUBAGENT_DENIED`，无法核实主会话身份拒绝为 `MEMORY_SESSION_REQUIRED`，在任何文件访问前终止。原生与 PTC 调用适用同一限制，固定项目根不豁免；仅凭 `parentSession` 不能判子会话。普通任务文件写入能力不受本插件封禁，技能规则禁止子智能体换通道写长期记忆。

工具 `write_shared_memory` 只接受：

- `AGENTS.md`
- `topics/<单个安全 Markdown 文件名>.md`

必传完整 UTF-8 内容和 `expectedRevision`（已读取的 SHA-256；**创建新文件时传字面量字符串 `"absent"`，不能省略该参数**——省略、空串、`null` 都会被拒为 `expectedRevision must be absent or a lowercase SHA-256`）。工具拒绝删除、移动、路径穿越、嵌套目录、Windows 保留名、非法字符、超过 1 MiB、符号链接/junction 和 revision 冲突。

更新流程：同目录独占临时文件 → flush/fsync → 再核对 revision 与真实目录 → 把旧内容写入该目标唯一的 previous 槽位及来源元数据 → 原子 rename。每个目标只保留紧邻上一版，不再按时间戳无限累积；不同根和相对路径用哈希隔离。Host 内写入串行排队，同 revision 并发竞争最多一个成功。

共享根按 `$DSH_AGENTS_HOME` 解析，默认 `~/.agents`。根目录必须在安装/迁移时预先创建，工具不会自行创建或扩大权限。

### topic 与索引成对写入

`write_shared_memory_pair` 一次接收一个 `topics/<单个>.md` 和配套的 `AGENTS.md` 完整内容及各自 revision。它先暂存并校验两份文件，再提交 topic 与索引；提交中断会按 transaction journal 恢复到两份旧 revision，避免 topic 已创建而索引缺失。普通单文件更新仍用 `write_shared_memory`。

## 项目记忆写入能力

会话工作区常常是项目的子目录（例如 `项目/撰写/2026-11-08-某题`），此时沙箱可写根只有那个子目录，父项目的 `.agents/topics/` 在可写根之外，普通 `write` 一律 `file access denied`，提权又会走审批。工具 `write_project_memory` 补上这条路：

- 从**会话工作区**（`exec.agent.session.header.cwd`，不是宿主进程 cwd）向上找最近的、含 `.agents` 或 `AGENTS.md` 的目录，**最多上溯 3 层**；找不到就报错并列出查过的目录，不静默回退到共享根。
- 只接受 `AGENTS.md` 与 `.agents/topics/<单个安全 Markdown 文件名>.md`，同样必须带 `expectedRevision`（新建传 `"absent"`），同样使用每目标一个 previous 槽位、来源元数据、原子替换、串行队列与链接拒绝。
- 越界防护：路径逃逸、嵌套目录、Windows 保留名、符号链接/junction、超过 1 MiB、revision 冲突一律拒绝。

可配置（通常不需要）：

```yaml
- id: agent-auto-memory-project-writer
  config:
    enabled: true
    toolName: write_project_memory
    markers: ['.agents', 'AGENTS.md']   # 判定项目根的标记
    maxLevels: 3                        # 最多上溯几层
    projectRoot: D:\\work\\my-project    # 钉死项目根（不自动探测）
    projectRoots: [D:\\work\\my-project] # 允许列表；探测结果不在此列即拒绝
```

### 最小权限 workspace-grant

```yaml
- id: agent-auto-memory-workspace-grant
  config:
    projectRoot: D:\\work\\my-project      # 可选：固定根，只授权其内部会话
    projectRoots: [D:\\work\\my-project] # 可选：自动探测结果允许列表
    extraRoots: []                                # 兼容显式额外根；仍要求 cwd 位于根内
    allowBroadRoots: false                        # 默认拒绝盘符根和用户主目录
```

marker 必须是物理文件/目录，符号链接与 junction 不算项目标记；Windows 路径比较忽略大小写。每个插件实例独立保存 Session grant，`session/disposed` 时立即调用 disposer，恢复/派生会话仍需重新登记。

## 1.7：热目录、冷检索与可逆迁移

根文件只负责常驻提示和高频指针，无需维护表格。以下是两种作用域的写法（各自放在自己的根内）：

```md
## 主题索引
- `topics/网络-解析.md` — DNS、缓存、地址族、超时、重试
- `.agents/topics/构建-排查.md` — 构建、依赖、缓存、离线、回归
```

启用后台组件与自动维护后，首次实际检查或受管维护会识别旧三列表格（路径可不加反引号）、`- **名称** → 路径（词）`（路径用反引号）和新列表。以作用域、规范路径归并，合并历史标签和别名；其他段落、围栏示例不作为登记。根中每项最多展示 6 个词，完整索引仍可搜原词。结构歧义、缺页或版本冲突时停止，避免用热目录覆盖冷库。首次迁移前请备份两份记忆根和各自的主题目录，停用旧版写进程。不要两个版本同时写同一份记忆。

目录随根保存在个人 `.amem-index/`、项目 `.agents/.amem-index/`。`original.md` 保存首次迁移前已有的原根；`page-N.json` 是可分页增长的索引和使用信号。随根与主题一起备份，不能当缓存清空，也不要发布到公共仓库。新目录不在三个外部正文写入工具的路径白名单内。变更使用同一批事务，先提交目录，最后提交根。

- 每个根最多常驻 `hotLimit` 项（默认 48），并受原 `mem-budget` 约束。冷目录不设总条数上限，仍有磁盘、内存、事务大小限制。提取时每个作用域最多选择 24 条，相关冷条目可以优先；不会把所有冷条目发给模型。
- 用 `search_memory_topics` 检索目录：`scope` 取 `personal` 或 `project`，`query` 为检索词。只返回索引信息，不读取正文。结果每页 12 条，`nextOffset` 非空时传入 `offset` 续查。确定的单条查询、可观察的成功读取、显式使用信号提高热度。过滤失败调用和后台维护。未经过这些入口的访问无法可靠统计。按 30 天半衰期衰减，而非永久累计。
- `manage_memory_topic` 接受作用域、检索结果中的完整相对 `path` 与 `action`：`use` 记录确认使用，`pin` 保护，`unpin` 解除手动保护，`restore` 恢复隔离。主索引、规则和偏好等匹配保护词的项目另受保护。
- 冷项有明确使用历史，且上次使用和受管更新都已超过 `isolateDays` 才可自动隔离（默认 180 天，0 关闭）。无记录不推断过期。隔离仅从普通检索和抽取候选移除，不删除正文，也不是访问控制。用 `isolated: true` 单独查，再恢复。
- 回退前停写、处理待写队列和隔离项，先执行 `node rollback-index.mjs personal <共享根> --preview` 或 `node rollback-index.mjs project <项目根> --preview`。项目预算使用原共享根环境。确认数量和字节后改为 `--apply`，从当前完整目录生成旧版表格，保留新主题。隔离未恢复、超预算或结构不明时拒绝写入，不要强行把旧快照盖回去。回退后再换回旧程序。

### 提取与补写

每个主会话的提取进度与待写候选一起原子保存在 `$DSH_HOME/memory-pending/`，文件名是会话 ID 摘要。不存整段对话；候选包含拟写入的记忆正文，应和记忆同级保护。模型有效返回后，先持久化计划与边界，再逐条提交，每次成功都移出队列。后续同会话检查先在本地补写，只有新材料才继续提取。根改变时拒绝跨目录重放，队列损坏则停止。模型本身失败或未能持久化不提前确认。旧审计若没有保存失败候选，无法凭一条错误消息还原正文。

面板区分已写条目、实际文件动作、待补写数量、范围和原因；详情最多列出 12 项，旧记录没有主题时不猜。`extractedThrough` 只表示候选已安全接收，`checkedThrough` 才表示该检查已完成且没有待补写。

## 后台投递与会话面板

把 checkpoint 的 `delivery` 设为 `background` 后，它在 `agent/turn-stopping` 只**调度**，真正的写盘由 background 组件在轮末之后独立跑（读转录 → 调模型 → 写盘），不占交付路径。

在 **插件 → 自动记忆 → 记忆提取模型** 选择 DSH 已配置的供应商和模型，或保留「跟随当前会话模型」。设置只影响当前 profile 的后台检查，不改聊天模型或全局默认值。更改由宿主保存，从下次调度生效。切换模型会同时重置思考强度；没有对应档位时使用模型默认值。模型目录不可用时不会自行清空原选择。

固定模型超时、不可用、限流或返回无效结果时，默认允许将同一块材料和索引交给调度时的会话模型，按其默认档位重试一次。两个供应商可能不同；如不希望跨供应商发送或增加费用，请关闭回退。多块任务回退后，剩余块继续使用会话模型，每次检查最多额外调用一次；同一路由、无可用会话模型、主动取消、读写或整理失败均不触发回退。重试仍失败时不推进失败块。

**检查范围**：通过宿主读取已提交的会话事件，首次从本会话自有历史起点读，之后从已核实的检查进度接到触发轮末。不读普通分叉继承的历史，不向模型发送工具结果。材料过长时按顺序分块，优先保留完整消息，超长单条再按段落、句子或安全字符边界拆开；不丢头尾。每块有效决定和待写内容均持久化后保留提取进度；补写完成前不算整段成功。达到单次块数上限，剩余部分留给后续触发；失败或重载只重查尚未确认的部分，整段确认前不标为检查完成。旧版有可核实的完成记录时，仍从该轮末接续；空材料或无法核实边界不会推进。只有已完成范围的模型判定均明确跳过才显示无需记忆。

| 组件 | 配置项 | 说明 |
|---|---|---|
| checkpoint | `delivery` | `background`（默认，后台提取）／`inline`（在主会话插入检查指令）。后台未运行时不自动改成前台。 |
| checkpoint | `receipt` | `false`（默认）。仅在后台模式显式打开后，下一轮开头通知写入结果。 |
| background | `receipt` | 兼容旧配置：`none` 禁止下一轮通知，`next-turn` 仍须上方通知选项开启。 |
| background | `promptPath` | 抽取提示词路径，默认 `$DSH_HOME/skills/agent-auto-memory/references/background-extract-prompt.md` |
| background | `model` | `{ provider, model }` 固定抽取模型；不填走当前会话模型 |
| background | `reasoningEffort` | 由宿主目录提供的档位 ID，默认留空；跟随会话时仅对支持该档位的模型生效 |
| background | `fallbackToSession` | 默认 `true`；指定模型异常时允许回退，关闭则只用指定模型 |
| background | `stableSessionId` | 默认 `true`；使用独立稳定的后台会话 ID，关闭后不传 `sessionId` |
| background | `modelTimeoutMs` | 单次模型请求超时，默认 90000 毫秒；不包括记忆写盘 |
| background | `maxTranscriptChars` / `maxEntries` | 单块对话材料上限（默认 6000 个 UTF-16 代码单元，含角色和分隔符）与每块候选上限（最多 8 项） |
| background | `maxChunksPerCheck` | 一次触发最多检查多少块，默认 4、最高 8；积压从下一次触发续查。分块可能增加模型调用，不会另起无限补查任务 |
| background | `autoMaintain` | 默认启用；在后台检查时无损整理超预算的可变记忆，设 `false` 可关闭 |
| background | `dryRun` | 只跑抽取与判定，不写记忆，也不推进检查点或执行预算整理 |

### 后台请求标识与输入缓存

后台提取默认从真实主会话 ID 单向派生独立的 `mem-…` 请求标识。相同会话的多轮检查、分块、重启续查和模型回退沿用同一标识；普通分叉使用分叉自己的 ID。它只作为 DSH 的 `sessionId` 参数传递，不创建聊天会话，不把 ID 写进提示词，不改变检查点、回执或待写队列的归属。

不要求安装请求头插件，不自行添加请求头，不强制 `prompt_cache_key`、缓存保留时间或任何供应商选项。适配器和已启用的扩展按各自规则处理。遇到不支持的网关，可在后台设置中关闭「使用独立的后台会话 ID」；下一次调度起省略该字段。不会为了缓存额外发请求。

同一任务各块共用启动提取时读取的规则。输出约束放在可变内容之前；索引仍按本块检索，取最相关的候选，再在各作用域内按文件名稳定排序。会话材料最后发送，只处理尚未确认的增量。相同前缀和稳定标识只提供复用机会；是否命中取决于模型、上游路由和服务端缓存策略。

**查看统计**：会话面板「记忆写入」显示本会话统计；插件详情的「记忆写入记录」第一页显示全部会话统计，展开可按供应商和模型查看。最近请求是最后一条已完成检查记录中的末次模型尝试；累计按保留的审计记录计算，不受页面条数限制。分块与回退按实际请求分别计入，失败前收到的用量也保留。同一请求只取最后一份有效用量快照，不叠加流式重复上报。

- 按 DSH 互斥用量口径，命中率 = 缓存读取 ÷（未缓存输入 + 缓存读取 + 缓存写入）。先汇总 Token 再相除，输出 Token 不进分母。
- 仅在未缓存输入和缓存读取都已报告、输入总量有效时计算，未提供写入量按 0 处理。明确报告读取 0 可显示 0%；缺失读数或零分母显示「未知」。部分适配器会省略零计数；「可计算请求」的覆盖数不足时，该比率只能代表已报告样本。
- 新增的用量字段只保留上述三个输入计数及输出计数，不保留原始响应。没有该字段的旧日志不纳入统计。

**记忆文件超限**：读取共享根 `mem-budget` 真源，按 UTF-8 字节和长文条目数校验。后台追加将超限时立即整理；专用工具按所提交内容原样写入，轮末只检查这次涉及的文件及其根。常规后台检查还会检查共享根、本项目根并轮查其索引登记的主题（每根每轮最多 12 个）。只合并逐字相同的块，或把完整条目移入带索引的续卷；根文件只从「已沉淀的记忆」内允许移动的三级段落或明确以 `[可下沉]` 结尾的二级标题下沉。归档不调用模型，不动保护层、预算行或未确认可安全搬迁的规则。无法完整拆分的单块、歧义文档或索引容纳不下时留原文并提醒，不强制删减。原文件、续卷和索引一起提交，每个改动的目标保留紧邻上一版。

**下一轮通知（回执）**：仅在明确开启时，后台写入成功的主题动作才排进回执队列（随主题更新的根索引仅计入文件明细，不算另一条记忆）（落盘 `$DSH_HOME/logs/agent-auto-memory-receipts.json`，24 小时过期），下一次 `turn/start` 时以一条 user 消息注入，让模型在回答开头一句话告知。两个已知边界：投递必须发生在 `turn/start` 那次 append **返回之后**（append 边界内注入会被拒、异常被吞而回执已从队列删除）；插件升级后的第一个 `turn/start` 句柄尚未登记，会记一条 `receipt-skip no-agent` 并保留队列，晚一轮再投，不会丢。

**会话面板**：「记忆写入」从 `agentAutoMemoryWrites` 读取本会话最近三条。**插件详情页**走已鉴权的本机路由，可逐页查看各会话的记录及其文件清单。插件详情页不承诺反代兼容，旧测试行只在读取端过滤，原审计不改。

会话面板用投影：宿主经**页面已认证的那条连接**推送，不再单独请求路由。`/plugins/dsh-agent-auto-memory/writes` 仍需 `auth: required`，详情页不会放宽鉴权。

投影没有「手动发布」接口，只由会话事件驱动，而后台写盘不往会话日志追加事件，所以折叠在 `turn/start` 与 `turn/end` 重读审计文件，用签名比对：签名没变就返回同一个状态引用，不产生任何发布。路由保留作回退——宿主没有 `sessionProjections` 时面板仍走它。

**怎么验证**（不用截图）：审计文件 `$DSH_HOME/logs/agent-auto-memory-background.jsonl` 里

- `inline-write` 代表主会话直接用了记忆写入工具，不代表当前执行方式。`scheduled` 只证明后台已调度。真写以 `finished.actions[]` 里有成功落盘的文件为证，`revision` 可与磁盘逐文件对账；回执关闭时不会有 `receipt-queued`。
- `chunk-checked` 是可续查进度，完整范围完成看 `finished.checkedThrough`；`pending` 表示还有未查材料。
- `finished.preferredModel` 是首选路由，`model` 是最近成功给出判断的路由，`modelAttempts` 逐块记录请求顺序、档位、成功与失败分类；`modelFallback` 和 `modelFallbackReason` 标明模型回退及原因。原 `fallback` 只表示使用内置提示词。
- `memory-maintenance` 单列整理结果；`optimized` 带前后字节及实际文件动作，`maintenance-blocked` 不等于检查或写入成功。
- `receipt-injected` 表示回执确实注入到了下一轮；只有 `receipt-skip` 说明被跳过（`no-agent` 会在下一轮重试）；
- `projection-registered` 表示面板数据源已注册；有它之后仍出现新的 `panel-fetch`，说明客户端退回走了路由；
- `panel-fetch` / `panel-request` / `panel-probe` 只属于路由回退路径，用于把 401 归因到凭据、围栏还是 provider。

## 配置

### 自定义 checkpoint

```yaml
- id: agent-auto-memory-checkpoint
  config:
    enabled: true
    mode: strict                  # strict / trigger-aware / manual
    minUserTurns: 3                # 真实主会话用户轮次间隔（1–100）
    triggerWords: ['记住', '以后', '下次', '别再']
    maxRemembered: 256            # 同一活体实例保留的 turn 去重 key 上限
    auditHistoryLimit: 100        # 0 关闭历史，只保留 last marker
    reason: "可选的自定义提醒文本"
    suspiciousReason: "可选：检测到命令通道直写记忆文件时的提醒文本"
    detectSuspicious: true   # 关掉则只保留「干了活但没写记忆」的常规提醒
```

主会话执行时，默认提醒语的判据是**本轮是否产生了值得沉淀的内容**（通用习惯、可复用做法、踩过的坑、被纠正的判断、
用户说「记住」、被推翻的旧事实），没有就回「本轮无新记忆」。它**不写死技能名**，只按 description
指代「自动记忆 / 记忆沉淀 / 记忆分流」类技能——技能改名不影响对应关系；并顺带给出工具判据
（共享根 → `write_shared_memory`，项目根 → `write_project_memory`，都零提权；禁止直写与提权）。

`suspiciousReason` 是另一条独立文案，专门对付「用 `bash`/`pwsh`/`python` 去写 `~/.agents/**` 或
`.agents/topics/**`」这类硬错误：它会在同一轮就点破通道选错，并说明用命令通道会撞 `PermissionError`
/ `file access denied`、提权会被审批拦下、Windows 子进程不吃额外可写根。检测只看命令工具的参数里
是否同时出现记忆路径特征与写意图特征（重定向、`Set-Content`、`open(...,'w')`、`cp`/`mv`/`rm` 等），
纯读取（`grep`/`cat`/`ls`/`stat`）不会误报。

### 自定义 writer 工具名

```yaml
- id: agent-auto-memory-writer
  config:
    enabled: true
    toolName: write_shared_memory
```

通常无需配置；独立启停优先用插件管理器。

## 安装与升级

### 安装配套技能（源码目录）

1. 选择已核对的发布标签或提交。DSH 插件管理器安装的是插件包，不会安装技能。
2. 打开本仓库的 [配套技能源码目录](skills/agent-auto-memory/)，复制整个 `agent-auto-memory/` 目录（包含 `SKILL.md`、`references/` 和 `scripts/`）。使用指定版本的插件时，先切换到对应标签或提交，再复制同一版本的技能。
3. 确认当前 DSH 用户技能目录，再放入 `agent-auto-memory/`，使入口为 `$DSH_HOME/skills/agent-auto-memory/SKILL.md`。升级前先备份，保留本机安装元数据和专属绑定，不要多套一层目录。
4. 新建会话，确认配套技能已加载，并核对技能版本和索引检索能力。

维护时直接校验技能源码并运行 `python -B test-skill-index.py`。发布插件和提供技能源码是两件事；仓库不再维护独立技能归档。


使用 DSH 正规插件管理器安装 bundle，不手改 profile：

```text
plugin_manager install_bundle <本地目录、tgz、npm spec 或 GitHub spec>
```

### 装的是哪个版本：tag 会被钉成 commit

按正式标签安装，例如：

```text
plugin_manager install_bundle github:flyibeat/dsh-agent-auto-memory#v1.9.0
```

安装后确认具体标签、锁定提交、插件版本以及六个组件的运行状态。按标签安装不会自动跟随主分支；升级时向宿主插件管理器指定目标标签，按实际应用结果决定是否重载。原先显式设置的模式和通知选项均保留。

在设置页核对执行方式。确认后台是否真正写入时，区分调度记录、完成记录与写入动作；修改执行方式不会取消已经开始的检查。

### 兼容性：只有 `engines.dsh` 说了算

宿主判断一个 bundle 能不能跑，只读 `engines.dsh`。读不到就退回 `@deepseek-ai/dsh*` 的 `peerDependencies`；两样都没有，就当作**没有要求**——任何 dsh 版本都放行。

本包声明：

```json
"engines": { "dsh": ">=0.2.2-rc.5 <=0.4.0" }
```

保留原有的 `0.2.2-rc.5` 下限，放行 `0.4.0` 的所有预发布版（含 alpha、beta 和 RC）及正式版。DSH 比较版本时包含预发布版（`includePrerelease: true`），因此上限使用 `<=0.4.0`，避免把 `0.4.1` 的预发布版也纳入范围。

`dsh.compatibility.dsh` 与 `engines.dsh` 写成同一个值，`test-engines.mjs` 会断言两者相等，避免文档与强制值漂移。不满足 `engines.dsh` 时，安装会被拒绝，并可用精确到 `包名@版本 + 运行时版本` 的豁免放行（有崩溃与数据丢失风险）。

从旧 `dsh-memory-checkpoint` 升级时：先安装并验证新包，再移除旧包，避免同一轮末事件被两个插件重复监听。旧 GitHub 仓库改名后应由 GitHub 自动重定向；profile 依赖仍需切到新包名。

## 与记忆目录迁移的顺序

1. 安装并确认六项插件行 active，工具目录可见 `write_shared_memory`、`write_shared_memory_pair`、`write_project_memory`。
2. 原子创建 `~/.agents/AGENTS.md` 与 `~/.agents/topics/`。
3. 把 `~/.dsh/AGENTS.md` 缩减为受保护规则层；旧 `~/.dsh/topics` 暂留作回滚副本。
4. 新会话验证两份根均自动注入。
5. 新建 topic 或同步更新索引时用 `write_shared_memory_pair`；单文件更新用对应专用工具；普通文件/命令工具仍不能写保护层。

## 开发验证

```powershell
node --check index.js
node --check checkpoint.mjs
node --check memory-tool.mjs
node --check atomic-memory-store.mjs
node --check memory-store.mjs
npm test
# 或逐项运行：
node --test test-main-session.mjs test-offline.mjs
node test-writer.mjs
node test-project-writer.mjs
node test-workspace-grant.mjs
node test-integration.mjs
node test-topic-catalog.mjs
python -B test-skill-index.py
npm pack --dry-run
```

## 许可

MIT
## Workspace grant: 让子工作区会话能写父项目根

DSH 的 `workspace-write` 只放行**会话工作区根**。会话开在 `<项目根>\<子目录>` 时，父项目根的
`AGENTS.md`、`.agents/topics/`、项目登记表、`skills/` 全在可写根之外，普通 `write`/`edit` 一律
`file access denied`，只能逐次提权。

本插件行 `agent-auto-memory-workspace-grant` 用 sandbox-policy 的正规运行时接口按会话授权项目根：

```
ctx.sandboxPolicy.registerWritableRoot(session, directory)
```

项目根判定与 `project-writer` 完全一致（从会话 `header.cwd` 向上找最近的、含 `.agents` 或
`AGENTS.md` 的目录，最多 `maxLevels` 层）。会话一建立就注册，恢复/派生的会话在下一个
`turn/start` 补登记；同一会话只注册一次。

### 配置

| 字段 | 默认值 | 含义 |
|---|---|---|
| `enabled` | `true` | 设为 `false` 关闭本行。 |
| `markers` | `['.agents', 'AGENTS.md']` | 判定项目根用的标记文件/目录。 |
| `maxLevels` | `3` | 最多向上找几层。 |
| `extraRoots` | `[]` | 额外授权目录；**只发给 cwd 落在该目录之内的会话**。 |
| `audit` | `true` | 追加一行到 `<DSH_HOME>/logs/agent-auto-memory-workspace-grant.log`。 |

### 边界（必须知道）

- **Windows 上额外目录授权只对 harness 文件工具生效**，沙箱子进程（bash / pwsh）忽略它。命令里建
  `.bak`、跑脚本仍会被拒。
- **额外根覆盖「写」但不覆盖「删」**：`write`/`edit` 可以，`unlink`/`rm`/`Remove-Item` 仍报
  `EPERM` / `Permission denied`。
- 授权只属于**这一个存活 Session**：其它会话、子 agent 的会话不继承；恢复或派生的会话需要重新注册。
- 会话中途改 cwd **不会**重新授权（`granted.has(session)` 短路），需要新会话。
- `read-only` 模式下不授予任何写入。
