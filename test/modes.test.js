import assert from "node:assert/strict";
import test from "node:test";
import { start } from "./helper.js";

test("each mode offers only its own tools", async () => {
  const names = {};
  await Promise.all(["readonly", "standard", "full"].map(async (m) => {
    const s = await start(m, m === "full" ? { disabledTools: ["mouse"] } : {});
    try { const { tools } = await s.client.listTools(); names[m] = tools.map((t) => t.name); if (m === "readonly") assert.ok(tools.every((t) => t.annotations.readOnlyHint)); }
    finally { await s.stop(); }
  }));
  console.log(Object.entries(names).map(([m, n]) => `${m}: ${n.length}`).join(", "));
  assert.ok(!names.readonly.includes("write_file"));
  for (const t of ["run_powershell", "power", "type_text", "install_package"]) { assert.ok(!names.standard.includes(t)); assert.ok(names.full.includes(t)); }
  assert.ok(!names.full.includes("mouse"));
});
