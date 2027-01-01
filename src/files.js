import crypto from "node:crypto";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { win } from "./run.js";

const MAX_TEXT = 10 * 1024 * 1024;
const MAX_RECYCLE = 5 * 1024 ** 3;
const SKIP_DIRS = new Set(["node_modules", ".git", "__pycache__", ".venv", "venv"]);
const P = z.string().min(1).describe("Full path, e.g. C:\\Users\\me\\notes.txt or ~\\notes.txt");

async function readText(file) {
  const st = await fsp.stat(file);
  if (!st.isFile()) throw new Error("Not a file");
  if (st.size > MAX_TEXT) throw new Error(`File is ${(st.size / 1048576).toFixed(1)} MB; the limit for text is 10 MB`);
  const buf = await fsp.readFile(file);
  if (buf[0] === 0xff && buf[1] === 0xfe) return { text: buf.subarray(2).toString("utf16le"), encoding: "utf16le" };
  if (buf.subarray(0, 8192).includes(0)) throw new Error("This is a binary file, not text");
  let text;
  try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buf); } catch { throw new Error("File is not UTF-8 or UTF-16 text"); }
  return text.startsWith("\uFEFF") ? { text: text.slice(1), encoding: "utf8bom" } : { text, encoding: "utf8" };
}

async function saveText(file, text, encoding = "utf8") {
  const data = encoding === "utf16le" ? Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")])
    : Buffer.from((encoding === "utf8bom" ? "\uFEFF" : "") + text, "utf8");
  // Write beside the target, then swap, so a crash cannot leave half a file.
  const tmp = `${file}.${crypto.randomBytes(4).toString("hex")}.tmp`;
  try { await fsp.writeFile(tmp, data, { flag: "wx" }); await fsp.rename(tmp, file); }
  catch (e) { await fsp.rm(tmp, { force: true }); throw e; }
  return data.length;
}

const globToRegex = (g) => new RegExp("^" + g.replace(/[.+^${}()|[\]\\]/g, "\\$&").replaceAll("*", ".*").replaceAll("?", ".") + "$", "i");

/** Walk allowed files, stopping at a time limit so a whole-drive search still answers. */
async function* walk(root, guard, state) {
  const queue = [root];
  while (queue.length) {
    const dir = queue.shift();
    let entries;
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { state.unreadable++; continue; }
    for (const e of entries) {
      if (Date.now() > state.deadline) { state.partial = true; return; }
      const full = path.join(dir, e.name);
      if (e.isSymbolicLink() || guard.blocked(full, "read")) continue;
      if (e.isDirectory()) { if (!SKIP_DIRS.has(e.name.toLowerCase())) queue.push(full); }
      yield { full, entry: e };
    }
  }
}
const newState = () => ({ deadline: Date.now() + 25000, partial: false, unreadable: 0 });
const note = (s) => ({ ...(s.partial && { partial: "Stopped after 25 seconds; search a smaller folder for complete results" }), ...(s.unreadable && { unreadable_folders: s.unreadable }) });

export default (guard) => [
  {
    name: "list_directory", kind: "read", description: "List a folder's files and subfolders with sizes and modified times.",
    input: { path: P, limit: z.number().int().min(1).max(1000).default(200) },
    async run({ path: p, limit }) {
      const dir = guard.check(p);
      const all = await fsp.readdir(dir, { withFileTypes: true });
      const entries = await Promise.all(all.slice(0, limit).map(async (e) => {
        const st = await fsp.lstat(path.join(dir, e.name)).catch(() => null);
        return { name: e.name, type: e.isDirectory() ? "folder" : e.isSymbolicLink() ? "link" : "file", size: e.isFile() ? st?.size : undefined, modified: st?.mtime.toISOString() };
      }));
      return { path: dir, total: all.length, entries };
    },
  },
  {
    name: "file_info", kind: "read", description: "Get size, dates and type of a file or folder, optionally with a file's SHA-256 hash.",
    input: { path: P, hash: z.boolean().default(false) },
    async run({ path: p, hash }) {
      const f = guard.check(p), st = await fsp.stat(f);
      const out = { path: f, type: st.isDirectory() ? "folder" : "file", size: st.size, created: st.birthtime, modified: st.mtime };
      if (hash && st.isFile()) {
        const h = crypto.createHash("sha256");
        for await (const c of fs.createReadStream(f)) h.update(c);
        out.sha256 = h.digest("hex");
      }
      return out;
    },
  },
  {
    name: "read_file", kind: "read", description: "Read a text file, by line range for long ones. Binary files are refused.",
    input: { path: P, start_line: z.number().int().min(1).default(1), max_lines: z.number().int().min(1).max(5000).default(1000) },
    async run({ path: p, start_line, max_lines }) {
      const f = guard.check(p), { text } = await readText(f);
      const lines = text.split(/\r?\n/);
      const part = lines.slice(start_line - 1, start_line - 1 + max_lines);
      return { path: f, total_lines: lines.length, start_line, end_line: start_line - 1 + part.length, content: part.join("\n") };
    },
  },
  {
    name: "find_files", kind: "read", description: "Find files and folders by name, newest first. Supports * and ? wildcards; without them, matches any part of the name. Skips node_modules, .git and virtual environments.",
    input: { folder: P, name: z.string().min(1), min_size_mb: z.number().min(0).default(0), limit: z.number().int().min(1).max(500).default(100) },
    async run({ folder, name, min_size_mb, limit }) {
      const root = guard.check(folder), re = globToRegex(/[*?]/.test(name) ? name : `*${name}*`), s = newState(), found = [];
      for await (const { full, entry } of walk(root, guard, s)) {
        if (!re.test(entry.name) || (min_size_mb && !entry.isFile())) continue;
        const st = await fsp.stat(full).catch(() => null);
        if (st && st.size >= min_size_mb * 1048576) found.push({ path: full, type: entry.isDirectory() ? "folder" : "file", size: entry.isFile() ? st.size : undefined, modified: st.mtime });
      }
      found.sort((a, b) => b.modified - a.modified);
      return { matches: found.length, results: found.slice(0, limit), ...note(s) };
    },
  },
  {
    name: "search_in_files", kind: "read", description: "Search for plain text inside text files (up to 10 MB each), ignoring case. Returns matching lines.",
    input: { folder: P, text: z.string().min(1), name: z.string().default("*").describe("File name filter, e.g. *.md"), limit: z.number().int().min(1).max(500).default(100) },
    async run({ folder, text, name, limit }) {
      const root = guard.check(folder), re = globToRegex(name), want = text.toLowerCase(), s = newState(), results = [];
      for await (const { full, entry } of walk(root, guard, s)) {
        if (!entry.isFile() || !re.test(entry.name)) continue;
        let content;
        try { content = (await readText(full)).text; } catch { continue; }
        if (!content.toLowerCase().includes(want)) continue;
        for (const [i, line] of content.split(/\r?\n/).entries()) {
          if (!line.toLowerCase().includes(want)) continue;
          results.push({ path: full, line: i + 1, text: line.trim().slice(0, 300) });
          if (results.length >= limit) return { results, limited: true, ...note(s) };
        }
      }
      return { results, ...note(s) };
    },
  },
  {
    name: "largest_files", kind: "read", description: "Find the biggest files under a folder, to see what is using disk space.",
    input: { folder: P, limit: z.number().int().min(1).max(200).default(25) },
    async run({ folder, limit }) {
      const root = guard.check(folder), s = newState(), found = [];
      let total = 0;
      for await (const { full, entry } of walk(root, guard, s)) {
        if (!entry.isFile()) continue;
        const size = (await fsp.stat(full).catch(() => null))?.size ?? 0;
        total += size; found.push({ path: full, size });
        if (found.length > 5000) { found.sort((a, b) => b.size - a.size); found.length = limit; }
      }
      return { scanned_bytes: total, files: found.sort((a, b) => b.size - a.size).slice(0, limit), ...note(s) };
    },
  },
  {
    name: "write_file", kind: "write", destructive: true, redact: ["content"], description: "Create a text file, or replace one when overwrite is true. Creates missing parent folders.",
    input: { path: P, content: z.string(), overwrite: z.boolean().default(false) },
    async run({ path: p, content, overwrite }) {
      const f = overwrite ? guard.check(p, "write") : guard.checkNew(p);
      await fsp.mkdir(path.dirname(f), { recursive: true });
      return { path: f, bytes: await saveText(f, content) };
    },
  },
  {
    name: "edit_file", kind: "write", destructive: true, redact: ["old_text", "new_text"], description: "Replace one exact passage in a text file. old_text must occur exactly once. Keeps the file's encoding.",
    input: { path: P, old_text: z.string().min(1), new_text: z.string() },
    async run({ path: p, old_text, new_text }) {
      const f = guard.check(p, "write"), { text, encoding } = await readText(f);
      let from = old_text, to = new_text;
      if (!text.includes(from) && text.includes("\r\n")) { from = from.replace(/\r?\n/g, "\r\n"); to = to.replace(/\r?\n/g, "\r\n"); }
      const n = text.split(from).length - 1;
      if (n !== 1) throw new Error(n ? `old_text occurs ${n} times; include more surrounding text` : "old_text was not found");
      return { path: f, bytes: await saveText(f, text.replace(from, () => to), encoding) };
    },
  },
  {
    name: "create_folder", kind: "write", description: "Create a folder and any missing parents.",
    input: { path: P },
    async run({ path: p }) { const d = guard.check(p, "write"); await fsp.mkdir(d, { recursive: true }); return { path: d }; },
  },
  {
    name: "copy", kind: "write", description: "Copy a file or folder to a new path. Never overwrites.",
    input: { from: P, to: P },
    async run({ from, to }) {
      const a = guard.checkTree(from, "read"), b = guard.checkNew(to);
      await fsp.mkdir(path.dirname(b), { recursive: true });
      await fsp.cp(a, b, { recursive: true, errorOnExist: true, force: false });
      return { from: a, to: b };
    },
  },
  {
    name: "move", kind: "write", destructive: true, description: "Move or rename a file or folder to a new path. Never overwrites. Cannot move between drives; copy instead.",
    input: { from: P, to: P },
    async run({ from, to }) {
      const a = guard.checkTree(from, "write"), b = guard.checkNew(to);
      await fsp.mkdir(path.dirname(b), { recursive: true });
      try { await fsp.rename(a, b); } catch (e) { throw e.code === "EXDEV" ? new Error("Different drives: use copy, then recycle the original") : e; }
      return { from: a, to: b };
    },
  },
  {
    name: "recycle", kind: "write", destructive: true, description: "Delete a file or folder by sending it to the Recycle Bin. Items over 5 GB are refused, because Windows may erase them instead.",
    input: { path: P },
    async run({ path: p }) {
      const f = guard.checkTree(p, "write");
      let size = 0;
      const add = (x) => { const st = fs.lstatSync(x); if (st.isDirectory()) for (const n of fs.readdirSync(x)) add(path.join(x, n)); else size += st.size; };
      add(f);
      if (size > MAX_RECYCLE) throw new Error("Larger than 5 GB; delete it yourself in Explorer");
      return win("recycle", { path: f }, { timeoutMs: 120000 });
    },
  },
  {
    name: "zip", kind: "write", description: "Compress files or folders into a new .zip file. Each file must be under 2 GB.",
    input: { paths: z.array(P).min(1).max(100), destination: P },
    async run({ paths, destination }) {
      const list = paths.map((p) => guard.checkTree(p, "read")), dest = guard.checkNew(destination);
      if (!/\.zip$/i.test(dest)) throw new Error("destination must end in .zip");
      return win("zip", { paths: list, destination: dest }, { timeoutMs: 300000 });
    },
  },
  {
    name: "unzip", kind: "write", description: "Extract a .zip file into a new folder.",
    input: { path: P, destination: P },
    async run({ path: p, destination }) { return win("unzip", { path: guard.check(p), destination: guard.checkNew(destination) }, { timeoutMs: 300000 }); },
  },
];
