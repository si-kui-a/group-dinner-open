import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { MENU } from "../menu-data.js";
import { CONFIG, CONFIG_NICK, localApi, onlineApi, createRoomSession, hasBackend, loginByPassword, formatCode, normCode } from "../store.js";
import { roomDates } from "../core.js";

// Minimal Storage stand-in for node.
function fakeStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}
const code = (p) => p.then(() => null, (e) => e.code);
const FUTURE = new Date(Date.now() + 864e7).toISOString();
const PAST = new Date(Date.now() - 864e5).toISOString();

const CODES = new Map(); // room id -> generated room code, so helpers can log in
async function newRoom(api, over = {}) {
  const r = await api.createRoom({ title: "t", start: "2027-01-02", end: "2027-01-22", max: 5, deadline: FUTURE, ...over });
  CODES.set(r.room, r.guest_key);
  return r;
}
async function sess(api, room, store = fakeStorage()) {
  const s = createRoomSession(room, { api, session: store, local: fakeStorage() });
  await s.login(CODES.get(room));
  return s;
}

test("menu rows are well formed and ids unique", () => {
  assert.ok(MENU.length > 100);
  assert.equal(new Set(MENU.map((x) => x.id)).size, MENU.length);
  for (const x of MENU) {
    assert.ok(["1", "2", "all"].includes(x.floor), x.id);
    assert.ok(["food", "drink"].includes(x.kind), x.id);
    if (x.kind === "food") assert.equal(x.floor, "all", x.id);
    if (x.floor === "all" && x.kind === "drink") assert.ok(x.id.startsWith("A-"), x.id); // drinks sold on both floors are merged
    assert.ok(Number.isInteger(x.price) && x.price > 0, x.id);
  }
});

test("drinks identical on both floors are one shared item, counted on each floor", () => {
  const shared = MENU.filter((x) => x.kind === "drink" && x.floor === "all");
  assert.equal(shared.length, 4);
  assert.equal(MENU.length, 160);
});

test("a checkout without config.js runs in local mode, never against the placeholders", { skip: existsSync(new URL("../config.js", import.meta.url)) && "a local config.js is present" }, () => {
  assert.equal(hasBackend(), false);
  assert.equal(CONFIG.supabaseUrl, "");
});

test("roomDates builds the inclusive list and rejects bad ranges", () => {
  assert.equal(roomDates("2027-01-02", "2027-01-22").length, 21);
  assert.deepEqual(roomDates("2027-01-30", "2027-02-02"), ["2027-01-30", "2027-01-31", "2027-02-01", "2027-02-02"]);
  assert.deepEqual(roomDates("2027-01-22", "2027-01-02"), []);
  assert.deepEqual(roomDates("x", "2027-01-02"), []);
  assert.equal(roomDates("2027-01-01", "2027-03-01").length, 60);
  assert.deepEqual(roomDates("2027-01-01", "2027-03-02"), []);
});

test("local api: wrong code, unknown room and empty title", async () => {
  globalThis.localStorage = fakeStorage();
  const api = localApi(globalThis.localStorage);
  const { room } = await newRoom(api);
  assert.deepEqual(await api.join(room, "nope"), { error: "bad_password" });
  assert.deepEqual(await api.join("ghost", CODES.get(room)), { error: "bad_password" });
  assert.equal(await code(newRoom(api, { title: "" })), "bad_input");
});

test("local api: save, list, nick ownership, final lock", async () => {
  const api = localApi(fakeStorage());
  const { room } = await newRoom(api);
  const a = await sess(api, room);
  await a.save("amy", { floor: "2" });
  assert.deepEqual((await a.get()).rows, [{ nick: "amy", floor: "2" }]);
  // another device (different local secret) cannot take over the nick
  const other = createRoomSession(room, { api, session: fakeStorage(), local: fakeStorage() });
  await other.login(CODES.get(room));
  assert.equal(await code(other.save("amy", { floor: "1" })), "nick_taken");
  await a.save("amy", { floor: "1", final: true });
  assert.equal(await code(a.save("amy", { floor: "2" })), "final_locked");
});

test("local api: cap counts heads and compares new minus old", async () => {
  const api = localApi(fakeStorage());
  const { room } = await newRoom(api, { max: 3 });
  const s = await sess(api, room);
  await s.save("a", { extra: 1 }); // 2 heads
  await s.save("b", {}); // 3 heads, full
  assert.equal(await code(s.save("c", {})), "full");
  await s.save("a", { extra: 0 }); // shrinking own reply is fine
  await s.save("c", {});
  assert.equal((await s.get()).room.total, 3);
});

test("local api: deadline blocks writes but not reads; __config is exempt", async () => {
  const api = localApi(fakeStorage());
  const { room } = await newRoom(api, { deadline: PAST });
  const s = await sess(api, room);
  assert.equal(await code(s.save("a", {})), "closed");
  await s.save(CONFIG_NICK, { early: true });
  assert.equal(await code(s.save(CONFIG_NICK, { evil: 1 })), "bad_input");
  assert.equal((await s.get()).rows.length, 1);
});

test("admin: key login, update range/cap, delete; participants cannot", async () => {
  const api = localApi(fakeStorage());
  const { room, admin_key } = await newRoom(api);
  const s = await sess(api, room);
  await s.save("amy", {});
  assert.equal(await code(s.adminUpdate({ start: "2027-01-02", end: "2027-01-10", max: 9, deadline: null })), "bad_token");
  const store = fakeStorage();
  const adm = createRoomSession(room, { api, session: store, local: fakeStorage() });
  adm.setAdminKey(admin_key);
  await adm.adminUpdate({ start: "2027-01-02", end: "2027-01-10", max: 9, deadline: null });
  assert.equal((await adm.get()).room.max_people, 9);
  assert.equal(await code(adm.adminUpdate({ start: "2027-01-02", end: "2027-01-10", max: 0, deadline: null })), "bad_input");
  await adm.adminDelete("amy");
  assert.equal((await adm.get()).rows.length, 0);
  // an expired token is re-issued silently from the stored admin key
  store.setItem(`gdo:tok:${room}`, "stale");
  assert.equal((await adm.get()).room.is_admin, true);
});

test("session without token or key reports bad_token", async () => {
  const api = localApi(fakeStorage());
  const { room } = await newRoom(api);
  const s = createRoomSession(room, { api, session: fakeStorage(), local: fakeStorage() });
  assert.equal(await code(s.get()), "bad_token");
});

test("online api: retries 500 and network errors; business errors surface at once", async () => {
  const saved = { ...CONFIG };
  CONFIG.supabaseUrl = "https://x.example/";
  CONFIG.supabaseAnonKey = "anon";
  const realFetch = globalThis.fetch;
  let calls = 0, url = "";
  try {
    const api = onlineApi();
    globalThis.fetch = async (u) => {
      url = u; calls++;
      if (calls === 1) return { ok: false, status: 500 };
      if (calls === 2) throw new TypeError("offline");
      return { ok: true, status: 200, json: async () => ({ token: "t" }) };
    };
    assert.deepEqual(await api.join("r", "pw"), { token: "t" });
    assert.equal(calls, 3);
    assert.equal(url, "https://x.example/rest/v1/rpc/gdo_join_room");

    calls = 0;
    globalThis.fetch = async () => (calls++, { ok: false, status: 400, json: async () => ({ code: "P0001", message: "full" }) });
    assert.equal(await code(api.save("r", "t", "n", {}, "s")), "full");
    assert.equal(calls, 1);

    calls = 0;
    globalThis.fetch = async () => (calls++, { ok: false, status: 429 });
    assert.equal(await code(api.getRoom("r", "t")), "rate_limited");
    assert.equal(calls, 1);

    calls = 0;
    globalThis.fetch = async () => (calls++, { ok: false, status: 503 });
    assert.equal(await code(api.getRoom("r", "t")), "network");
    assert.equal(calls, 3);
  } finally {
    globalThis.fetch = realFetch;
    Object.assign(CONFIG, saved);
  }
});

test("room code is 12 chars from the safe alphabet and unique per room", async () => {
  const api = localApi(fakeStorage());
  const a = await newRoom(api), b = await newRoom(api);
  assert.match(a.guest_key, /^[A-HJ-NP-Z2-9]{12}$/);
  assert.notEqual(a.guest_key, b.guest_key);
  assert.match(formatCode(a.guest_key.toLowerCase()), /^[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal(normCode(" ab-cd 12 "), "ABCD12");
});

test("friend link key enters the room with no code typed, and a bad key is bad_key", async () => {
  const api = localApi(fakeStorage());
  const { room, guest_key } = await newRoom(api);
  const s = createRoomSession(room, { api, session: fakeStorage(), local: fakeStorage() });
  s.setGuestKey(guest_key);
  assert.equal(s.hasGuestKey(), true);
  const r = await s.get();
  assert.equal(r.room.is_admin, false);
  assert.equal(r.room.guest_key, undefined);
  const bad = createRoomSession(room, { api, session: fakeStorage(), local: fakeStorage() });
  bad.setGuestKey("A".repeat(12));
  assert.equal(await code(bad.get()), "bad_key");
});

test("code-only entry accepts dashes and lowercase; a wrong code is bad_password", async () => {
  const api = localApi(fakeStorage());
  const { room, guest_key } = await newRoom(api);
  const session = fakeStorage();
  assert.equal(await loginByPassword(formatCode(guest_key).toLowerCase(), { api, session }), room);
  assert.ok(session.getItem(`gdo:tok:${room}`));
  assert.equal(await code(loginByPassword("WRONG-CODE-0000", { api, session })), "bad_password");
});

test("login() accepts a formatted code typed by hand", async () => {
  const api = localApi(fakeStorage());
  const { room, guest_key } = await newRoom(api);
  const s = createRoomSession(room, { api, session: fakeStorage(), local: fakeStorage() });
  await s.login(` ${formatCode(guest_key).toLowerCase()} `);
  assert.equal((await s.get()).room.is_admin, false);
});

test("admin sees the guest key in room info so the link can be re-copied", async () => {
  const api = localApi(fakeStorage());
  const { room, admin_key, guest_key } = await newRoom(api);
  const s = createRoomSession(room, { api, session: fakeStorage(), local: fakeStorage() });
  s.setAdminKey(admin_key);
  assert.equal((await s.get()).room.guest_key, guest_key);
});

test("local api: __config values are validated like migration 003", async () => {
  const api = localApi(fakeStorage());
  const { room } = await newRoom(api, {});
  const s = await sess(api, room);
  await s.save(CONFIG_NICK, { hostess: 0, early: false });
  await s.save(CONFIG_NICK, { hostess: null });
  for (const bad of [{ hostess: "x" }, { hostess: -1 }, { hostess: 21 }, { hostess: 1.5 }, { early: "yes" }, { hours: 99 }]) {
    assert.equal(await code(s.save(CONFIG_NICK, bad)), "bad_input", JSON.stringify(bad));
  }
});
