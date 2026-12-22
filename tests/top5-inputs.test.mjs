import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

// app.js has no DOM harness; guard the wiring by source so the Top 5 inputs stay available for every audience.
const src = readFileSync(new URL("../app.js", import.meta.url), "utf8");

test("Top 5 head-count and dish-target inputs are not hidden for a group scope", () => {
  assert.ok(src.includes('id="top5Heads"') && src.includes('id="top5Dishes"'));
  assert.ok(!/example \|\| scopeGroup \? ""/.test(src), "inputs must not be gated on scopeGroup");
  assert.ok(!/!example && !scopeGroup && top5Cfg\.heads/.test(src), "typed heads must apply to a group too");
});

test("switching Top 5 scope keeps a typed head count (no silent wipe)", () => {
  assert.match(src, /top5Scope = b\.dataset\.scope;\s*\n(?:\s*\/\/[^\n]*\n)?\s*return scheduleRender\(\);/);
});

test("custom head count: badge + reset only when the override differs from the audience default", () => {
  assert.match(src, /const defHeads = scopeGroup \? scopeGroup\.heads : total;/);
  assert.match(src, /const isCustom = typedN > 0 && typedN !== defHeads;/);
  assert.match(src, /\$\{isCustom \? `<em class="badge-custom">已自訂<\/em><button[^`]*data-top5-reset="1">重設為 \$\{defHeads\} 人<\/button>` : ""\}/);
  assert.match(src, /placeholder="\$\{defHeads\}"/);
});

test("reset button clears the override; the duplicated 留空＝ hint is gone", () => {
  assert.match(src, /if \(b\.dataset\.top5Reset\) \{\s*\n\s*top5Cfg\.heads = 0;/);
  assert.ok(!src.includes("留空＝這一組") && !src.includes("留空＝不限"), "single hint wording only");
  assert.ok(src.includes("預設帶入") && src.includes("不改動上方方案與分組原始設定"));
});

test("Top 5 number inputs sit in the shared .top5-ctl row styled by css, not inline width", () => {
  const css = readFileSync(new URL("../style.css", import.meta.url), "utf8");
  assert.match(src, /class="top5-ctl"/);
  assert.ok(!/id="top5(Heads|Dishes)"[^>]*style=/.test(src), "inline width clips 2-digit values; use .top5-ctl css");
  assert.match(css, /\.top5-ctl input\[type=number\]\s*\{[^}]*width: 78px; height: 34px/);
});
