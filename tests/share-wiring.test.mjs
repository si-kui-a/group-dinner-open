import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const app = readFileSync(new URL("../app.js", import.meta.url), "utf8");
const pages = readFileSync(new URL("../.github/workflows/pages.yml", import.meta.url), "utf8");

test("app.js wires the share card (box, paint, actions)", () => {
  assert.match(app, /createShare\(/);
  assert.match(app, /sc\.box\(/);
  assert.match(app, /sc\.paint\(\)/);
  assert.match(app, /sc\.action\(/);
});

test("share-card.js is deployed to Pages", () => {
  assert.match(pages, /share-card\.js/);
});

test("share.js (and qr.js behind it) loads only when a room is created", () => {
  assert.doesNotMatch(app, /^import[^\n]*"\.\/share\.js"/m);
  assert.match(app, /await import\("\.\/share\.js"\)/);
});
