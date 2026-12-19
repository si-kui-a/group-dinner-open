import test from "node:test";
import assert from "node:assert/strict";
import { MENU } from "../menu-data.js";
import { topPlans } from "../core.js";
import { top5Card, esc, planCard, setHtmlKeepOpen } from "../view.js";

const people = [{ nick: "a", budget: 1500, hours: 3, early: true, floor: "2", dishes: MENU.slice(0, 2).map((m) => m.id) }];

test("top5 card itemises the 10% service fee and flags 2F minimum as unconfirmed", () => {
  const p = topPlans(people, MENU, { hostess: 0 }, 5).find((x) => x.floor === "2");
  const html = top5Card(p, 0);
  assert.match(html, /服務費 10%/);
  assert.match(html, /最低節數待確認/);
});

test("esc escapes markup", () => assert.equal(esc('<a href="x">'), "&lt;a href=&quot;x&quot;&gt;"));

test("plan card folds dishes beyond the first 5 and keeps hostess notes out of the main row", () => {
  const dish = (i, o = {}) => ({ name: `D${i}`, votes: 9 - i, line: 100, ...o });
  const mk = (n, skipped = []) => ({ r: { floor: "1", early: false, n: 4, cap: 500, earlyCount: 4, hours: 3, roomRate: 0, roomName: "座位", roomRaw: 0, headRaw: 880, hostessRaw: 1560, hostessUnits: 6, fee: 10, credit: 0, total: 100, perPerson: 25, creditable: true, head: 800, itemsSum: 0, combos: [], skipped, voted: [], picked: Array.from({ length: n }, (_, i) => dish(i)) }, l: null });
  const html = planCard(mk(7, [dish(8)]), false);
  assert.equal((html.match(/class="dish-row/g) || []).length, 8);
  assert.match(html, /其餘 3 項餐點/);
  assert.match(html, /<details class="fee-note">/);
  assert.equal(planCard(mk(5), false).includes("dish-fold"), false);
});

test("plan card without any budget says so instead of calling dishes over budget", () => {
  const dish = { name: "D", votes: 3, line: 100, price: 90, kind: "food" };
  const r = { floor: "1", early: false, n: 4, cap: null, earlyCount: 4, hours: 3, roomRate: 0, roomName: "座位", roomRaw: 0, headRaw: 880, hostessRaw: 1560, hostessUnits: 6, fee: 10, credit: 0, total: 100, perPerson: 25, creditable: true, head: 800, itemsSum: 0, combos: [], skipped: [dish], voted: [dish], picked: [] };
  const html = planCard({ r, l: null }, false);
  assert.doesNotMatch(html, /超出預算/);
  assert.match(html, /還沒有人填預算/);
  assert.doesNotMatch(html, /NaN|null/);
});

test("setHtmlKeepOpen re-applies open state of each details after re-render", () => {
  const mk = (open) => ({ open });
  let list = [mk(true), mk(false)];
  const el = {
    querySelectorAll: () => list,
    set innerHTML(_) { list = [mk(false), mk(false)]; },
  };
  setHtmlKeepOpen(el, "<x>");
  assert.deepEqual(list.map((d) => d.open), [true, false]);
});

test("app.js wiring: results keep details open, stale dates are filtered", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../app.js", import.meta.url), "utf8");
  assert.match(src, /setHtmlKeepOpen\(\$\("results"\)/);
  assert.match(src, /prefDates \|\| \[\]\)\.filter\(\(d\) => dates\.includes\(d\)\)/);
  assert.match(src, /if \(!dates\.includes\(selDate\)\) selDate = ""/);
  assert.match(src, /viewEarly \? "上方推薦與前五組只列 20:00 前開始的時段，時間窗截在 20:00。"/);
});
