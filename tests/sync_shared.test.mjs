// tools/sync_shared.py: copies the shared files and reports drift; ignores CRLF vs LF.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const tool = fileURLToPath(new URL("../tools/sync_shared.py", import.meta.url));
const run = (...a) => spawnSync("python", [tool, ...a], { encoding: "utf8" });

test("sync_shared: drift is detected, sync fixes it, CRLF alone is not drift", () => {
  const dir = mkdtempSync(join(tmpdir(), "gdo-sync-"));
  mkdirSync(join(dir, "tests"));
  const first = run(dir, "--check");
  assert.equal(first.status, 1, "an empty target is drift");
  assert.match(first.stdout, /DRIFT: .*core\.js/);
  assert.equal(run(dir).status, 0);
  assert.equal(run(dir, "--check").stdout.trim(), "IN SYNC");
  const f = join(dir, "core.js");
  writeFileSync(f, readFileSync(f, "utf8").replace(/\r?\n/g, "\r\n"));
  assert.equal(run(dir, "--check").status, 0, "line endings only");
  writeFileSync(f, readFileSync(f, "utf8") + "// edited\n");
  assert.equal(run(dir, "--check").status, 1, "a real edit is drift");
});
