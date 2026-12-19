import test from "node:test";
import assert from "node:assert/strict";
import { qrMatrix } from "../qr.js";

const finder = (m, r, c) => {
  // 7x7 finder: dark ring, light ring, dark 3x3 core
  for (let i = 0; i < 7; i++) for (let j = 0; j < 7; j++) {
    const ring = Math.max(Math.abs(i - 3), Math.abs(j - 3));
    const want = ring !== 2;
    if (m[r + i][c + j] !== want) return false;
  }
  return true;
};

test("short text gives a version 1 symbol with three finder patterns", () => {
  const m = qrMatrix("hello");
  assert.equal(m.length, 21);
  assert.ok(finder(m, 0, 0) && finder(m, 0, 14) && finder(m, 14, 0));
});

test("size follows 17 + 4*version and a ~200 byte link lands on version 10", () => {
  const m = qrMatrix("https://example.com/#r=" + "a".repeat(177));
  assert.equal(m.length, 17 + 4 * 10);
});

test("host links with an admin key still fit", () => {
  const url = "https://si-kui-a.github.io/group-dinner-open/#r=" + "x".repeat(24) + "&k=" + "y".repeat(48);
  assert.ok(qrMatrix(url).length >= 21);
});

test("text beyond version 13 throws qr_too_long", () => {
  assert.throws(() => qrMatrix("a".repeat(400)), /qr_too_long/);
});
