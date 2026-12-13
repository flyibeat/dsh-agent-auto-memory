window.__ModuleLoader__.load({
  id: "dsh-agent-auto-memory",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
    var react = require("react");
    var h = react.createElement;
    var NS = "agent-auto-memory";
    var BUNDLE = "dsh-agent-auto-memory";
    var ENTRY = "agent-auto-memory-root";
    var SEAT = "plugins.bundle.config";

    function usable(candidate) {
      return candidate && typeof candidate.getSnapshot === "function" && typeof candidate.set === "function";
    }

    function collect(ctx) {
      var out = [];
      var forms = ctx.configForms;
      if (!forms) console.log("[amem-card] configForms missing");
      if (forms && typeof forms.get === "function") {
        var ids = ["agent-auto-memory-checkpoint", ENTRY, NS, "agent-auto-memory-writer"];
        for (var i = 0; i < ids.length; i += 1) {
          try { var one = forms.get(ids[i]); if (usable(one)) out.push(one); } catch (e) {}
        }
        try {
          var desc = forms.describe().getSnapshot();
          var rows = (desc && desc.view && desc.view.namespaces) || [];
          console.log("[amem-card] forms true, ns", JSON.stringify(rows.map(function (r) { return r.ns; })));
          for (var j = 0; j < rows.length; j += 1) {
            var id = rows[j].ns;
            if (typeof id === "string" && id.indexOf("agent-auto-memory") === 0) {
              try { var two = forms.get(id); if (usable(two)) out.push(two); } catch (e) {}
            }
          }
        } catch (e) {}
      }
      var web = ctx.get && ctx.get("webUiSettings");
      if (web && typeof web.bind === "function") {
        try { var bound = web.bind({ namespace: NS }); if (usable(bound)) out.push(bound); } catch (e) {}
      }
      return out[0];
    }

    function Card(props) {
      var form = props.form;
      var tick = react.useState(0);
      var bump = tick[1];
      react.useEffect(function () {
        if (!form || typeof form.subscribe !== "function") return undefined;
        return form.subscribe(function () { bump(function (n) { return n + 1; }); });
      }, [form]);
      var snapshot = form && typeof form.getSnapshot === "function" ? form.getSnapshot() : undefined;
      var value = (snapshot && snapshot.value) || {};
      var enabled = value.receipt !== false;
      var busy = !!form && !!snapshot && snapshot.status === "loading";
      var toggle = function (event) {
        var next = event.target.checked;
        if (!form || typeof form.set !== "function") return;
        try { form.set("receipt", next); } catch (e) {}
      };
      var hint = form
        ? (busy ? "正在读取设置…" : "关闭后后台仍静默写入，只是不再在对话里留回执。")
        : "设置服务未就绪：开关暂时不可用，回执仍按默认开启。";
      return h("div", { style: { display: "flex", flexDirection: "column", gap: "6px", padding: "4px 0" } },
        h("label", { style: { display: "flex", alignItems: "center", gap: "8px", cursor: form ? "pointer" : "default", opacity: form ? 1 : 0.6 } },
          h("input", { type: "checkbox", checked: enabled, disabled: !form, onChange: toggle }),
          h("span", null, "下一轮开头告知“已后台记入 …”")),
        h("div", { style: { opacity: 0.65, fontSize: "12px" } }, hint),
        value.lastWrite ? h("div", { style: { opacity: 0.8, fontSize: "12px" } }, "最近写入：" + value.lastWrite) : null);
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

    function actionLabel(action) {
      var name = String(action.path || action.topic || "memory");
      var parts = name.split("/");
      var short = parts[parts.length - 1] || name;
      var op = action.operation === "create" ? "新建" : "更新";
      var size = sizeLabel(action.bytes);
      return short + "（" + op + (size ? "，" + size : "") + "）";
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
      var hidden = rows.length - shownRows.length;
      return h("div", { style: { display: "flex", flexDirection: "column", gap: "6px" } },
        shownRows.map(function (record, index) {
          var actions = Array.isArray(record.actions) ? record.actions : [];
          var shown = actions.slice(0, 3).map(actionLabel).join("、");
          var more = actions.length > 3 ? " 等 " + actions.length + " 个文件" : "";
          // Three outcomes share this list: a write, a tool write, and a check that found nothing.
          var body;
          if (record.kind === "check") {
            body = record.outcome === "no-new" ? "本轮无需记忆" : "已检查";
          } else if (record.kind === "inline") {
            body = "直接写入：" + shown;
          } else {
            body = shown + more;
          }
          return h("div", { key: "amem-write-" + index, style: { fontSize: "12px", lineHeight: "1.5" } },
            h("div", { style: { opacity: 0.75 } }, (stampLabel(record.at) || "—") + (record.turn != null ? " · 第 " + record.turn + " 轮" : "")),
            h("div", { style: record.kind === "check" ? { opacity: 0.65 } : null }, body));
        }),
        // The rest lives on the plugin page: the panel stays a glance.
        hidden > 0
          ? h("div", { style: { opacity: 0.6, fontSize: "12px" } }, "另有 " + hidden + " 条，详见插件页「自动记忆」")
          : null);
    }
    // The plugin page shows the full history; it reads the local route directly and
    // deliberately does not support a reverse-proxied page (that route requires auth).
    var DETAIL_SECTION = "plugins.detail.section";
    var DETAIL_LIMIT = 30;

    function detailUrl() {
      var base = typeof document !== "undefined" && document.baseURI ? document.baseURI : "http://localhost/";
      try {
        var url = new URL(WRITES_PATH, base);
        url.searchParams.set("all", "1");
        url.searchParams.set("limit", String(DETAIL_LIMIT));
        return url.pathname + url.search;
      } catch (e) {
        return "/" + WRITES_PATH + "?all=1&limit=" + DETAIL_LIMIT;
      }
    }

    function describe(record) {
      var actions = Array.isArray(record.actions) ? record.actions : [];
      if (record.kind === "check") return record.outcome === "no-new" ? "本轮无需记忆" : "已检查";
      var names = actions.slice(0, 3).map(actionLabel).join("、");
      var rest = actions.length > 3 ? " 等 " + actions.length + " 个文件" : "";
      return (record.kind === "inline" ? "直接写入：" : "") + names + rest;
    }

    function WritesHistory(props) {
      var subject = props.subject;
      // The subject is a discriminated union: a bundle page, one row's page, or an official item.
      var name = subject && subject.pkg && typeof subject.pkg.name === "string" ? subject.pkg.name : undefined;
      var box = react.useState({ status: "idle", records: [], error: "" });
      var state = box[0];
      var setState = box[1];
      react.useEffect(function () {
        if (name !== BUNDLE) return undefined;
        var stopped = false;
        fetch(detailUrl(), { cache: "no-store" })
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
            setState({ status: "failed", records: [], error: String(error && error.message ? error.message : error) });
          });
        return function () { stopped = true; };
      }, [name]);
      if (name !== BUNDLE) return null;
      var rows = state.records || [];
      return h("section", { style: { display: "flex", flexDirection: "column", gap: "6px", marginTop: "12px" } },
        h("h4", { style: { margin: 0, fontSize: "13px" } }, "记忆写入记录（最近 " + DETAIL_LIMIT + " 条）"),
        state.status === "failed"
          ? h("div", { style: { opacity: 0.7, fontSize: "12px" } }, "读取失败：" + state.error + "（本页需要桌面窗口或回环访问）")
          : state.status !== "ready"
            ? h("div", { style: { opacity: 0.65, fontSize: "12px" } }, "读取中…")
            : rows.length === 0
              ? h("div", { style: { opacity: 0.65, fontSize: "12px" } }, "还没有任何记忆写入记录")
              : h("div", { style: { display: "flex", flexDirection: "column", gap: "4px" } },
                  rows.map(function (record, index) {
                    return h("div", { key: "amem-detail-" + index, style: { fontSize: "12px", lineHeight: "1.5" } },
                      h("div", { style: { opacity: 0.7 } },
                        (stampLabel(record.at) || "—")
                        + (record.turn != null ? " · 第 " + record.turn + " 轮" : "")
                        + (record.sessionId ? " · " + String(record.sessionId).slice(0, 20) : "")),
                      h("div", { style: record.kind === "check" ? { opacity: 0.65 } : null }, describe(record)));
                  })));
    }

    var registeredEntry = null;

    function apply(ctx) {
      var slots = ctx.slots;
      if (!slots || typeof slots.register !== "function") return;
      var form;
      try { form = collect(ctx); } catch (e) {}
      console.log("[amem-card] form", !!form);
      var inject = function () { return { form: form }; };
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
    exports.inject = ["slots", "configForms"];
    exports.apply = apply;
    return module.exports;
  },
});
