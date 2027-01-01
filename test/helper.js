import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

export const SERVER = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src", "server.js");

export async function start(mode, extra = {}) {
  const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "pc-mcp-")));
  const work = path.join(dir, "work"), logDir = path.join(dir, "logs"), cfg = path.join(dir, "config.json");
  fs.mkdirSync(work);
  fs.writeFileSync(cfg, JSON.stringify({ mode, readRoots: [work], writeRoots: [work], logDir, ...extra }));
  const client = new Client({ name: "test", version: "1" });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [SERVER], env: { ...process.env, PC_MCP_CONFIG: cfg }, stderr: "ignore" }));
  const raw = (name, args = {}) => client.callTool({ name, arguments: args }, undefined, { timeout: 120000 });
  return {
    dir, work, logDir, client, raw,
    async ok(name, args) { const r = await raw(name, args); if (r.isError) throw new Error(`${name}: ${r.content[0].text}`); return JSON.parse(r.content[0].text); },
    async fails(name, args, re) { const r = await raw(name, args); if (!r.isError || !re.test(r.content[0].text)) throw new Error(`${name} should fail with ${re}, got ${r.content[0].text?.slice(0, 300)}`); },
    async stop() { await client.close(); fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 }); },
  };
}
