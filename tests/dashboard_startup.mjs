import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { runInNewContext } from "node:vm";

const html = readFileSync(new URL("../src/mcp/dashboard_app.html", import.meta.url), "utf8");
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1]
  .replace("__YACLI_VERSION__", "test")
  .replace("__YACLI_BOOTSTRAP__", "{}");

// Run the embedded script with a minimal DOM and an in-process MCP Apps host.
async function startDashboard({ rejectHandshake = false, failBinding } = {}) {
  const handlers = new Map();
  function element(id) {
    return {
      value: "",
      dataset: {},
      children: [],
      appendChild() {},
      scrollIntoView() {},
      prepend(item) { this.lastEvent = item.innerHTML; },
      addEventListener(type, handler) {
        if (failBinding && id === failBinding) throw new Error("Cannot bind button");
        if (type === "click") handlers.set(id, handler);
      },
    };
  }
  const nodes = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(([, id]) => [id, element(id)]));

  const document = {
    body: element(),
    createElement: () => element(),
    getElementById: id => nodes.get(id),
    querySelectorAll: () => [],
  };
  const calls = [];
  const window = new EventTarget();
  window.parent = {
    postMessage({ id, method, params }) {
      calls.push(method === "tools/call" ? params.name : method);
      if (id === undefined) return;
      const result = {
        "ui/initialize": { hostContext: {}, hostCapabilities: {} },
        "tools/list": { tools: [] },
        "prompts/list": { prompts: [] },
        "tools/call": { content: [] },
      }[method];
      const response = rejectHandshake && method === "ui/initialize"
        ? { error: { message: "Host rejected initialization" } }
        : { result };
      const data = { jsonrpc: "2.0", id, ...response };
      queueMicrotask(() => window.dispatchEvent(new MessageEvent("message", { data })));
    },
  };
  runInNewContext(script, { document, window, URLSearchParams }, { filename: "dashboard_app.html" });
  await setImmediate();
  return {
    calls,
    handlers,
    status: nodes.get("session-state").textContent,
    lastEvent: nodes.get("event-log").lastEvent,
  };
}

test("dashboard binds workflow actions and requests a snapshot after the handshake", async () => {
  const { calls, handlers, status, lastEvent } = await startDashboard();
  assert.equal(status, "Dashboard snapshot refreshed", lastEvent);
  assert.equal(typeof handlers.get("action-open-workflow-next"), "function");
  assert.equal(typeof handlers.get("action-apply-workflow-next"), "function");
  assert.ok(calls.includes("ui/notifications/initialized"));
  assert.ok(calls.includes("yacli.app.snapshot"));
});

test("host rejection stops initialization before requesting data", async () => {
  const { calls, status } = await startDashboard({ rejectHandshake: true });
  assert.equal(status, "Host handshake failed");
  assert.deepEqual(calls, ["ui/initialize"]);
});

test("a binding failure after the handshake is a dashboard error", async () => {
  const { calls, status, lastEvent } = await startDashboard({ failBinding: "action-open-workflow-next" });
  assert.ok(calls.includes("ui/notifications/initialized"));
  assert.equal(status, "Dashboard initialization failed");
  assert.match(lastEvent, /Cannot bind button/);
});
