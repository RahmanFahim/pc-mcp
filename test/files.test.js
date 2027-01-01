import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import test, { after, before } from "node:test";
import { start } from "./helper.js";

let s; const at = (...p) => path.join(s.work, ...p);
before(async () => { s = await start("standard"); });
after(() => s.stop());

test("write, read, edit, search", async () => {
  const f = at("sub", "ñote's $x.txt");
  await s.ok("write_file", { path: f, content: "one\r\ntwo €\r\nthree" });
  await s.fails("write_file", { path: f, content: "x" }, /Already exists/);
  assert.equal((await s.ok("read_file", { path: f, start_line: 2, max_lines: 1 })).content, "two €");
  await s.ok("edit_file", { path: f, old_text: "two €\nthree", new_text: "$& 2\nthree" });
  assert.equal(fs.readFileSync(f, "utf8"), "one\r\n$& 2\r\nthree");
  await s.fails("edit_file", { path: f, old_text: "e", new_text: "" }, /occurs/);
  await s.ok("write_file", { path: f, content: "needle here", overwrite: true });
  assert.equal((await s.ok("search_in_files", { folder: s.work, text: "NEEDLE" })).results[0].line, 1);
  assert.equal((await s.ok("find_files", { folder: s.work, name: "*.txt" })).matches, 1);
  assert.equal((await s.ok("largest_files", { folder: s.work })).files[0].size, 11);
  assert.equal((await s.ok("list_directory", { path: s.work })).entries[0].name, "sub");
  assert.match((await s.ok("file_info", { path: f, hash: true })).sha256, /^[0-9a-f]{64}$/);
  fs.writeFileSync(at("utf16.txt"), Buffer.concat([Buffer.from([255, 254]), Buffer.from("héllo", "utf16le")]));
  await s.ok("edit_file", { path: at("utf16.txt"), old_text: "héllo", new_text: "bye" });
  assert.equal(fs.readFileSync(at("utf16.txt")).toString("hex"), "fffe620079006500");
  fs.writeFileSync(at("b.bin"), Buffer.from([1, 0, 2]));
  await s.fails("read_file", { path: at("b.bin") }, /binary/);
});
test("searches never reveal credential files", async () => {
  fs.writeFileSync(at(".env"), "SECRETWORD=1");
  assert.equal((await s.ok("search_in_files", { folder: s.work, text: "SECRETWORD" })).results.length, 0);
  assert.equal((await s.ok("find_files", { folder: s.work, name: ".env" })).matches, 0);
  fs.rmSync(at(".env"));
});
test("copy, move, zip, unzip, recycle", async () => {
  await s.ok("create_folder", { path: at("a [1]") });
  fs.writeFileSync(at("a [1]", "x.txt"), "x");
  await s.ok("copy", { from: at("a [1]"), to: at("b") });
  await s.ok("move", { from: at("b"), to: at("c") });
  assert.ok(!fs.existsSync(at("b")));
  await s.fails("move", { from: at("c"), to: at("a [1]") }, /Already exists/);
  await s.ok("zip", { paths: [at("a [1]"), at("c", "x.txt")], destination: at("z.zip") });
  await s.ok("unzip", { path: at("z.zip"), destination: at("out") });
  assert.equal(fs.readFileSync(at("out", "a [1]", "x.txt"), "utf8"), "x");
  const name = `pc-mcp-test-${process.pid}.txt`;
  fs.writeFileSync(at(name), "bin me");
  await s.ok("recycle", { path: at(name) });
  assert.ok(!fs.existsSync(at(name)));
  const inBin = execFileSync("powershell.exe", ["-NoProfile", "-Command", `@((New-Object -ComObject Shell.Application).NameSpace(10).Items() | ? { $_.Name -like '${name.replace(".txt", "")}*' }).Count`], { encoding: "utf8" });
  assert.equal(inBin.trim(), "1", "item should be in the Recycle Bin");
});
test("convert_media", async () => {
  execFileSync("ffmpeg.exe", ["-loglevel", "error", "-f", "lavfi", "-i", "sine=duration=2", at("t.wav")]);
  await s.ok("convert_media", { from: at("t.wav"), to: at("t.mp3"), duration_seconds: 1 });
  assert.ok(fs.statSync(at("t.mp3")).size > 1000);
  await s.fails("convert_media", { from: at("t.wav"), to: at("t.txt") }, /must be common/);
});
test("audit log records changes without file contents", () => {
  const log = fs.readFileSync(path.join(s.logDir, "audit.jsonl"), "utf8");
  assert.match(log, /"tool":"write_file"/);
  assert.match(log, /<11 characters>/);
  assert.ok(!log.includes("needle here"));
});
