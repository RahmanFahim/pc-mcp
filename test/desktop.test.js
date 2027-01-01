import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test, { after, before } from "node:test";
import { start } from "./helper.js";

let s; const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
before(async () => { s = await start("full"); });
after(() => s.stop());
const ps = (c) => execFileSync("powershell.exe", ["-NoProfile", "-STA", "-Command", c], { encoding: "utf8" }).trim();

test("screenshot is a PNG", async () => {
  const r = await s.raw("screenshot", { max_width: 640 });
  assert.ok(!r.isError, r.content[0].text);
  assert.equal(Buffer.from(r.content[0].data, "base64").subarray(1, 4).toString(), "PNG");
  assert.equal(JSON.parse(r.content[1].text).width, 640);
});
test("sound, notification, speech", async () => {
  const v = await s.ok("volume", {});
  assert.deepEqual(await s.ok("volume", { level: v.level, muted: v.muted }), v);
  await s.ok("notify", { title: "pc-mcp test", message: "Notifications work <&>" });
  await s.ok("speak", { text: "." });
});
test("brightness", async (t) => {
  const r = await s.raw("brightness", {});
  if (r.isError) { assert.match(r.content[0].text, /does not support/); t.skip("display has no software brightness"); }
});
test("clipboard", async (t) => {
  // Only plain text can be put back exactly, so leave anything else alone.
  const kind = ps("Add-Type -A System.Windows.Forms; $f=@([Windows.Forms.Clipboard]::GetDataObject().GetFormats($false)); if(-not $f){'empty'}elseif(-not ($f | ? {$_ -notin 'UnicodeText','Text','System.String','OEMText','Locale'})){'text'}else{'other'}");
  if (kind === "other") return t.skip("clipboard holds rich content");
  const old = kind === "text" ? (await s.ok("read_clipboard")).text : "";
  try { await s.ok("set_clipboard", { text: "héllo\n€" }); assert.equal((await s.ok("read_clipboard")).text.replace(/\r/g, ""), "héllo\n€"); }
  finally { if (old) await s.ok("set_clipboard", { text: old }); else ps("Add-Type -A System.Windows.Forms; [Windows.Forms.Clipboard]::Clear()"); }
});
test("open, type in, and close an app", async (t) => {
  const mine = async () => (await s.ok("list_windows")).find((w) => w.app === "charmap");
  if (await mine()) return t.skip("Character Map is already open");
  await s.ok("open_app", { name: "Character Map" });
  let w; for (let i = 0; i < 10 && !(w = await mine()); i++) await sleep(300);
  assert.ok(w, "window appeared");
  try {
    await s.ok("window_control", { pid: w.pid, action: "minimize" });
    await s.fails("type_text", { pid: w.pid, text: "a" }, /not in front/);
    const f = await s.raw("window_control", { pid: w.pid, action: "focus" });
    if (!f.isError) await s.ok("type_text", { pid: w.pid, keys: "{TAB}" });
    else t.diagnostic(`focus: ${f.content[0].text}`);
  } finally { await s.ok("window_control", { pid: w.pid, action: "close" }); }
  await sleep(500); assert.ok(!(await mine()), "window closed");
});
test("stop_process needs the matching name", async () => {
  const c = spawn("ping.exe", ["-n", "60", "127.0.0.1"], { stdio: "ignore", windowsHide: true });
  const gone = new Promise((r) => c.on("exit", r));
  await s.fails("stop_process", { pid: c.pid, name: "notepad" }, /not notepad/);
  await s.ok("stop_process", { pid: c.pid, name: "PING" }); await gone;
});
test("run_powershell: output, errors, exit code, timeout", async () => {
  assert.match((await s.ok("run_powershell", { script: "'héllo \"q\"'; Get-Location", cwd: s.work })).stdout, /héllo "q"/);
  const bad = await s.ok("run_powershell", { script: "cmd /c exit 3" }); assert.equal(bad.exit_code, 3);
  assert.match((await s.ok("run_powershell", { script: "throw 'boom'" })).stderr, /boom/);
  const t0 = Date.now(); const slow = await s.ok("run_powershell", { script: "Start-Sleep 30", timeout_seconds: 2 });
  assert.ok(slow.timed_out && Date.now() - t0 < 10000);
});
test("mouse: move to where the pointer already is", async () => {
  const [x, y] = ps("Add-Type -A System.Windows.Forms; $p=[Windows.Forms.Cursor]::Position; \"$($p.X),$($p.Y)\"").split(",").map(Number);
  await s.ok("mouse", { x, y, action: "move" });
});
test("unsafe input is refused", async () => {
  await s.fails("open_url", { url: "file:///C:/Windows/System32/calc.exe" }, /Only http/);
  fs.writeFileSync(path.join(s.work, "x.bat"), "echo");
  await s.fails("open_path", { path: path.join(s.work, "x.bat") }, /Only folders/);
  await s.fails("ping", { host: "-t" }, /./);
  await s.fails("install_package", { id: "--all" }, /./);
  await s.fails("service_control", { name: "no-such-service", action: "stop" }, /No service/);
  await s.fails("open_app", { name: "zzz-no-such-app" }, /No Start menu app/);
});
