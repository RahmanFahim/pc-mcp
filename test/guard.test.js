import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { loadConfig, SERVER_DIR } from "../src/config.js";
import { PathGuard } from "../src/paths.js";

const H = os.homedir();
const shipped = new PathGuard(loadConfig(path.join(SERVER_DIR, "config.json")));

test("shipped config protects secrets and autorun folders", () => {
  for (const p of ["~\\.ssh\\config", "~/.claude.json", `${H}\\AppData\\Roaming\\x`, `${H}\\documents\\..\\.SSH\\x`, `${H}\\Desktop\\.env`, `${H}\\Desktop\\.env.local`, "D:\\a\\server.pem", "C:\\Windows\\win.ini", `${H}\\NTUSER.DAT`])
    assert.throws(() => shipped.check(p), /blocked/, p);
  for (const p of ["~\\Documents\\WindowsPowerShell\\profile.ps1", "~\\new.txt", `${SERVER_DIR}\\config.json`])
    assert.throws(() => shipped.check(p, "write"), /blocked/, p);
  assert.ok(shipped.check("~\\Desktop\\new\\x.txt", "write"));
  assert.ok(shipped.check("D:\\"));
});
test("odd path forms are refused", () => {
  for (const p of ["\\\\server\\share\\x", "\\\\?\\C:\\x", "//./C:/x", "relative.txt", "C:x", "~\\Desktop\\a.txt:stream", "~\\.ssh.\\x", "~\\.ssh \\x", "~\\Desktop\\nul", "~\\Desktop\\a\0b"])
    assert.throws(() => shipped.check(p, "write"), undefined, p);
});
test("top-level folders and folders holding protected ones cannot be moved or copied", () => {
  assert.throws(() => shipped.checkTree("~\\Desktop", "write"), /top-level/);
  assert.throws(() => shipped.checkTree("~", "read"), /top-level/);
});
test("server folder stays unwritable even if a root covers it; links are followed", () => {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "pc-mcp-g-")));
  try {
    const work = path.join(dir, "work"), out = path.join(dir, "outside");
    fs.mkdirSync(work); fs.mkdirSync(out); fs.writeFileSync(path.join(out, "s.txt"), "x");
    fs.symlinkSync(out, path.join(work, "j"), "junction");
    fs.mkdirSync(path.join(work, "k")); fs.writeFileSync(path.join(work, "k", ".env"), "x");
    const g = new PathGuard({ readRoots: [], writeRoots: [work, path.dirname(SERVER_DIR)], protectedPaths: [path.join(H, "AppData")], logDir: path.join(dir, "logs") });
    assert.throws(() => g.check(path.join(SERVER_DIR, "src", "server.js"), "write"), /belongs to this server/);
    assert.throws(() => g.checkTree(SERVER_DIR, "write"), /blocked/);
    assert.throws(() => g.check(path.join(work, "j", "s.txt")), /outside/);
    assert.throws(() => g.check(path.join(work, "j", "new.txt"), "write"), /outside/);
    assert.throws(() => g.checkTree(path.join(work, "k"), "read"), /credentials/);
    fs.rmSync(out, { recursive: true });
    assert.throws(() => g.check(path.join(work, "j", "new.txt"), "write"), /Cannot resolve/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
