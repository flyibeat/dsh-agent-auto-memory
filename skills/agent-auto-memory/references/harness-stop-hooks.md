# 轮末事件接线：先查实时能力

## 判据

只有宿主同时提供“轮次即将结束”事件、可向 Agent 注入后续动作、可观测执行痕迹时，才接轮末提醒。SessionEnd 不能替代 TurnEnd；配置存在不能证明执行。

## DSH

当前版本应通过 Cordis Inspect 的 Event 目录现场查询 agent/turn-stopping。若存在，使用原生插件监听它；该事件语义是本轮即将结束、没有未完成工具调用或新 steering。

配套插件 `dsh-agent-auto-memory` 原生提供 root / checkpoint / writer / project-writer / background / workspace-grant 六行。装完以实时六行、三个写入工具和端到端行为为证，不以 bundle 条目存在为证；旧 `memory-checkpoint-last.json` 仅作升级兼容。

hooks.json 的 Stop 属旧兼容桥路线。没有读取它的协议组件时，它只是死配置；不要据此声称兜底生效，也不要反复修它。历史调查属于案例，不进入新环境的标准流程。

## 其它 harness

1. 查询事件目录或官方钩子文档；确认事件名、载荷、输出协议、重启要求。
2. 有等价轮末事件才接；没有就只用强制落盘规则 + 定期体检。
3. 不用计划任务或开机任务冒充轮末事件。
4. 执行证据优先级：真实提醒/标记文件 > 宿主调用日志 > 配置声明。

## 提醒边界

轮末插件只负责发现“可能漏写”，不能决定什么值得写。配套 1.4.0 起，检查和三个 writer 仅接受主会话；DSH 使用 `session.header.origin` 判断子会话，不能仅看 `parentSession`。普通分叉主会话不继承父会话倒计时，恢复原会话从宿主投影重建进度；宿主须提供 `sessionProjections`，无此能力不静默退回每轮检查。

## 轮末执行方式

配套插件从 1.8.0 起，在「插件 → Agent 自动记忆 → 轮末记忆总结 → 执行方式」选择。新装和升级后，未指定 `delivery` 时默认 `background`；已有明确选择不改。后台提取会单独调用模型，可能收费。保持「轮末检查」和「后台提取与写入」启用；后台缺失时只记录未执行，不在聊天中补发指令。选择 `inline` 才会把检查指令插入主会话。1.7.0 没有此选择器，未指定时默认 `inline`。`inline-write` 只说明主会话直接写过文件，不能据此判定轮末执行方式。

checkpoint 在 `agent/turn-stopping` 只调度，background 在已提交的轮末之后独立读转录、调用模型并按结果写盘，不占回复交付路径。`scheduled` 只证明调度；`finished.actions[]` 列出实际写入，按文件回算 SHA-256 与 `revision` 对账。`receipt-queued` 仅在启用回执且有成功写入时出现，不是验收必经项。仅见 `loaded` 或插件卡片不能证明写入。

支持分块检查时（DSH 配套插件 v1.6.14 起），只读取上次已确认进度之后到触发轮末的本会话材料；不发送继承历史或工具结果。优先按完整消息分块，超长单条再拆分。`chunk-checked` 表示有可续查位置，`pending` 表示剩余待查。支持持久队列时，`extractedThrough` 只表示已接收提取结果，`pendingCount` 是待补写数量；同会话后续检查先补失败项，不重新提取已接收的材料。整段完成以 `finished.checkedThrough` 为准；旧版的「超长未检查」不是结论。

`memory-maintenance` 单列无损预算整理：`optimized` 须核对文件动作、修订和整理前后预算；`maintenance-blocked` 表示不满足无损处理条件，不等于写入失败或完成检查。

**下一轮通知**：默认关闭。仅明确启用时，写盘成功后把本次动作排进回执队列（落盘 `logs/agent-auto-memory-receipts.json`，24 小时 TTL），下一轮 `turn/start` 时以一条 user 消息注入，让模型在回答开头一句话告知。两个已知坑：① 必须在 `turn/start` 那次 append **返回之后**投递（`setImmediate`），在 append 边界内调 `agent.inject()` 会触发重入被拒、异常被吞而回执已从队列删除；② agent 句柄要在 `agent/created` 就登记，只在 `turn-stopping` 登记会让上一进程排队的回执在本进程第一个 turn 被判 `no-agent` 丢弃。空队列时不要写 `receipt-skip`，否则真正的丢失会被淹没。

**会话面板**：DSH 配套插件优先通过 `agentAutoMemoryWrites` 宿主投影显示本会话最近三条。`projection-registered` 只证明数据源注册，实际渲染到已登录页面核对。`/plugins/dsh-agent-auto-memory/writes` 仍须鉴权，供插件详情历史及无投影宿主回退；`panel-fetch` 只说明客户端用了回退请求，不是投影渲染判据。遇到 `401` 不放宽鉴权，也不把它判成写盘失败。

**降频边界**：常规漏写检查最多每 3 个真实主会话用户轮次一次，且须有待检查信号；不是每 3 轮必须写一条记忆。成功落盘或完成检查后重新计数；插件提醒、自动续跑和子智能体不计数。同一轮多条用户消息只算一轮。用户明确要求记住、收尾语和写入错误及时处理，不等间隔；有价值的坑与纠正仍由主会话在当前任务中及时沉淀。

`minUserTurns` 默认 3，支持 1–100 的正整数；`strict` 以待检查工作信号触发常规检查，`trigger-aware` 另接一般用户字面信号。前两档的明确“记住”和收尾语不等间隔；`manual` 仍只保留命令直写和 writer 失败硬提醒。三个模式都先排除子会话，并按会话/轮次去重。检查轮不递归提醒；完成的检查回复或专用 writer 成功才重置常规周期。

主会话专用 writer 失败不能被另一个目标的成功掩盖；同目标重试成功才清除对应失败。真正写入仍须遵循分层、判重、并发校验和预算规则。
