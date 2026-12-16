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
    var column = { display: 'grid', gridTemplateColumns: 'minmax(0, 1fr)', gap: '6px' };
    var note = { fontSize: '12px', lineHeight: 1.5, opacity: 0.78, overflowWrap: 'anywhere' };
    var row = { display: 'flex', alignItems: 'center', gap: '8px' };
    var field = { width: '100%', minWidth: 0, boxSizing: 'border-box', font: 'inherit', color: 'inherit',
      background: 'transparent', padding: '6px 8px', border: '1px solid color-mix(in srgb, currentColor 25%, transparent)', borderRadius: '6px' };

    function routeKey(route) {
      return route && route.provider && route.model ? JSON.stringify([route.provider, route.model]) : '';
    }

    function useForm(form) {
      return react.useSyncExternalStore(
        react.useCallback(function (notify) { return form.subscribe(notify); }, [form]),
        react.useCallback(function () { return form.getSnapshot(); }, [form]));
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

    function useCatalog(load, generation) {
      var [catalog, setCatalog] = react.useState({ groups: [], loading: true });
      react.useEffect(function () {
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
      }, [load, generation]);
      return catalog;
    }

    function modelLabel(record) {
      if (!record.model) return '';
      var route = (record.provider ? record.provider + '/' : '') + record.model + (record.modelRequestFailed ? '（请求失败）' : '');
      if (!record.modelFallback) return route;
      var causes = { 'rate-limit': '限流', timeout: '超时', 'invalid-output': '结果无效' };
      return (record.preferredModel || '指定模型') + '（' + (causes[record.modelFallbackReason] || '不可用') + '）→ ' + route;
    }

    function Card({ background, checkpoint, load, chooseModel }) {
      var bg = useForm(background);
      var cp = useForm(checkpoint);
      var [generation, reload] = react.useState(0);
      var [saving, setSaving] = react.useState(false);
      var [feedback, setFeedback] = react.useState(null);
      var catalog = useCatalog(load, generation);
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
          setFeedback({ text: label + '已保存。' });
        } catch {
          setFeedback({ error: true, text: label + '未保存，请确认设置可写，刷新页面后重试。' });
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
        h('label', { style: row }, h('input', { type: 'checkbox', checked: cp.status === 'ready' && cp.value?.receipt !== false,
          disabled: saving || cp.status !== 'ready' || !cp.writable,
          onChange: event => { var on = event.target.checked; return save('回执设置', () => checkpoint.set('receipt', on)); } }),
          '下一轮开头告知已后台记入的内容'),
        cp.status !== 'ready' || !cp.writable ? h('div', { style: note }, cp.status === 'loading' ? '正在读取回执设置…'
          : cp.status === 'ready' ? '回执设置为只读。' : '回执设置不可用，请确认检查点组件已启用。') : null,
        saving || feedback ? h('div', { role: feedback?.error ? 'alert' : 'status', style: feedback?.error ? { fontWeight: 600 } : note },
          saving ? '正在保存…' : feedback.text) : null,
        h('div', { style: note }, '最近使用模型：' + (bg.status === 'loading' ? '读取中…' : bg.status !== 'ready' ? '不可用' : value.lastModel || '暂无记录')),
        cp.value?.lastWrite ? h('div', { style: note }, '最近写入：' + cp.value.lastWrite) : null);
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

    function WritesSection(props) {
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
        shownRows.map(function (record, index) {
          return h("div", { key: "amem-write-" + index, style: { fontSize: "12px", lineHeight: "1.5" } },
            h("div", { style: { opacity: 0.75 } }, (stampLabel(record.at) || "—") + (record.turn != null ? " · 第 " + record.turn + " 轮" : "")),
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

    function WritesHistory(props) {
      var subject = props.subject;
      return subject && subject.pkg && subject.pkg.name === BUNDLE ? h(HistoryPages) : null;
    }

    function HistoryPages() {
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
            setState({ before: before, attempt: attempt, records: body.records, next: next });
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
      var settings = {
        background: background,
        checkpoint: ctx.configForms.get('agent-auto-memory-checkpoint'),
        load: function () { return readCatalog(ctx.remote.models); },
        chooseModel: function (key, revision) {
          var [provider, model] = key ? JSON.parse(key) : ['', ''];
          return background.mutate([
            { op: 'set', path: ['model'], value: { provider: provider, model: model } },
            { op: 'set', path: ['reasoningEffort'], value: '' },
          ], revision);
        },
      };
      var inject = function () { return settings; };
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
          dispose = slots.register({ name: SEAT, key: BUNDLE, inject: inject }, Card);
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
            }, WritesSection);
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
            return slots.register({ name: DETAIL_SECTION, id: PANEL_ID + "-history" }, WritesHistory);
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
