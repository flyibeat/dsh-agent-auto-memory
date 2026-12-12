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
