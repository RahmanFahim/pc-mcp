import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { start } from "./helper.js";

let s;
before(async () => { s = await start("readonly"); });
after(() => s.stop());

test("information tools", { concurrency: 4 }, async (t) => {
  const check = (name, args, ok) => t.test(name, async () => { const r = await s.ok(name, args); assert.ok(ok(r), JSON.stringify(r).slice(0, 300)); });
  await Promise.all([
    check("system_info", {}, (r) => r.memory_gb > 0 && r.drives.length),
    check("list_processes", { name: "node" }, (r) => r.length && r[0].pid),
    check("network_info", {}, (r) => r.adapters && r.listening),
    check("ping", { host: "127.0.0.1" }, (r) => r.reachable),
    check("list_services", { name: "EventLog" }, (r) => r[0].state === "Running"),
    check("event_log", { hours: 168, limit: 3 }, Array.isArray),
    check("startup_items", {}, (r) => r.programs && r.tasks),
    check("installed_apps", {}, (r) => r.length > 3),
    check("search_packages", { query: "7zip" }, (r) => /7zip\.7zip/.test(r.output)),
    check("list_updates", {}, (r) => r.output.length > 0),
    check("list_windows", {}, Array.isArray),
  ]);
});
