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

    function formOf(ctx) {
      try {
        var forms = ctx.get ? ctx.get("configForms") : undefined;
        if (!forms || typeof forms.get !== "function") return undefined;
        return forms.get(ENTRY) || undefined;
      } catch (e) {
        return undefined;
      }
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
      var pending = !form || !snapshot || snapshot.status === "loading";
      var toggle = function (event) {
        var next = event.target.checked;
        if (!form || typeof form.set !== "function") return;
        try { form.set("receipt", next); } catch (e) {}
      };
      return h("div", { style: { display: "flex", flexDirection: "column", gap: "6px" } },
        h("label", { style: { display: "flex", alignItems: "center", gap: "8px", cursor: pending ? "default" : "pointer" } },
          h("input", { type: "checkbox", checked: enabled, disabled: pending, onChange: toggle }),
          h("span", null, "下一轮开头告知“已后台记入 …”")),
        h("div", { style: { opacity: 0.65, fontSize: "12px" } }, "关闭后后台仍静默写入，只是不再在对话里留回执。"));
    }

    function apply(ctx) {
      var slots = ctx.slots;
      if (!slots || typeof slots.register !== "function") return;
      var form = formOf(ctx);
      var inject = function () { return { form: form }; };
      var seat = null;
      if (typeof slots.spec === "function") {
        if (slots.spec("plugins.bundle.config") !== undefined) seat = "plugins.bundle.config";
        else if (slots.spec("web-ui.plugin.item") !== undefined) seat = "web-ui.plugin.item";
      }
      var dispose;
      try {
        if (seat === "web-ui.plugin.item") {
          dispose = slots.register({ name: seat, id: NS, locale: NS, inject: inject }, Card);
        } else {
          dispose = slots.register({ name: "plugins.bundle.config", key: BUNDLE, inject: inject }, Card);
        }
      } catch (e) {
        try { console.warn("[dsh-agent-auto-memory] card registration failed", e); } catch (_) {}
        return;
      }
      if (typeof ctx.effect === "function" && typeof dispose === "function") {
        ctx.effect(function () { return dispose; }, "auto-memory settings card");
      }
    }

    exports.name = "agent-auto-memory-client";
    exports.inject = ["slots"];
    exports.apply = apply;
    return module.exports;
  },
});
