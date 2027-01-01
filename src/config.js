import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const SERVER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const HOME = os.homedir();
export const MODES = ["readonly", "standard", "full"];

const expand = (p) => path.resolve(p.replace(/^~(?=$|[\\/])/, () => HOME));

// Folders holding credentials, or from which Windows runs things automatically.
// A root configured *inside* one of these overrides it for that root only.
const DEFAULT_PROTECTED = [
  "~\\AppData", "~\\.ssh", "~\\.aws", "~\\.azure", "~\\.gnupg", "~\\.kube", "~\\.docker",
  "~\\.config", "~\\.claude", "~\\.claude.json", "~\\.claude.json.backup", "~\\.gemini",
  "~\\.copilot", "~\\.github-copilot-cli", "~\\.railway", "~\\.agents", "~\\.local", "~\\.cache",
  "~\\.kimi-webbridge", "~\\.kimi-work", "~\\.dsh", "~\\.vscode", "~\\.vscode-shared",
  "~\\.gitconfig", "~\\.git-credentials", "~\\.npmrc", "~\\.bash_history",
  "~\\Documents\\WindowsPowerShell", "~\\Documents\\PowerShell",
];

export function loadConfig(file = process.env.PC_MCP_CONFIG || path.join(SERVER_DIR, "config.json")) {
  const raw = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
  const mode = raw.mode ?? "standard";
  if (!MODES.includes(mode)) throw new Error(`config "mode" must be one of ${MODES.join(", ")}`);
  const list = (key) => {
    const v = raw[key] ?? [];
    if (!Array.isArray(v) || v.some((x) => typeof x !== "string")) throw new Error(`config "${key}" must be a list of strings`);
    return v;
  };
  return {
    mode,
    readRoots: list("readRoots").map(expand),
    writeRoots: list("writeRoots").map(expand),
    protectedPaths: [...DEFAULT_PROTECTED, ...list("extraProtected")].map(expand),
    disabledTools: new Set(list("disabledTools")),
    logDir: raw.logDir ? expand(raw.logDir) : path.join(SERVER_DIR, "logs"),
  };
}
