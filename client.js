window.__ModuleLoader__.load({
  id: "dsh-agent-auto-memory",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
    var react = require("react");
    var h = react.createElement;
    var BUNDLE = 'dsh-agent-auto-memory';
    var SEAT = 'plugins.bundle.config';
    var PARTS_SEAT = 'plugins.bundle.settings';
    var column = { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: '6px' };
    var note = { fontSize: '12px', lineHeight: 1.5, opacity: 0.78, overflowWrap: 'anywhere' };
    var row = { display: 'flex', alignItems: 'center', gap: '8px' };
    var field = { width: '100%', minWidth: 0, boxSizing: 'border-box', font: 'inherit', color: 'inherit',
      background: 'transparent', padding: '6px 8px', border: '1px solid color-mix(in srgb, currentColor 25%, transparent)', borderRadius: '6px' };

    function routeKey(route) {
      return route && route.provider && route.model ? JSON.stringify([route.provider, route.model]) : '';
    }

    const unavailable = { status: 'unavailable', writable: false };
    function useForm(form) {
      return react.useSyncExternalStore(
        react.useCallback(function (notify) { return form ? form.subscribe(notify) : function () {}; }, [form]),
        react.useCallback(function () { return form ? form.getSnapshot() : unavailable; }, [form]));
    }

    // Host services return a catalog. The DSH Client Remote wraps it in a RemoteResult.
    async function readCatalog(models) {
      const reply = await models.catalog();
      if (reply?.ok === false) throw new Error('catalog-request-failed');
      const data = reply?.ok === true ? reply.value : reply;
      if (!Array.isArray(data?.groups) || !data.groups.every(group =>
        group?.id && Array.isArray(group.models) && group.models.every(model =>
          model?.id && (model.reasoning == null || Array.isArray(model.reasoning.efforts))))) {
        throw new Error('catalog-format');
      }
      return data;
    }

    function useCatalog(load, generation, enabled) {
      var [catalog, setCatalog] = react.useState({ groups: [], loading: true });
      react.useEffect(function () {
        if (!enabled) return;
        var disposed = false;
        setCatalog(previous => ({ ...previous, loading: true, failed: false }));
        load().then(function (value) {
          if (disposed) return;
          const count = value.groups.reduce((total, group) => total + group.models.length, 0);
          setCatalog({ groups: value.groups, count, partial: !!value.failures?.length });
        }).catch(function (error) {
          if (disposed) return;
          // Never expose provider error bodies, or discard the last successful list on a failed refresh.
          setCatalog(previous => ({ ...previous, loading: false, failed: true, badFormat: error?.message === 'catalog-format' }));
        });
        return function () { disposed = true; };
      }, [load, generation, enabled]);
      return catalog;
    }

    function modelLabel(record) {
      if (!record.model) return '';
      var route = (record.provider ? record.provider + '/' : '') + record.model + (record.modelRequestFailed ? '（请求失败）' : '');
      if (!record.modelFallback) return route;
      var causes = { 'rate-limit': '限流', timeout: '超时', 'invalid-output': '结果无效' };
      return (record.preferredModel || '指定模型') + '（' + (causes[record.modelFallbackReason] || '不可用') + '）→ ' + route;
    }

    var labels = {
      zh: {
        rules: "检查条件与频率",
        policy: "检查策略",
        strict: "按工作变化检查（默认）",
        trigger: "工作变化或关键词",
        manual: "仅处理写入异常",
        ruleHint: "常规检查需要工作信号，达到间隔不代表一定写入。明确要求记住、收尾语和写入异常不等间隔。",
        manualHint: "不做常规检查。仍处理专用工具写入失败，以及已启用的直接改写检测。",
        minUserTurns: "常规检查间隔（用户轮次）",
        triggerWords: "触发词（每行一个，留空用内置词）",
        detectSuspicious: "检测通过命令直接改写记忆文件",
        maintenance: "记忆整理与索引",
        autoMaintain: "自动整理超预算记忆和主题索引",
        hotLimit: "根索引最多常驻主题数",
        isolateDays: "冷主题闲置隔离天数（0 关闭）",
        maintHint: "仅对有使用历史的低频主题生效。隔离可恢复，不删除正文。关闭自动整理不会关闭写入时的预算检查。",
        limits: "后台提取与用量限制",
        dryRun: "仅预演后台提取，不写入记忆",
        dryHint: "预演仍会调用模型，可能收费；暂停后台写入与自动整理，不拦截主会话主动写入。",
        paused: "后台预演已开启，自动整理暂停。",
        maxEntries: "每块最多提取条数",
        maxChunksPerCheck: "每次最多检查块数",
        maxTranscriptChars: "每块材料长度上限（UTF-16 单元）",
        modelTimeoutMs: "模型请求超时（毫秒）",
        stableSessionId: "使用独立的后台会话 ID",
        sessionIdHint: "同一会话的后台提取复用同一标识。缓存策略由模型接口决定；如网关不兼容，可关闭此项。",
        cacheTitle: "输入缓存命中率",
        cacheAll: "全部会话",
        cacheSession: "本会话",
        cacheRecent: "最近请求",
        cacheTotal: "累计",
        cacheRow: "本次检查",
        cacheCoverage: "可计算请求",
        cacheUnknown: "未知",
        cacheDetail: "按提取模型查看",
        cacheHelp: "按输入 Token 加权。仅计入有缓存读数且输入量有效的请求；缺失不当作零，分块与回退分别统计。",
        chunksHint: "较小的分块或较多的检查块可能增加请求次数和费用。已排队的任务保留原参数。",
        diagnostics: "记录与诊断",
        auditHistoryLimit: "保留检查标记数（0 仅留最新）",
        maxRemembered: "轮末去重记录上限",
        audit: "记录工作区授权与撤销日志",
        safe: "这里只控制记录，不改变任何目录的写入权限。",
        grantOff: "工作区授权组件不可用。",
        save: "保存",
        invalid: "请输入范围内的整数：",
        restore: "恢复默认",
        oldBg: "旧设置阻止了后台任务。允许后台组件接收任务",
        oldNote: "解除旧配置对通知的限制",
        heading: "轮末记忆总结",
        mode: "执行方式",
        bg: "后台执行（默认）",
        inline: "主会话执行（插入检查指令）",
        bgInfo: "回复结束后单独调用提取模型，可能产生费用。不会在聊天里插入检查指令。",
        inlineInfo: "检查时在聊天里插入“记忆沉淀检查”指令。改选后台后会单独调用模型，可能产生费用。",
        notify: "后台写入成功后，在下一轮开头通知我",
        notifyInfo: "开启后会向下一轮发送通知指令。关闭时仍可在会话侧栏「记忆写入」查看记录。",
        noNotify: "后台组件已配置为不发送通知。",
        readOnly: "当前连接只能查看设置，未保存任何更改。",
        loading: "正在确认执行方式…",
        unavailable: "执行方式不可用，请检查「轮末检查」是否启用。",
        off: "检查未运行，请确认已启用「轮末检查」组件。",
        pause: "后台未运行：请启用「后台提取与写入」。不会改在主会话里执行。",
        unknown: "未能确认组件运行状态。下方显示的是已保存的设置。",
        bgLive: "当前生效：后台执行",
        frontLive: "当前生效：主会话执行",
        dry: "当前为后台预演，不写入记忆。",
        change: "切换后自动保存，下次检查生效。",
        refresh: "刷新状态",
        details: "六个组件分别做什么？",
        root: "插件入口：标识整套插件，不单独触发记忆检查。",
        checkpoint: "轮末检查：判断何时需要总结，并按上面的方式执行。",
        background: "后台提取与写入：在回复结束后处理记忆，并提供写入记录。",
        writer: "共享记忆写入：保存跨领域通用经验。",
        project: "项目记忆写入：保存当前项目或领域的规则与经验。",
        grant: "工作区授权：按会话向文件工具开放所属项目根的写权限。",
        noticeLabel: "通知设置",
        saving: "正在保存…",
        saved: "已保存，下次检查生效。",
        failed: "未保存。请确认有写入权限，刷新后重试。",
        legacy: "当前宿主未提供执行方式设置，请刷新页面并确认插件版本。",
      },
      en: {
        rules: "Check triggers and frequency",
        policy: "Check policy",
        strict: "Work changes (default)",
        trigger: "Work changes or keywords",
        manual: "Write problems only",
        ruleHint: "Regular checks require a signal. Explicit requests, closing messages and write problems bypass the interval.",
        manualHint: "Skips routine checks. Failed writes and enabled direct-write detection remain active.",
        minUserTurns: "Regular interval (user turns)",
        triggerWords: "Trigger words (one per line; empty for built-ins)",
        detectSuspicious: "Detect direct writes through commands",
        maintenance: "Maintenance and indexing",
        autoMaintain: "Maintain memory budgets and indexes",
        hotLimit: "Maximum hot topics",
        isolateDays: "Inactive days before isolation (0 disables)",
        maintHint: "Only applies to previously used cold topics. Isolation is reversible. Budget checks remain active even without maintenance.",
        limits: "Background extraction and limits",
        dryRun: "Preview background extraction only",
        dryHint: "Preview still calls the model and can cost money. It pauses background writes and maintenance, not direct tools.",
        paused: "Preview is on. Automatic maintenance is paused.",
        maxEntries: "Entries per chunk",
        maxChunksPerCheck: "Chunks per check",
        maxTranscriptChars: "Chunk length (UTF-16 units)",
        modelTimeoutMs: "Model timeout (ms)",
        stableSessionId: "Use a separate background session ID",
        sessionIdHint: "Background checks reuse one ID per chat. The provider controls caching. Turn this off for incompatible gateways.",
        cacheTitle: "Input cache hit rate",
        cacheAll: "All chats",
        cacheSession: "This chat",
        cacheRecent: "Last request",
        cacheTotal: "Total",
        cacheRow: "This check",
        cacheCoverage: "Measured requests",
        cacheUnknown: "Unknown",
        cacheDetail: "Breakdown by extraction model",
        cacheHelp: "Weighted by input tokens. Only requests with reported cache reads and a valid input count are measured. Missing is not zero. Chunks and retries count separately.",
        chunksHint: "Smaller or more chunks may increase requests and cost. Queued tasks keep their original options.",
        diagnostics: "Records and diagnostics",
        auditHistoryLimit: "Check markers (0 keeps only the latest)",
        maxRemembered: "Turn deduplication limit",
        audit: "Log workspace grants and revocations",
        safe: "This only affects logs, never write permissions.",
        grantOff: "Workspace access is unavailable.",
        save: "Save",
        invalid: "Enter an integer in this range: ",
        restore: "Reset",
        oldBg: "Allow the worker to receive jobs blocked by a legacy setting",
        oldNote: "Clear legacy notification restriction",
        heading: "End-of-turn memory",
        mode: "Run in",
        bg: "Background (default)",
        inline: "Main chat (insert a check prompt)",
        bgInfo: "Runs a separate, potentially billable model request after the reply. No check prompt appears in chat.",
        inlineInfo: "Adds a visible memory check prompt for the main conversation to process.",
        notify: "Notify me at the start of the next turn after a background write",
        notifyInfo: "Enabling this sends a notification prompt next turn. With it off, records remain in the session panel.",
        noNotify: "Notifications are disabled by the background component.",
        readOnly: "Settings are read-only on this connection.",
        loading: "Checking execution mode…",
        unavailable: "Mode unavailable. Check that the turn-end component is enabled.",
        off: "Inactive: enable the turn-end component below.",
        pause: "Inactive: enable background extraction below. It will not fall back to the main chat.",
        unknown: "Unable to verify running components. The saved choice is shown below.",
        bgLive: "Active: background",
        frontLive: "Active: main chat",
        dry: "Background dry run: no memory is saved.",
        change: "Changes are saved automatically for the next check.",
        refresh: "Refresh status",
        details: "What do the six components do?",
        root: "Bundle entry: identifies the plugin; does not run checks.",
        checkpoint: "Turn-end check: decides when and how to run.",
        background: "Background extraction: runs after the reply and provides write history.",
        writer: "Shared writer: saves reusable knowledge across domains.",
        project: "Project writer: saves project or domain knowledge.",
        grant: "Workspace access: grants file tools session-scoped project-root write access.",
        noticeLabel: "Notification preference",
        saving: "Saving…",
        saved: "Saved for the next check.",
        failed: "Not saved. Check write access and refresh to try again.",
        legacy: "Mode controls unavailable. Refresh and check the plugin version.",
      },
    };

    // Read live phases on the existing Host connection, not from the model selector or an audit row.
    async function readParts(remote) {
      const reply = await remote.pluginManager.listPlugins();
      const list = reply?.ok === true ? reply.value : reply;
      if (!Array.isArray(list)) throw new Error('unavailable');
      const phase = function (part) {
        const item = list.find(item => item.moduleName === BUNDLE + '/' + part);
        if (!item) return false;
        if (item.enabled === false || item.fiberPhase === 'failed') return false;
        return item.enabled === true && item.fiberPhase === 'active' ? true : null;
      };
      return { check: phase('checkpoint'), worker: phase('background') };
    }

    function executionState(cp, bg, live) {
      if (live?.check === false || cp.value?.enabled === false) return 'off';
      if (cp.status === 'loading') return 'loading';
      if (cp.status !== 'ready') return 'unavailable';
      if (!['inline', 'background'].includes(cp.value?.delivery)) return 'legacy';
      const inline = cp.value.delivery === 'inline';
      if (!inline && (live?.worker === false || bg.value?.enabled === false || bg.value?.delivery === 'inline')) return 'pause';
      if (live === null) return 'loading';
      if (!live?.check) return 'unknown';
      if (inline) return 'frontLive';
      if (!live.worker || bg.status !== 'ready') return 'unknown';
      return bg.value?.dryRun ? 'dry' : 'bgLive';
    }

    function ModeControl({ checkpoint, cp, bg, t, parts, watchParts, save, saving }) {
      const [live, update] = react.useState(null);
      const [version, refresh] = react.useState(0);
      const reload = react.useCallback(() => refresh(n => n + 1), []);
      react.useEffect(() => watchParts(reload), [watchParts, reload]);
      react.useEffect(() => {
        let current = true;
        update(null);
        parts().then(value => { if (current) update(value); }, () => { if (current) update({}); });
        return () => { current = false; };
      }, [parts, version, cp.status, bg.status]);
      const state = executionState(cp, bg, live);
      const mode = cp.status === 'ready' ? cp.value?.delivery : undefined;
      const valid = mode === 'inline' || mode === 'background';
      const locked = saving || !valid || !cp.writable;
      const quiet = bg.value?.receipt === 'none';
      const mutate = (key, value) => save(t(key === 'delivery' ? 'mode' : 'noticeLabel'),
        () => checkpoint.mutate([{ op: 'set', path: [key], value }], cp.revision));
      return h('section', { style: { ...column, gap: '8px' }, 'aria-label': t('heading') },
        h('div', { style: { ...row, justifyContent: 'space-between', flexWrap: 'wrap' } },
          h('strong', null, t('heading')),
          h('button', { type: 'button', onClick: reload, disabled: saving }, t('refresh'))),
        h('div', { style: { ...note, opacity: 1, fontWeight: 600 }, role: 'status' }, t(state)),
        h('label', { style: column }, t('mode'),
          h('select', { 'aria-label': t('mode'), style: field, value: valid ? mode : '', disabled: locked,
            onChange: event => mutate('delivery', event.target.value) },
            !valid ? h('option', { value: '', disabled: true }, '—') : null,
            h('option', { value: 'background' }, t('bg')),
            h('option', { value: 'inline' }, t('inline')))),
        valid ? h('div', { style: note }, t(mode === 'inline' ? 'inlineInfo' : 'bgInfo')) : null,
        mode === 'background' ? h('div', { style: column },
          h('label', { style: { ...row, alignItems: 'baseline' } },
            h('input', { type: 'checkbox', checked: !quiet && cp.value?.receipt === true, disabled: locked || quiet,
              onChange: event => mutate('receipt', event.target.checked) }), t('notify')),
          h('div', { style: note }, t(quiet ? 'noNotify' : 'notifyInfo'))) : null,
        valid ? h('div', { style: note }, t(cp.writable ? 'change' : 'readOnly')) : null);
    }

    // Also give users a readable legend on hosts that only show raw row IDs.
    function PartsGuide({ t }) {
      const keys = { root: 'root', checkpoint: 'checkpoint', background: 'background', writer: 'writer',
        'project-writer': 'project', 'workspace-grant': 'grant' };
      return h('section', { style: { ...column, gap: '8px' }, 'aria-label': t('details') },
        h('strong', null, t('details')),
        h('div', { style: column }, Object.entries(keys).map(([id, key]) =>
          h('div', { key: id, style: { overflowWrap: 'anywhere' } }, t(key), ' ', h('code', { style: note }, id)))));
    }

    // Numeric limits and trigger words are drafts until explicitly saved. A host refresh
    // replaces the draft when that field changes; unrelated updates preserve the edit.
    function SettingEditor({ name, initial, min, max, standard, locked, commit, t }) {
      const text = name === 'triggerWords';
      const [draft, edit] = react.useState(initial);
      const number = Number(draft);
      const valid = text || (draft.trim() && Number.isSafeInteger(number) && number >= min && number <= max);
      const input = { value: draft, disabled: locked, style: field, 'aria-label': t(name),
        'aria-invalid': !valid, onChange: e => edit(e.target.value) };
      const apply = () => commit(name, text ? Array.from(new Set(draft.split(/\r?\n/).map(v => v.trim()).filter(Boolean))) : number);
      return h('div', { style: column },
        h('label', { style: column }, t(name), text ? h('textarea', { ...input, rows: 3 })
          : h('input', { ...input, type: 'number', min, max, step: 1 })),
        !valid ? h('div', { role: 'alert', style: note }, t('invalid') + min + ' – ' + max) : null,
        h('div', { style: { ...row, flexWrap: 'wrap' } },
          h('button', { type: 'button', disabled: locked || !valid || draft === initial, onClick: apply }, t('save')),
          h('button', { type: 'button', disabled: locked || (initial === String(standard) && draft === initial),
            onClick: () => { edit(String(standard)); if (initial !== String(standard)) return commit(name, text ? [] : standard); } }, t('restore'))));
    }

    function AdvancedSettings({ cp, bg, checkpoint, background, grant, saving, save, feedback, compact, t }) {
      const grantView = useForm(grant);
      const group = (title, ...children) => h('details', { style: { minWidth: 0 } },
        h('summary', { style: { fontWeight: 600, cursor: 'pointer' } }, t(title)),
        h('div', { style: { ...column, gap: '12px', padding: '12px 0' } }, ...children,
          feedback ? h('div', { role: feedback.error ? 'alert' : 'status', style: note }, feedback.text) : null));
      const hint = key => h('div', { style: note }, t(key));
      function controls(form, snapshot) {
        const value = snapshot.value || {};
        const locked = saving || snapshot.status !== 'ready' || !snapshot.writable;
        const commit = (name, next) => save(t(name === 'mode' ? 'policy' : name), () => form.mutate([
          { op: 'set', path: [name], value: next },
        ], snapshot.revision));
        return { value, locked, commit,
          toggle(name, standard, disabled) {
            return h('label', { style: { ...row, alignItems: 'baseline' } },
              h('input', { type: 'checkbox', checked: snapshot.status === 'ready' && (value[name] ?? standard),
                disabled: locked || !!disabled, onChange: e => commit(name, e.target.checked) }), t(name));
          },
          field(name, standard, min = 1, max = Number.MAX_SAFE_INTEGER, disabled = false) {
            const initial = name === 'triggerWords' ? (value[name] || []).join('\n') : String(value[name] ?? standard);
            return h(SettingEditor, { key: name + ':' + initial, name, initial, min, max, standard, locked: locked || disabled, commit, t });
          },
        };
      }
      const checks = controls(checkpoint, cp);
      const worker = controls(background, bg);
      const workspace = controls(grant, grantView);
      const strategy = checks.value.mode || 'strict';
      const preview = worker.value.dryRun === true;
      const paused = preview || worker.value.autoMaintain === false;
      const legacy = (name, next, key) => h('button', { type: 'button', disabled: worker.locked,
        onClick: () => save(t(key), () => background.mutate([{ op: 'set', path: [name], value: next }], bg.revision)) }, t(key));
      return h(react.Fragment, null,
        cp.status === 'ready' ? group('rules',
          h('label', { style: column }, t('policy'), h('select', { style: field, value: strategy, disabled: checks.locked,
            onChange: e => checks.commit('mode', e.target.value) },
            h('option', { value: 'strict' }, t('strict')), h('option', { value: 'trigger-aware' }, t('trigger')),
            h('option', { value: 'manual' }, t('manual')))),
          hint(strategy === 'manual' ? 'manualHint' : 'ruleHint'),
          strategy !== 'manual' ? checks.field('minUserTurns', 3, 1, 100) : null,
          strategy === 'trigger-aware' ? checks.field('triggerWords', '') : null,
          checks.toggle('detectSuspicious', true)) : null,
        !compact && bg.status === 'ready' && (checks.value.delivery === 'background' || preview) ? group('limits',
          worker.value.delivery === 'inline' ? legacy('delivery', 'background', 'oldBg') : null,
          worker.value.receipt === 'none' ? legacy('receipt', 'next-turn', 'oldNote') : null,
          worker.toggle('dryRun', false), hint('dryHint'), worker.field('modelTimeoutMs', 90000, 1, 2147483647),
          worker.toggle('stableSessionId', true), hint('sessionIdHint'),
          worker.field('maxTranscriptChars', 6000, 5), worker.field('maxChunksPerCheck', 4, 1, 8),
          worker.field('maxEntries', 4, 1, 8), hint('chunksHint')) : null,
        !compact && bg.status === 'ready' ? group('maintenance',
          worker.toggle('autoMaintain', true, preview), preview ? hint('paused') : null,
          worker.field('hotLimit', 48, 1, Number.MAX_SAFE_INTEGER, paused),
          worker.field('isolateDays', 180, 0, Number.MAX_SAFE_INTEGER, paused), hint('maintHint')) : null,
        !compact ? group('diagnostics',
          cp.status === 'ready' ? checks.field('auditHistoryLimit', 100, 0, 1000) : null,
          cp.status === 'ready' ? checks.field('maxRemembered', 256, 1, 10000) : null,
          grantView.status === 'ready' ? workspace.toggle('audit', true) : hint('grantOff'), hint('safe')) : null);
    }

    function Card({ background, checkpoint, grant, load, chooseModel, parts, watchParts, compact, guideInCard, t = key => labels.zh[key] }) {
      var bg = useForm(background);
      var cp = useForm(checkpoint);
      var [generation, reload] = react.useState(0);
      var [saving, setSaving] = react.useState(false);
      var [feedback, setFeedback] = react.useState(null);
      var showModels = !compact && cp.status === 'ready' && cp.value?.delivery === 'background';
      var catalog = useCatalog(load, generation, showModels);
      var value = bg.value || {};
      var selected = routeKey(value.model);
      var effort = value.reasoningEffort || '';
      var locked = saving || bg.status !== 'ready' || !bg.writable;
      var choices = [];
      var efforts = new Map();
      var found = false;
      for (var group of catalog.groups) {
        var items = [];
        for (var model of group.models) {
          var key = routeKey({ provider: group.id, model: model.id });
          var label = model.name && model.name !== model.id ? model.name + ' · ' + model.id : model.id;
          items.push(h('option', { key: key, value: key }, group.id + ' / ' + label));
          if (key === selected) found = true;
          if (!selected || key === selected) {
            for (var item of model.reasoning?.efforts || []) efforts.set(item.id, item.name || item.id);
          }
        }
        choices.push(h('optgroup', { key: group.id, label: group.name || group.id }, items));
      }
      async function save(label, action) {
        setSaving(true);
        setFeedback(null);
        try {
          if (!await action()) throw new Error('rejected');
          setFeedback({ text: label + ' · ' + t('saved') });
        } catch {
          setFeedback({ error: true, text: label + ' · ' + t('failed') });
        } finally { setSaving(false); }
      }
      function changeModel(event) {
        var key = event.target.value;
        return save('提取模型', () => chooseModel(key, bg.revision));
      }
      var hint = bg.status === 'loading' ? '正在读取设置…'
        : bg.status !== 'ready' ? '后台设置不可用，请确认自动记忆的后台组件已启用。'
        : !bg.writable ? '当前连接无设置写入权限。'
        : catalog.loading ? '正在读取 DSH 模型目录…'
        : catalog.failed ? (catalog.badFormat ? '模型目录返回格式异常。' : '读取模型目录失败。')
          + (catalog.count ? '仍显示上次加载的 ' + catalog.count + ' 个模型。' : '已保存的选择不变。') + '请点击「刷新列表」重试。'
        : !catalog.count ? (catalog.partial ? '供应商目录暂不可用，请稍后刷新列表。' : 'DSH 当前未列出可选模型，请检查模型配置。')
        : catalog.partial ? (selected && !found ? '部分供应商不可用，暂时无法确认已选模型。已保留原设置。' : '仅显示加载成功的供应商，部分模型暂不可用。')
        : selected && !found ? '原模型不在当前目录中。可重新选择，或改为跟随会话。' : '';
      return h('section', { 'aria-label': '自动记忆设置', style: { ...column, gap: '12px', padding: '4px 0' } },
        h(ModeControl, { checkpoint, cp, bg, t, parts, watchParts, save, saving }),
        saving || feedback ? h('div', { role: feedback?.error ? 'alert' : 'status', style: feedback?.error ? { fontWeight: 600 } : note },
          saving ? t('saving') : feedback.text) : null,
        h(AdvancedSettings, { cp, bg, checkpoint, background, grant, saving, save, feedback, compact, t }),
        showModels ? h(react.Fragment, null,
          h('div', { style: column },
            h('div', { style: { ...row, flexWrap: 'wrap', justifyContent: 'space-between' } },
              h('strong', null, '记忆提取模型',
                catalog.count > 0 ? h('span', { style: note }, ' · ' + catalog.count + ' 个可选') : null),
              h('button', { type: 'button', disabled: catalog.loading || saving, onClick: () => reload(n => n + 1) },
                catalog.loading ? '刷新中…' : '刷新列表')),
            h('select', { 'aria-label': '记忆提取模型', value: selected, disabled: locked || catalog.loading, onChange: changeModel, style: field },
              h('option', { value: '' }, '跟随当前会话模型'),
              selected && !found ? h('option', { value: selected, disabled: true }, value.model.provider + ' / ' + value.model.model + '（已保存）') : null,
              choices),
            selected ? h('div', { style: note }, '已选：' + value.model.provider + ' / ' + value.model.model) : null,
            h('div', { style: note }, '更改即保存，仅影响本配置的后台记忆检查。切换模型会重置思考强度，不改变聊天模型。'),
            hint ? h('div', { role: 'status', style: note }, hint) : null),
          h('label', { style: column }, h('strong', null, '思考强度'),
            h('select', { 'aria-label': '思考强度', value: effort, style: field,
              disabled: locked || catalog.loading || (!efforts.size && !effort),
              onChange: event => {
                var id = event.target.value;
                return save('思考强度', () => background.mutate([
                  { op: 'set', path: ['reasoningEffort'], value: id },
                ], bg.revision));
              } },
              h('option', { value: '' }, '使用模型默认值'),
              effort && !efforts.has(effort) ? h('option', { value: effort, disabled: true },
                effort + (catalog.loading || catalog.failed ? '（已保存）' : '（不在目录中，不支持时使用默认值）')) : null,
              Array.from(efforts, ([id, name]) => h('option', { key: id, value: id }, name === id ? id : name + ' · ' + id))),
            !catalog.count ? h('span', { style: note }, catalog.loading ? '正在读取模型档位…' : '暂无可用模型，暂不能选择思考档位。')
              : !efforts.size && (!selected || found) ? h('span', { style: note }, '未提供可选档位，使用模型默认值。')
              : !selected ? h('span', { style: note }, '跟随会话时，仅对支持所选档位的模型生效。') : null),
          h('div', { style: column },
            h('label', { style: row }, h('input', { type: 'checkbox', checked: bg.status === 'ready' && value.fallbackToSession !== false, disabled: locked || !selected,
              onChange: event => { var on = event.target.checked; return save('模型回退', () => background.set('fallbackToSession', on)); } }),
              '指定模型不可用时回退到会话模型'),
            h('div', { style: note }, '仅在指定模型时生效。回退会把同一材料发给会话模型，使用其默认档位；每次检查最多额外请求一次，可能产生费用。')),
          h('div', { style: note }, '最近使用模型：' + (bg.status === 'loading' ? '读取中…' : bg.status !== 'ready' ? '不可用' : value.lastModel || '暂无记录'))) : null,
        cp.value?.lastWrite ? h('div', { style: note }, '最近写入：' + cp.value.lastWrite) : null,
        guideInCard ? h(PartsGuide, { t }) : null);
    }

    var PANEL_SECTION = "conversation.session.panel.section";
    var PANEL_ID = "agent-auto-memory-writes";
    var WRITES_PATH = "plugins/dsh-agent-auto-memory/writes";
    // The panel is a glance: three rows, then a pointer to the full list.
    var PANEL_LIMIT = 3;

    function writesUrl(sessionId) {
      var base = typeof document !== "undefined" && document.baseURI ? document.baseURI : "http://localhost/";
      try {
        var url = new URL(WRITES_PATH, base);
        url.searchParams.set("sessionId", String(sessionId));
        return url.pathname + url.search;
      } catch (e) {
        return "/" + WRITES_PATH + "?sessionId=" + encodeURIComponent(String(sessionId));
      }
    }

    function cacheRate(stats, t) {
      const { measured, readTokens, measuredInputTokens } = stats;
      if (!measured || !Number.isSafeInteger(readTokens) || !(measuredInputTokens > 0) || readTokens < 0 || readTokens > measuredInputTokens) return t('cacheUnknown');
      const percent = 100 * readTokens / measuredInputTokens;
      return (percent > 0 && percent < 0.1 ? '<0.1' : percent > 99.9 && percent < 100 ? '>99.9' : String(+percent.toFixed(1))) + '%';
    }

    function cacheDetail(stats, t) {
      const rate = cacheRate(stats, t);
      const tokens = stats.measured ? ' · ' + stats.readTokens.toLocaleString() + ' / ' + stats.measuredInputTokens.toLocaleString() + ' tokens' : '';
      return rate + tokens + ' · ' + t('cacheCoverage') + ' ' + stats.measured + '/' + stats.requests;
    }

    function cacheOverview(summary, t, scope) {
      if (!summary?.latest || !summary.total || !Array.isArray(summary.models)) return null;
      const latest = summary.latest;
      return h('details', { style: { minWidth: 0, overflowWrap: 'anywhere', fontSize: '12px' } },
        h('summary', { style: { cursor: 'pointer', lineHeight: 1.6 } },
          t('cacheTitle') + ' · ' + t(scope) + ' · ' + t('cacheRecent') + ' ',
          h('strong', null, cacheRate(latest, t)), ' · ' + t('cacheTotal') + ' ',
          h('strong', null, cacheRate(summary.total, t))),
        h('div', { style: { ...column, padding: '6px 0', fontVariantNumeric: 'tabular-nums' } },
          h('div', null, t('cacheRecent') + ' · ' + modelLabel(latest) + ' · ' + cacheDetail(latest, t)),
          h('div', null, t('cacheTotal') + ' · ' + cacheDetail(summary.total, t)),
          h('strong', null, t('cacheDetail')),
          summary.models.map(item => h('div', { key: routeKey(item) }, modelLabel(item) + ' · ' + cacheDetail(item, t))),
          h('div', { style: note }, t('cacheHelp'))));
    }

    function cacheLine(record, t) {
      return record.cache ? h('div', { style: note }, t('cacheRow') + ' · ' + t('cacheTitle') + ' ' + cacheDetail(record.cache, t)) : null;
    }

    function stampLabel(at) {
      if (typeof at !== "string" || at.length < 16) return "";
      var d = new Date(at);
      if (isNaN(d.getTime())) return "";
      var pad = function (n) { return n < 10 ? "0" + n : String(n); };
      return (d.getMonth() + 1) + "-" + pad(d.getDate()) + " " + pad(d.getHours()) + ":" + pad(d.getMinutes());
    }

    function sizeLabel(bytes) {
      if (typeof bytes !== "number" || !isFinite(bytes)) return "";
      if (bytes < 1024) return bytes + " B";
      return (Math.round(bytes / 102.4) / 10) + " KB";
    }

    function actionLabel(action, detailed) {
      var name = String(action.path || action.topic || "memory");
      var parts = name.split("/");
      var short = detailed ? name : parts[parts.length - 1] || name;
      var op = action.operation === "create" ? "新建" : "更新";
      var size = sizeLabel(action.bytes);
      return short + "（" + op + (size ? "，" + size : "") + "）";
    }

    function reasonLabel(code) {
      var reasons = {
        'no-safe-root-blocks': '根记忆超出预算，没有可安全下沉的段落',
        'root-index-over-budget': '根索引空间不足，请整理常驻内容',
        'topic-over-budget': '主题超过字节或条目上限',
        'project-root-not-found': '未定位到项目根，请核对会话工作区',
        'ambiguous-index': '索引结构有歧义，请检查重复标题或未闭合的代码块',
        'ambiguous-topic': '无法确认主题段落边界',
        'topic-isolated': '主题已隔离，恢复后可补写',
        'catalog-unavailable': '完整索引缺失或损坏，已停止改写',
        'queue-unavailable': '待写队列不可用，未确认新进度',
        'target-changed': '目标工作区变化，已阻止跨目录补写',
        'permission-denied': '目标不可写，请核对文件权限', 'storage-full': '本地存储空间不足',
        'protected-root': '目标为受保护的规则目录', 'revision-conflict': '文件版本已变化',
        'unsafe-target': '目录或目标文件类型不安全', 'entry-too-large': '单条记忆过长，不能无损拆分',
        'archive-is-read-only': '不能直接追加到归档卷', 'topic-directory-over-budget': '主题目录超过预算',
        'invalid-budget': '预算值无效', 'no-index-keywords': '无法提取有效关键词',
        'archive-name-conflict': '归档文件重名', 'too-many-volumes': '本次变更超过安全事务上限',
        'catalog-row-too-large': '单条索引过长', 'scope-overlap': '共享和项目目录重合',
        'chunk-progress-failed': '分块进度记录失败', 'no-model-selection': '未配置可用的提取模型',
        'timeout': '提取超时', 'invalid-output': '提取结果格式不正确', 'cancelled': '检查已取消',
        'rate-limit': '提取请求被限流', 'unavailable': '提取服务不可用', 'maintenance-io': '本地整理读写失败'
      };
      return Object.prototype.hasOwnProperty.call(reasons,code) ? reasons[code] : '未能完成读写，请检查本机审计记录';
    }

    function describe(record, detailed) {
      var actions = Array.isArray(record.actions) ? record.actions : [];
      var names = (detailed ? actions : actions.slice(0, 3)).map(function (action) { return actionLabel(action, detailed); }).join("、");
      if (!detailed && actions.length > 3) names += " 等 " + actions.length + " 个文件";
      if (record.kind === "inline") return "直接写入：" + names;
      if (record.kind === "maintenance") {
        if (record.indexOnly && record.outcome === 'optimized') return '已更新常用主题索引：'+names;
        return record.outcome === "optimized" ? "记忆超限，已整理：" + names
          : (record.scope === 'project' ? '项目：' : '') + '记忆超限或无法安全整理，原文未强行压缩' + (record.target ? '：'+record.target : '') + (record.reasonCode ? '；'+reasonLabel(record.reasonCode) : '');
      }
      if (record.pendingCount || record.outcome === 'partial' || record.outcome === 'error') {
        var ok = record.writtenEntries ? '已写入 '+record.writtenEntries+' 条' : names ? '已写入' : '本次未写入';
        var message = ok + (names ? '：'+names : '');
        if (record.pendingCount) {
          message += '；待补写 '+record.pendingCount+' 条（下次检查仅补写失败项）';
        } else message += '；检查或写入失败';
        var issues = (record.failures || []).slice(0,detailed ? 12 : 2).map(function (problem) {
          return (problem.scope === 'project' ? '项目' : '共享')+' / '+problem.topic+'：'+reasonLabel(problem.code);
        });
        if (!issues.length || record.reasonCode && !(record.failures || []).some(function (p) {return p.code === record.reasonCode;})) issues.unshift(reasonLabel(record.reasonCode));
        return message + '；' + issues.join('；');
      }
      if (record.outcome === "pending") return "已检查 " + record.chunksChecked + " 块，剩余待续查" + (names ? "；已写入：" + names : "");
      if (record.recovered) return '已补处理 '+record.recovered+' 条' + (names ? '；已写入：'+names : '（已存在，无需再写）');
      if (record.outcome === "no-new") return record.resumed ? "已查完剩余材料，本次无新增记忆" : "本轮无需记忆";
      if (record.outcome === "unchanged") return "已检查，已有记录无需重复写入";
      if (record.outcome === "unverified") return "旧记录，无法确认检查结果";
      if (record.outcome === "dry-run") return "仅预演，未写入";
      if (record.outcome === "incomplete") return "记忆检查未完成";
      if (record.outcome === "skipped") {
        switch (record.reasonCode) {
          case "background-unavailable": return "未检查：后台组件不可用，未向主会话发送指令";
          case "empty-transcript": return "未检查：没有可用的对话材料";
          case "turn-incomplete": return "未检查：会话轮次未完成";
          case "range-unavailable": return "未检查：无法读取完整对话范围";
          case "checkpoint-unverified": return "未检查：无法确认上一次检查点";
          case "over-budget": return "未检查：对话材料超过长度上限";
          case "chunk-size-too-small": return "未检查：单块材料上限过小";
          case "entry-limit": return "检查未完成：候选条目超过上限";
          case "already-checked": return "未重复检查：本轮已覆盖";
          default: return "未检查";
        }
      }
      if (names) return names;
      return record.outcome === "written" ? "已检查并写入" : "已检查";
    }

    var PROBE_PATH = "plugins/dsh-agent-auto-memory/panel-probe";

    /** Anonymous report of what this page computed, so a failed fetch is attributable. */
    function reportProbe(sessionId, target, status) {
      try {
        var base = typeof document !== "undefined" && document.baseURI ? document.baseURI : "";
        var url = new URL(PROBE_PATH, base || "http://localhost/");
        url.searchParams.set("base", base);
        url.searchParams.set("target", String(target || ""));
        url.searchParams.set("boot", typeof window !== "undefined" && window.__DSH_BOOT__ ? "1" : "0");
        if (status) url.searchParams.set("status", String(status));
        fetch(url.pathname + url.search, { cache: "no-store" }).catch(function () {});
      } catch (e) {}
    }

    // A projection carries no credential check of its own, so it reaches a page served
    // through any authority. The route stays as the fallback for a Host without projections.
    var WRITES_KEY = "agentAutoMemoryWrites";

    function projectedRecords(props) {
      if (typeof props.useProjection !== "function") return undefined;
      try { return props.useProjection(WRITES_KEY); } catch (e) { return undefined; }
    }

    function WritesSection(props, t) {
      var sessionId = props.sessionId;
      var projected = projectedRecords(props);
      var box = react.useState({ status: "idle", records: [], error: "" });
      var state = box[0];
      var setState = box[1];
      react.useEffect(function () {
        if (!sessionId) return undefined;
        // A projection value is pushed by the Host; reading it needs no request at all.
        if (Array.isArray(projected)) {
          setState({ status: "ready", records: projected, error: "" });
          return undefined;
        }
        var stopped = false;
        var load = function () {
          fetch(writesUrl(sessionId), { cache: "no-store" })
            .then(function (response) {
              if (!response.ok) throw new Error("HTTP " + response.status);
              return response.json();
            })
            .then(function (body) {
              if (stopped) return;
              var records = body && Array.isArray(body.records) ? body.records : [];
              setState({ status: "ready", records: records, error: "" });
            })
            .catch(function (error) {
              if (stopped) return;
              var message = String(error && error.message ? error.message : error);
              reportProbe(sessionId, writesUrl(sessionId), message);
              setState({ status: "failed", records: [], error: message });
            });
        };
        load();
        var timer = setInterval(load, 8000);
        return function () { stopped = true; clearInterval(timer); };
      }, [sessionId, projected]);
      if (!sessionId) return null;
      var rows = state && Array.isArray(state.records) ? state.records : [];
      var status = state && state.status ? state.status : "idle";
      if (status === "failed") {
        return h("div", { style: { opacity: 0.7, fontSize: "12px" } }, "记忆记录读取失败：" + (state && state.error ? state.error : "未知错误"));
      }
      if (!rows.length) {
        return h("div", { style: { opacity: 0.65, fontSize: "12px" } }, status === "ready" ? "本会话还没有记忆记录" : "读取中…");
      }
      var shownRows = rows.slice(0, PANEL_LIMIT);
      return h("div", { style: { display: "flex", flexDirection: "column", gap: "6px" } },
        cacheOverview(rows[0].cacheSummary, t, 'cacheSession'),
        shownRows.map(function (record, index) {
          return h("div", { key: "amem-write-" + index, style: { fontSize: "12px", lineHeight: "1.5" } },
            h("div", { style: { opacity: 0.75 } }, (stampLabel(record.at) || "—") + (record.turn != null ? " · 第 " + record.turn + " 轮" : "")),
            cacheLine(record, t),
            h("div", { style: record.kind === "check" ? { opacity: 0.75 } : null }, describe(record, false)));
        }),
        rows.length > PANEL_LIMIT
          ? h("div", { style: { opacity: 0.7, fontSize: "12px" } }, "仅显示最近三条，更多见插件页「自动记忆」")
          : null);
    }
    // The plugin page shows the full history; it reads the local route directly and
    // deliberately does not support a reverse-proxied page (that route requires auth).
    var DETAIL_SECTION = "plugins.detail.section";
    var DETAIL_LIMIT = 30;

    function detailUrl(before) {
      var base = typeof document !== "undefined" && document.baseURI ? document.baseURI : "http://localhost/";
      try {
        var url = new URL(WRITES_PATH, base);
        url.searchParams.set("all", "1");
        url.searchParams.set("limit", String(DETAIL_LIMIT));
        if (before !== null) url.searchParams.set("before", String(before));
        return url.pathname + url.search;
      } catch (e) {
        return "/" + WRITES_PATH + "?all=1&limit=" + DETAIL_LIMIT + (before === null ? "" : "&before=" + before);
      }
    }

    function WritesHistory(props, t) {
      var subject = props.subject;
      return subject && subject.pkg && subject.pkg.name === BUNDLE ? h(HistoryPages, { t }) : null;
    }

    function HistoryPages({ t }) {
      var navigation = react.useState([null]);
      var trail = navigation[0];
      var setTrail = navigation[1];
      var before = trail[trail.length - 1];
      var attempts = react.useState(0);
      var attempt = attempts[0];
      var setAttempt = attempts[1];
      var box = react.useState(null);
      var state = box[0];
      var setState = box[1];
      react.useEffect(function () {
        var stopped = false;
        var controller = new AbortController();
        fetch(detailUrl(before), { cache: "no-store", signal: controller.signal })
          .then(function (response) {
            if (!response.ok) throw new Error("HTTP " + response.status);
            return response.json();
          })
          .then(function (body) {
            if (stopped) return;
            if (!body || body.scope !== "all" || !Array.isArray(body.records)) throw new Error("返回格式不正确");
            var next = Number.isSafeInteger(body.nextBefore) && body.nextBefore > 0 && (before === null || body.nextBefore < before) ? body.nextBefore : null;
            setState({ before: before, attempt: attempt, records: body.records, next: next, cacheSummary: body.cacheSummary });
          })
          .catch(function (error) {
            if (stopped) return;
            setState({ before: before, attempt: attempt, error: String(error && error.message ? error.message : error) });
          });
        return function () { stopped = true; controller.abort(); };
      }, [before, attempt]);
      var result = state && state.before === before && state.attempt === attempt ? state : null;
      var rows = result && result.records ? result.records : [];
      return h("section", { style: { display: "flex", flexDirection: "column", gap: "6px", marginTop: "12px" } },
        h("h4", { style: { margin: 0, fontSize: "13px" } }, "记忆写入记录"),
        cacheOverview(result?.cacheSummary, t, 'cacheAll'),
        h("div", { role: "status", style: { opacity: 0.75, fontSize: "12px" } }, "全部会话 · 第 " + trail.length + " 页" + (!result ? " · 读取中…" : result.error ? "" : " · 本页 " + rows.length + " 条")),
        result && result.error
          ? h("div", { role: "alert", style: { fontSize: "12px" } }, "读取失败：" + result.error + "。请在已登录的本机桌面窗口查看。")
          : !result
            ? null
            : rows.length === 0
              ? h("div", { style: { opacity: 0.75, fontSize: "12px" } }, trail.length === 1 ? "还没有记忆记录" : "本页没有记录")
              : h("div", { style: { display: "flex", flexDirection: "column", gap: "4px" } },
                  rows.map(function (record, index) {
                    return h("div", { key: "amem-detail-" + index, style: { fontSize: "12px", lineHeight: "1.5" } },
                      h("div", { style: { opacity: 0.7 } },
                        (stampLabel(record.at) || "—")
                        + (record.turn != null ? " · 第 " + record.turn + " 轮" : "")
                        + (record.sessionId ? " · " + String(record.sessionId).slice(0, 20) : "")),
                      record.model ? h('div', { style: note }, '模型：' + modelLabel(record)) : null,
                      cacheLine(record, t),
                      h("div", { style: { overflowWrap: "anywhere" } }, describe(record, true)));
                  })),
        h("div", { style: { display: "flex", gap: "8px", flexWrap: "wrap" } },
          h("button", { type: "button", disabled: trail.length < 2, onClick: function () { setTrail(function (old) { return old.length > 1 ? old.slice(0, -1) : old; }); } }, "上一页"),
          h("button", { type: "button", disabled: !result || !result.next, onClick: function () {
            if (result && result.next) setTrail(function (old) { return old[old.length - 1] === before ? old.concat(result.next) : old; });
          } }, "下一页（更早）"),
          result && result.error ? h("button", { type: "button", onClick: function () { setAttempt(function (n) { return n + 1; }); } }, "重试") : null));
    }

    var registeredEntry = null;

    function apply(ctx) {
      var slots = ctx.slots;
      if (!slots || typeof slots.register !== "function") return;
      var background = ctx.configForms.get('agent-auto-memory-background');
      var locale = typeof ctx.get === 'function' ? ctx.get('locale') : ctx.locale;
      var translate = key => labels.zh[key];
      if (locale?.register && locale?.bind && typeof ctx.effect === 'function') {
        const namespace = BUNDLE + '.preferences';
        ctx.effect(() => locale.register(namespace, labels), 'auto-memory settings translations');
        translate = locale.bind(namespace);
      }
      var settings = {
        t: translate,
        parts: () => readParts(ctx.remote),
        watchParts: function (fn) {
          try {
            const stop = ctx.remote.$on?.('plugin-manager/changed', fn);
            return typeof stop === 'function' ? stop : undefined;
          } catch { return undefined; }
        },
        background: background,
        checkpoint: ctx.configForms.get('agent-auto-memory-checkpoint'),
        grant: ctx.configForms.get('agent-auto-memory-workspace-grant'),
        load: function () { return readCatalog(ctx.remote.models); },
        chooseModel: function (key, revision) {
          var [provider, model] = key ? JSON.parse(key) : ['', ''];
          return background.mutate([
            { op: 'set', path: ['model'], value: { provider: provider, model: model } },
            { op: 'set', path: ['reasoningEffort'], value: '' },
          ], revision);
        },
      };
      // The Host renders this slot after all forms, immediately before the component switches.
      let guideMounted = false;
      if (typeof slots.inject === 'function') {
        try {
          slots.inject(PARTS_SEAT, () => {
            const remove = slots.register({ name: PARTS_SEAT, id: 'agent-auto-memory-parts', order: 100 },
              function BundleParts({ subject }) {
                return subject?.kind === 'bundle' && subject.pkg?.name === BUNDLE ? h(PartsGuide, { t: translate }) : null;
              });
            guideMounted = true;
            return () => { guideMounted = false; remove(); };
          });
        } catch { /* Older Hosts can still show the guide at the bottom of the bundle form. */ }
      }
      var inject = function () { return { ...settings, guideInCard: !guideMounted }; };
      var dispose;
      var done = false;
      function seatReady() {
        if (typeof slots.spec !== "function") return true;
        try { return slots.spec(SEAT) !== undefined; } catch (e) { return false; }
      }
      function tryRegister() {
        if (done || registeredEntry) return;
        if (!seatReady()) return;
        try {
          const main = slots.register({ name: SEAT, key: BUNDLE, inject: inject }, Card);
          let component;
          // Support both the bundle page and the checkpoint's own settings page.
          try {
            component = slots.register({ name: 'plugins.row.config', key: BUNDLE + '#agent-auto-memory-checkpoint',
              inject: () => ({ ...settings, compact: true }) }, function CheckpointPage(props) {
              return props.view === 'summary' ? settings.t('checkpoint') : h(Card, props);
            });
          } catch { /* Older Hosts only offer the bundle slot. */ }
          dispose = function () {
            if (registeredEntry === dispose) registeredEntry = null;
            if (typeof component === 'function') component();
            if (typeof main === 'function') main();
          };
          registeredEntry = dispose;
          done = true;
        } catch (e) {
          var message = String(e && e.message ? e.message : e);
          if (message.indexOf('already has an entry') >= 0) { done = true; return; }
          done = false;
          try { console.warn("[amem-card] register failed", message); } catch (_) {}
        }
      }
      if (typeof ctx.on === "function") {
        try { ctx.on("slots/changed", tryRegister); } catch (e) {}
      }
      tryRegister();

      // Session panel: what the background writer recorded for this Session.
      if (typeof slots.inject === "function") {
        var mountPanel = function () {
          return slots.inject(PANEL_SECTION, function () {
            return slots.register({
              name: PANEL_SECTION,
              id: PANEL_ID,
              order: 260,
              label: function () { return "记忆写入"; },
            }, function SessionMemory(props) { return WritesSection(props, translate); });
          });
        };
        var panelDispose;
        try { panelDispose = mountPanel(); } catch (e) {
          try { console.warn("[amem-panel] section failed", String(e && e.message ? e.message : e)); } catch (_) {}
        }
        if (typeof ctx.effect === "function" && typeof panelDispose === "function") {
          ctx.effect(function () { return panelDispose; }, "auto-memory session panel section");
        }
        // The plugin page carries the full history the panel truncates.
        try {
          var detailDispose = slots.inject(DETAIL_SECTION, function () {
            return slots.register({ name: DETAIL_SECTION, id: PANEL_ID + "-history" }, props => WritesHistory(props, translate));
          });
          if (typeof ctx.effect === "function" && typeof detailDispose === "function") {
            ctx.effect(function () { return detailDispose; }, "auto-memory plugin history section");
          }
        } catch (e) {
          try { console.warn("[amem-detail] section failed", String(e && e.message ? e.message : e)); } catch (_) {}
        }
      }
      if (typeof ctx.effect === "function") {
        if (!done) {
          var timer = setTimeout(tryRegister, 400);
          ctx.effect(function () { return function () { clearTimeout(timer); if (typeof dispose === "function") dispose(); }; }, "auto-memory settings card");
        } else if (typeof dispose === "function") {
          ctx.effect(function () { return dispose; }, "auto-memory settings card");
        }
      }
    }

    exports.name = "agent-auto-memory-client";
    exports.inject = ['slots', 'configForms', 'remote', 'remote.models'];
    exports.apply = apply;
    return module.exports;
  },
});
