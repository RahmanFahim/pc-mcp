import { spawn } from "node:child_process";
import path from "node:path";
import { SERVER_DIR } from "./config.js";

const POWERSHELL = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
const TASKKILL = path.join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");

/** Run a program without a shell. Output is capped; a timeout ends the whole process tree. */
export function run(file, args, { input, timeoutMs = 30000, maxBytes = 4_000_000, cwd } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { windowsHide: true, cwd, stdio: ["pipe", "pipe", "pipe"] });
    const out = { stdout: [], stderr: [] };
    const size = { stdout: 0, stderr: 0 };
    let timedOut = false, truncated = false;
    for (const s of ["stdout", "stderr"]) child[s].on("data", (d) => {
      const room = maxBytes - size[s];
      if (d.length > room) truncated = true;
      if (room > 0) { out[s].push(d.subarray(0, room)); size[s] += Math.min(room, d.length); }
    });
    const timer = setTimeout(() => {
      timedOut = true;
      spawn(TASKKILL, ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }).on("error", () => child.kill());
    }, timeoutMs);
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.stdin.on("error", () => {});
    child.stdin.end(input ?? "");
    const finish = (code) => {
      clearTimeout(timer);
      resolve({ code, timedOut, truncated, stdout: Buffer.concat(out.stdout).toString("utf8"), stderr: Buffer.concat(out.stderr).toString("utf8") });
    };
    // A program left running by the command can hold the pipes open after it exits.
    child.on("exit", (code) => { const t = setTimeout(() => { child.stdout.destroy(); child.stderr.destroy(); }, 1500); child.on("close", () => { clearTimeout(t); }); });
    child.on("close", finish);
  });
}

/** Call one action in win.ps1. Arguments travel as data on stdin, never as script text. */
export async function win(action, args = {}, opts = {}) {
  const r = await run(POWERSHELL,
    ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", path.join(SERVER_DIR, "src", "win.ps1"), action],
    { ...opts, input: Buffer.from(JSON.stringify(args), "utf8").toString("base64") });
  if (r.timedOut) throw new Error(`${action} timed out`);
  if (r.truncated) throw new Error(`${action} returned too much data; narrow the request`);
  let parsed;
  try { parsed = JSON.parse(r.stdout.trim()); } catch { throw new Error((r.stderr || r.stdout || `${action} failed`).trim().slice(0, 2000)); }
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.data;
}
