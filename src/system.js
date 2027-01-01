import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { run, win } from "./run.js";

const list = (d) => (d == null ? [] : Array.isArray(d) ? d : [d]);
const SYS32 = path.join(process.env.SystemRoot || "C:\\Windows", "System32");
const P = z.string().min(1).describe("Full path");
const NAME = z.string().default("").describe("Only entries whose name contains this");
const MEDIA = /^\.(mp4|mkv|mov|avi|webm|wmv|flv|m4v|mpg|mpeg|mp3|wav|flac|m4a|aac|ogg|opus|wma|png|jpg|jpeg|webp|bmp|gif|tif|tiff)$/i;
// Opening one of these just shows it. Anything else might run code.
const SAFE_OPEN = /^\.(txt|md|log|csv|tsv|json|xml|ya?ml|pdf|docx?|xlsx?|pptx?|odt|ods|odp|rtf|epub|zip|7z|rar|srt|png|jpe?g|webp|bmp|gif|tiff?|heic|mp4|mkv|mov|avi|webm|wmv|m4v|mpe?g|mp3|wav|flac|m4a|aac|ogg|opus|wma)$/i;
const WINGET_ID = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9.+_-]*$/, "Use the exact id from search_packages");

async function winget(args, timeoutMs = 120000) {
  const r = await run("winget.exe", [...args, "--disable-interactivity"], { timeoutMs });
  if (r.timedOut) throw new Error("winget timed out");
  const output = r.stdout.split(/\r?\n/).map((l) => l.split("\r").pop().trimEnd()).filter((l) => l && !/^[\s\-\\|/█▒]+$/.test(l)).join("\n").slice(-15000);
  return { exit_code: r.code, output };
}

export default (guard) => [
  // Looking around
  { name: "system_info", kind: "read", description: "Get Windows version, CPU, memory, GPU, battery, drives and last boot time.", input: {}, run: () => win("system_info") },
  { name: "list_processes", kind: "read", description: "List running programs, biggest first.", input: { name: NAME, sort: z.enum(["memory", "cpu"]).default("memory"), limit: z.number().int().min(1).max(300).default(25) }, run: async (a) => list(await win("processes", a)) },
  { name: "network_info", kind: "read", description: "Get active network adapters, IP addresses, DNS, and programs listening on ports.", input: {}, run: () => win("network") },
  { name: "ping", kind: "read", openWorld: true, description: "Check whether a host answers, and how fast.", input: { host: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9.:-]{0,252}$/) },
    run: async ({ host }) => { const r = await run(path.join(SYS32, "ping.exe"), ["-n", "3", "-w", "2000", host], { timeoutMs: 15000 }); return { reachable: r.code === 0, output: r.stdout.trim() }; } },
  { name: "list_services", kind: "read", description: "List Windows services.", input: { name: NAME, state: z.enum(["all", "Running", "Stopped"]).default("Running") }, run: async (a) => list(await win("services", a)) },
  { name: "event_log", kind: "read", description: "Read recent errors and warnings from the Windows event log, for troubleshooting.", input: { log: z.enum(["System", "Application"]).default("System"), level: z.enum(["error", "warning"]).default("error").describe("warning includes errors"), hours: z.number().int().min(1).max(720).default(24), limit: z.number().int().min(1).max(200).default(30) }, run: async (a) => list(await win("events", a, { timeoutMs: 60000 })) },
  { name: "startup_items", kind: "read", description: "List programs that start with Windows, and scheduled tasks not made by Microsoft.", input: {}, run: () => win("startup", {}, { timeoutMs: 60000 }) },
  { name: "installed_apps", kind: "read", description: "List installed desktop programs with versions and sizes.", input: { name: NAME }, run: async (a) => list(await win("installed", a)) },
  { name: "search_packages", kind: "read", openWorld: true, description: "Search winget for software that can be installed.", input: { query: z.string().regex(/^[^-].*$/) }, run: ({ query }) => winget(["search", "--query", query, "--source", "winget"]) },
  { name: "list_updates", kind: "read", openWorld: true, description: "List installed software that has an update in winget.", input: {}, run: () => winget(["upgrade", "--source", "winget"]) },

  // Desktop
  { name: "list_windows", kind: "read", description: "List open windows with the pid other window tools need.", input: {}, run: async () => list(await win("windows")) },
  { name: "screenshot", kind: "read", description: "Take a picture of the screen. It shows whatever is visible, including private things. To turn image coordinates into mouse coordinates, divide by scale and add screen_x/screen_y.", input: { all_screens: z.boolean().default(false), max_width: z.number().int().min(320).max(3840).default(1600) },
    run: async (a) => { const { png, ...info } = await win("screenshot", a, { maxBytes: 40_000_000 }); return { image: png, info }; } },
  { name: "window_control", kind: "write", destructive: true, description: "Focus, minimize, maximize, restore or close a window. Closing lets the app ask about unsaved work.", input: { pid: z.number().int().positive(), action: z.enum(["focus", "minimize", "maximize", "restore", "close"]) }, run: (a) => win("window_control", a) },
  { name: "open_app", kind: "write", description: "Open an installed app by its Start menu name.", input: { name: z.string().min(1) }, run: (a) => win("open_app", a) },
  { name: "open_path", kind: "write", description: "Open a folder, document, picture or media file in its default app. Programs and scripts are refused.", input: { path: P },
    run: async ({ path: p }) => { const f = guard.check(p); if (!fs.statSync(f).isDirectory() && !SAFE_OPEN.test(path.extname(f))) throw new Error("Only folders, documents, pictures and media can be opened"); return win("open_path", { path: f }); } },
  { name: "open_url", kind: "write", openWorld: true, description: "Open a web page in the default browser.", input: { url: z.string() },
    run: ({ url }) => { const u = new URL(url); if (!/^https?:$/.test(u.protocol)) throw new Error("Only http and https links can be opened"); return win("open_url", { url: u.href }); } },
  { name: "read_clipboard", kind: "read", description: "Read text from the clipboard. It may hold something private.", input: {}, run: () => win("clipboard_get") },
  { name: "set_clipboard", kind: "write", destructive: true, redact: ["text"], description: "Replace the clipboard with text.", input: { text: z.string().min(1) }, run: (a) => win("clipboard_set", a) },
  { name: "volume", kind: "write", description: "Get the sound volume, or set the level and mute.", input: { level: z.number().int().min(0).max(100).optional(), muted: z.boolean().optional() }, run: (a) => win("volume", a) },
  { name: "media_key", kind: "write", description: "Control whatever is playing.", input: { key: z.enum(["play_pause", "next", "previous", "stop"]) }, run: (a) => win("media", a) },
  { name: "brightness", kind: "write", description: "Get or set screen brightness. Works on laptop screens, rarely on external monitors.", input: { level: z.number().int().min(5).max(100).optional() }, run: (a) => win("brightness", a) },
  { name: "notify", kind: "write", description: "Show a Windows notification.", input: { title: z.string().min(1).max(200), message: z.string().max(1000) }, run: (a) => win("notify", a) },
  { name: "speak", kind: "write", description: "Say text aloud through the speakers.", input: { text: z.string().min(1).max(2000) }, run: (a) => win("speak", a, { timeoutMs: 180000 }) },
  { name: "lock_pc", kind: "write", description: "Lock the PC.", input: {}, run: () => win("lock") },
  { name: "stop_process", kind: "write", destructive: true, description: "Force a program to end, losing unsaved work. Needs pid and name from list_processes. Prefer window_control close.", input: { pid: z.number().int().positive(), name: z.string().min(1) },
    run: (a) => { if (a.pid === process.pid || a.pid === process.ppid) throw new Error("That is this server or the app running it"); return win("kill", a); } },
  { name: "convert_media", kind: "write", description: "Convert a video, audio file or picture to another format with ffmpeg, chosen by the new file's extension. Can trim. Never overwrites.",
    input: { from: P, to: P, start_seconds: z.number().min(0).optional(), duration_seconds: z.number().positive().optional() },
    run: async ({ from, to, start_seconds, duration_seconds }) => {
      const a = guard.check(from), b = guard.checkNew(to);
      if (!MEDIA.test(path.extname(a)) || !MEDIA.test(path.extname(b))) throw new Error("Both files must be common video, audio or picture types");
      const args = ["-hide_banner", "-loglevel", "error", "-nostdin", "-n", "-protocol_whitelist", "file"];
      if (start_seconds !== undefined) args.push("-ss", String(start_seconds));
      args.push("-i", a);
      if (duration_seconds !== undefined) args.push("-t", String(duration_seconds));
      const r = await run("ffmpeg.exe", [...args, b], { timeoutMs: 1800000 }).catch((e) => { throw e.code === "ENOENT" ? new Error("ffmpeg is not installed") : e; });
      if (r.code !== 0) throw new Error(r.timedOut ? "Conversion took over 30 minutes and was stopped" : r.stderr.slice(-2000) || "ffmpeg failed");
      return { path: b, size: fs.statSync(b).size };
    } },

  // Full mode only: these can do anything you can, so folder limits no longer hold.
  { name: "run_powershell", kind: "full", destructive: true, openWorld: true, description: "Run a PowerShell 5.1 script as the current user. Folder limits do not apply. Use a dedicated tool when there is one.",
    input: { script: z.string().min(1), cwd: P.optional(), timeout_seconds: z.number().int().min(1).max(600).default(60) },
    run: async ({ script, cwd, timeout_seconds }) => {
      const boot = "[Console]::OutputEncoding=New-Object Text.UTF8Encoding $false;$ProgressPreference='SilentlyContinue';$s=[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()));& ([ScriptBlock]::Create($s)) | Out-String -Width 300 -Stream;if($LASTEXITCODE){exit $LASTEXITCODE}";
      const r = await run(path.join(SYS32, "WindowsPowerShell", "v1.0", "powershell.exe"), ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", boot],
        { input: Buffer.from(script, "utf8").toString("base64"), cwd: cwd && guard.check(cwd), timeoutMs: timeout_seconds * 1000, maxBytes: 100_000 });
      return { exit_code: r.code, stdout: r.stdout, stderr: r.stderr, ...(r.timedOut && { timed_out: true }), ...(r.truncated && { truncated: true }) };
    } },
  { name: "type_text", kind: "full", destructive: true, redact: ["text"], description: "Type into the front window. Give text, or keys in SendKeys form such as ^s (Ctrl+S), %{F4} (Alt+F4), {ENTER}. Do not use for passwords.",
    input: { pid: z.number().int().positive().describe("Window that must be in front"), text: z.string().optional(), keys: z.string().optional() },
    run: (a) => { if (!a.text === !a.keys) throw new Error("Give either text or keys"); return win("type_text", a); } },
  { name: "mouse", kind: "full", destructive: true, description: "Move the pointer to screen coordinates and click or scroll.",
    input: { x: z.number().int(), y: z.number().int(), action: z.enum(["move", "click", "double_click", "right_click", "scroll"]), scroll: z.number().int().min(-20).max(20).default(-3).describe("Negative scrolls down") }, run: (a) => win("mouse", a) },
  { name: "service_control", kind: "full", destructive: true, description: "Start, stop or restart a Windows service. Most need the server to run as administrator.", input: { name: z.string().min(1), action: z.enum(["start", "stop", "restart"]) }, run: (a) => win("service_control", a, { timeoutMs: 90000 }) },
  { name: "install_package", kind: "full", destructive: true, openWorld: true, description: "Install or update software from winget by exact id. This accepts the software's license, so get the user's agreement first.", input: { id: WINGET_ID, action: z.enum(["install", "upgrade"]).default("install") },
    run: ({ id, action }) => winget([action, "--id", id, "--exact", "--source", "winget", "--silent", "--accept-package-agreements", "--accept-source-agreements"], 900000) },
  { name: "uninstall_package", kind: "full", destructive: true, description: "Uninstall software by exact winget id.", input: { id: WINGET_ID }, run: ({ id }) => winget(["uninstall", "--id", id, "--exact", "--silent"], 900000) },
  { name: "power", kind: "full", destructive: true, description: "Shut down or restart after a delay, or cancel that. Unsaved work can be lost.", input: { action: z.enum(["shutdown", "restart", "cancel"]), delay_seconds: z.number().int().min(30).max(86400).default(60) },
    run: async ({ action, delay_seconds }) => {
      const r = await run(path.join(SYS32, "shutdown.exe"), action === "cancel" ? ["/a"] : [action === "restart" ? "/r" : "/s", "/t", String(delay_seconds)]);
      if (r.code !== 0) throw new Error(r.stderr.trim() || "shutdown failed");
      return { action, ...(action !== "cancel" && { in_seconds: delay_seconds }) };
    } },
];
