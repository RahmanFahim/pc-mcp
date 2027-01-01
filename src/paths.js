import fs from "node:fs";
import path from "node:path";
import { HOME, SERVER_DIR } from "./config.js";

const SECRET_NAME = /^(\.env(\..+)?|\.netrc|_netrc|\.git-credentials|\.npmrc|\.pypirc|id_(rsa|dsa|ecdsa|ed25519).*|ntuser\.dat.*|.+\.(pem|pfx|p12|ppk|kdbx|key))$/i;
const SYSTEM_NAME = /^(\$recycle\.bin|system volume information)$/i;
const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i;

const norm = (p) => p.toLowerCase().replace(/[\\/]+$/, "");
export const isInside = (child, parent) => {
  const c = norm(child), p = norm(parent);
  return c === p || c.startsWith(p + "\\");
};

/** Resolve links and short names, even when the last parts do not exist yet. */
export function realPath(p) {
  let cur = p;
  const tail = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync.native(cur), ...tail);
    } catch (e) {
      // A link whose target is missing would otherwise look like a plain new file.
      let link = false;
      try { link = fs.lstatSync(cur).isSymbolicLink(); } catch {}
      if (link || (e.code !== "ENOENT" && e.code !== "ENOTDIR")) throw new Error(`Cannot resolve ${cur}: ${e.code}`);
      const up = path.dirname(cur);
      if (up === cur) throw new Error(`Drive not found: ${cur}`);
      tail.unshift(path.basename(cur));
      cur = up;
    }
  }
}

export class PathGuard {
  constructor(config) {
    const real = (p) => { try { return realPath(p); } catch { return p; } };
    this.read = [...config.readRoots, ...config.writeRoots].map(real);
    this.write = config.writeRoots.map(real);
    this.protected = config.protectedPaths.map(real);
    this.serverDir = real(SERVER_DIR);
    this.fixed = [this.serverDir, real(config.logDir)];
  }

  /** Why a resolved path is off limits, or null. */
  blocked(p, kind) {
    for (const part of p.slice(3).split("\\")) {
      if (SECRET_NAME.test(part)) return "it looks like a credentials file";
      if (SYSTEM_NAME.test(part)) return "it is a Windows system folder";
    }
    if (kind === "write" && this.fixed.some((d) => isInside(p, d))) return "it belongs to this server";
    const roots = kind === "write" ? this.write : this.read;
    const hits = roots.filter((r) => isInside(p, r));
    if (!hits.length) return `it is outside the folders config.json allows for ${kind}`;
    for (const prot of this.protected) {
      if (isInside(p, prot) && !hits.some((r) => isInside(r, prot) && norm(r) !== norm(prot))) return "it is in a protected folder";
    }
    return null;
  }

  check(input, kind = "read") {
    if (input.includes("\0")) throw new Error("Invalid path");
    const given = input.replace(/^~(?=$|[\\/])/, () => HOME).replaceAll("/", "\\");
    if (!/^[a-z]:\\/i.test(given)) throw new Error("Use a full path such as C:\\Users\\me\\file.txt (or ~\\file.txt). Network and device paths are not supported.");
    const parts = given.slice(3).split("\\").filter((s) => s && s !== "." && s !== "..");
    for (const s of parts) {
      if (/[:*?"<>|]/.test(s) || /[. ]$/.test(s) || RESERVED.test(s)) throw new Error(`Invalid name in path: ${s}`);
    }
    const real = realPath(path.resolve(given));
    if (!/^[a-z]:\\/i.test(real)) throw new Error("Network locations are not supported");
    const why = this.blocked(real, kind);
    if (why) throw new Error(`Access to ${real} is blocked: ${why}.`);
    return real;
  }

  /** For moving, copying, zipping or recycling: nothing protected or linked may be inside. */
  checkTree(input, kind) {
    const real = this.check(input, kind);
    if (!fs.existsSync(real)) throw new Error(`Not found: ${real}`);
    if ([...this.read, ...this.write].some((r) => isInside(r, real))) throw new Error(`${real} is a top-level allowed folder; name something inside it.`);
    for (const p of [...this.protected, ...this.fixed]) {
      if (isInside(p, real) && fs.existsSync(p)) throw new Error(`${real} contains the protected location ${p}.`);
    }
    let seen = 0;
    const walk = (dir) => {
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, e.name);
        if (++seen > 200000) throw new Error("Folder has more than 200,000 items; pick a smaller one.");
        if (e.isSymbolicLink()) throw new Error(`Folder contains a link (${full}); handle it by hand.`);
        const why = this.blocked(full, kind);
        if (why) throw new Error(`Folder contains ${full}, which is blocked: ${why}.`);
        if (e.isDirectory()) walk(full);
      }
    };
    if (fs.statSync(real).isDirectory()) walk(real);
    return real;
  }

  /** Destination that must not exist, so nothing is overwritten. */
  checkNew(input) {
    const real = this.check(input, "write");
    if (fs.existsSync(real)) throw new Error(`Already exists: ${real}`);
    return real;
  }
}
