# DSH / Windows：专用记忆写入与项目根授权

## 1. 为什么不用部署级额外可写根

Windows 只有 harness 文件工具执行额外根授权，沙箱子进程忽略它；部署级 additionalWritableRoots 还会长期放宽该 profile 的所有会话。自动记忆应使用路径锁死的 writer，以及按 Session 生效的 workspace-grant。

## 2. 三个写入工具

| 工具 | 目标 | 什么时候用 |
|---|---|---|
| write_shared_memory | 共享根单文件 | 只改 AGENTS.md 或一个已有 topic |
| write_shared_memory_pair | 共享 topic + AGENTS.md 索引 | 新建 topic、补索引或两者同轮变化 |
| write_project_memory | 所属项目记忆 | 项目 AGENTS.md 或 .agents/topics/<单个>.md |

配套 1.4.0 起三者均在执行时读取 `exec.agent.session.header`：子会话返回 `MEMORY_SUBAGENT_DENIED`，缺少可核实主会话上下文返回 `MEMORY_SESSION_REQUIRED`，拒绝发生在文件访问之前。原生与 PTC 嵌套调用使用同一入口；固定 projectRoot 不豁免身份检查。这不封禁普通任务文件写入通道，子智能体仍须遵守“不改用其它通道写长期记忆”的规则。

三者共同契约：完整 UTF-8 内容、必传 expectedRevision；新建必须传字面量 absent。拒绝路径逃逸、嵌套目录、Windows 保留名、符号链接/junction、超过 1 MiB 和 revision 冲突。

## 3. CAS、原子替换和上一版是三层能力

- expectedRevision / CAS：防止两个会话相互覆盖；
- 同目录临时文件 + flush/fsync + 原子 rename：防止半写文件；
- previous：仅供人工回滚，不是前两层的必要条件。

配套写入实现使用固定 previous 槽位保留紧邻上一版，而不是不断生成时间戳文件；使用前核对当前插件的备份契约：

    <系统临时目录>/amem-backup/<root-hash>/<basename>.<relative-hash>.previous
    <系统临时目录>/amem-backup/<root-hash>/<basename>.<relative-hash>.json

JSON 元数据记录 root、relativePath、source、旧 revision 和 backedUpAt。相同目标下一次更新覆盖这两个文件，所以始终只保留紧邻上一版；不同根下同名 AGENTS.md 不会混在一起。创建新文件没有旧内容，不生成 previous。

公共实现位于插件 atomic-memory-store.mjs；共享和项目 writer 只保留各自路径白名单，避免两份原子写逻辑继续分叉。所有异常路径都在 finally 清理 .amem-*.tmp。

## 4. topic 与索引成对事务

write_shared_memory_pair 同时接收：

- topic：topics/<单个>.md 的完整内容和 revision；
- index：AGENTS.md 的完整内容和 revision。

它先暂存并校验两份文件，再为旧目标更新 previous，写入 transaction journal，然后依次提交 topic 与 index。第二步失败时恢复 topic；进程在两步之间退出时，下一次共享写入先读取 journal，并按新旧 revision 判定“已完成、未开始或需回滚”。遇到不认识的第三方 revision 时失败关闭，不猜测覆盖。

验收至少覆盖：index revision 预先错误时 topic 不落盘；同一目标连续更新的 backup 路径不变；journal 恢复后两份文件处于同一代。

**边界：成对事务目前只覆盖共享层。** 项目层只有单文件 `write_project_memory`，新建项目 topic 时须先写 topic、再写项目根索引；第二步失败必须在同一回合重读 revision 后补索引，不能把「topic 已写」当完成。配套 1.4.0 起第二步失败不会被第一步的成功掩盖，但最终仍以 `audit_memory.py --scope project` 的「无漏索引/悬空行」为准，不得声称项目两文件原子提交。

## 5. checkpoint 只认成功结果

checkpoint 在工具调用开始时只记录 callId。原生调用等 tool/result，PTC 子调用等 tool/ptc-dispatch 的 settled isError；只有结果成功才把本轮标为 wroteMemory。非法路径、revision conflict、超限或其它失败都不能冒充“已沉淀”，轮末仍提醒。

当前认得的专用工具名：write_shared_memory、write_shared_memory_pair、write_project_memory。checkpoint 有 strict / trigger-aware / manual 三档；默认 strict，仅主会话，常规检查 minUserTurns 默认 3。明确记忆指令、收尾语（前两档）和硬错误不等常规间隔；去重 key 与审计历史均有上限。

## 6. 项目根判据唯一化

project-writer、workspace-grant 与技能脚本使用同一规则：

1. 从会话 header.cwd 或脚本起点开始；
2. 当前目录起向上最多 3 层；
3. 取最近的含 .agents 或 AGENTS.md 的目录；
4. 找不到就明确失败，不回退共享根，也不把当前子目录当项目根。

插件可用 projectRoot 钉死根、projectRoots 做允许列表；技能脚本可用 AMEM_PROJECT_ROOT 和 AMEM_PROJECT_MAX_LEVELS 覆盖。

## 7. workspace-grant 边界

workspace-grant 调用 sandbox-policy 的 registerWritableRoot(session, directory)，只在 cwd 位于项目子目录时补授权。判据：日志既有 loaded;，又有本会话 granted <根> for session <id>。

- 仅当前存活 Session；恢复或派生需重新注册；
- read-only 不升级；
- Windows 仅文件工具享受额外根，bash/pwsh 不享受；
- write/edit 可用不代表 remove/unlink 获准；
- cwd 已是项目根时不重复授权；
- projectRoot 可固定根，projectRoots 可限制自动探测结果；
- 默认拒绝盘符根、用户主目录和链接/junction marker；
- Windows 路径比较忽略大小写；session/disposed 立即撤销，每个 apply 实例独立保存状态。

## 8. 验收清单

- 路径逃逸、nested topic、链接和陈旧 revision 被拒；
- 同 revision 并发写只有一个成功；
- 连续三次更新同目标，磁盘上仍只有一个 previous + 一个 metadata；
- write_shared_memory_pair 的任一步失败不留下孤儿 topic；
- 主会话 writer 失败后 checkpoint 仍提醒，无未解决失败且成功后静默；
- 普通、分叉、恢复及嵌套子智能体三个 writer 均拒绝，且不触发检查；
- 常规前三轮序列是静默、静默、有信号才提醒，插件提醒不计数，恢复进度一致，普通分叉从零计数；
- 项目脚本与 project-writer 对同一 cwd 得到同一个根；
- 普通文件/命令工具仍不能写受保护的 DSH_HOME/AGENTS.md。

完整插件验收还包括：

- 子工作区能写到父项目根，返回 root 与预期一致；路径逃逸、链接和陈旧 revision 被拒；
- workspace-grant 日志有本会话 `granted <根> for session <id>`，无关会话没有授权，session/disposed 后撤销；
- 包内与运行时均有 root / checkpoint / writer / project-writer / background / workspace-grant 六行，工具目录有三个 writer；
- strict / trigger-aware / manual 各跑一例；成功 writer 静默、失败仍提醒，历史与 turn 去重有界；
- projectRoot/projectRoots、宽根拒绝、Windows 大小写、previous 元数据与固定槽位均通过；
- 项目新 topic 的第二步索引失败时，体检能报 unindexed，补写后恢复 1:1。


## 9. 仅排查宿主接线时核对

本节补充客户端专有接线，不是日常写入前置。跨项目与项目归属、索引和通常写入流程仍以主入口为准。

DSH 配套包 `dsh-agent-auto-memory` 分为 root（聚合入口）、checkpoint（轮末检查）、writer（共享写入）、project-writer（项目写入）、background（后台写盘）、workspace-grant（会话授权）六行。技能决定记什么；插件不总结对话，只执行检查、窄权限写入和会话授权。工具已列名不代表本轮调用成功。

专用工具的路径、期望修订号和原子行为见本分册 §2–§4；父项目普通文件的会话授权见 §6–§7。工具失败不得用普通编辑或提权绕过。核对真正的调用和成功结果，不从工具名推断已沉淀。

轮末策略的 `strict`（默认，按工作信号及常规间隔检查，明确记忆指令与收尾语即时）、`trigger-aware`（另识别「以后／下次／别再／纠正」等一般字面信号）与 `manual`（仅命令直写及 writer 失败硬提醒）是不同口径；去重和审计历史有上限。根探测层数、marker 与拒绝盘符根的判据见 §6–§7。

模式、触发词、文案与上限走 profile patch 的 checkpoint `config` 覆盖：`mode`、`minUserTurns`、`triggerWords`、`reason`、`maxRemembered`、`auditHistoryLimit`；不改 node_modules。提醒文案不写死技能名。


排查实例：若日志没有本会话 `granted`、受权根不符或只有工具列表，不能称工作区已授权。静态文件变了也不等于已加载；先核 HMR 或运行日志，若需要重启须另获授权。核实调用类型可看已获准的会话转录中 `tool/ptc-dispatch` 的 `data.name` 和 settled 结果。
