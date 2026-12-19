// Live end-to-end check against the Supabase project named in config.js.
// Usage: node tools/e2e.mjs
// It leaves one small room titled "e2e-..." behind (anon cannot delete); the optional pg_cron
// cleanup in schema.sql removes it, or delete it in the SQL editor.
import { CONFIG, hasBackend, onlineApi } from "../store.js";

if (!hasBackend()) { console.error("config.js missing or still has placeholders"); process.exit(2); }
const api = onlineApi();
let failed = 0;
const ok = (name, cond) => { console.log(`${cond ? "PASS" : "FAIL"}  ${name}`); if (!cond) failed++; };
const code = async (p) => { try { await p; return "ok"; } catch (e) { return e.code; } };
const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

// 1. Tables must not be readable or writable by anon.
const base = CONFIG.supabaseUrl.replace(/\/+$/, "");
const h = { apikey: CONFIG.supabaseAnonKey, Authorization: `Bearer ${CONFIG.supabaseAnonKey}`, "Content-Type": "application/json" };
for (const t of ["gdo_rooms", "gdo_responses", "gdo_tokens"]) {
  const r = await fetch(`${base}/rest/v1/${t}?select=*&limit=1`, { headers: h });
  const body = r.ok ? await r.json() : [];
  ok(`anon cannot read ${t}`, !r.ok || (Array.isArray(body) && body.length === 0));
  const w = await fetch(`${base}/rest/v1/${t}`, { method: "POST", headers: h, body: "{}" });
  ok(`anon cannot insert ${t}`, !w.ok);
}

// 2. Input validation.
const mk = (o = {}) => ({ title: "e2e-" + Date.now(), password: "secret123", start: day(1), end: day(10), max: 2, deadline: null, ...o });
ok("short password rejected", (await code(api.createRoom(mk({ password: "abc" })))) === "bad_input");
ok("range over 59 days rejected", (await code(api.createRoom(mk({ end: day(80) })))) === "bad_input");

// 3. Room lifecycle.
const { room, admin_key } = await api.createRoom(mk());
ok("room created", !!room && !!admin_key);
ok("wrong password", (await api.join(room, "nope-nope")).error === "bad_password");
const { token } = await api.join(room, "secret123");
ok("right password gives token", !!token);
ok("bad token rejected", (await code(api.getRoom(room, "x".repeat(32)))) === "bad_token");
ok("bad admin key rejected", (await code(api.adminJoin(room, "wrong"))) === "bad_key");
const adm = (await api.adminJoin(room, admin_key)).token;
ok("admin token", !!adm);

ok("save reply A", (await api.save(room, token, "甲", { floor: "2" }, "secA")).ok === true);
ok("other secret cannot take the nick", (await code(api.save(room, token, "甲", { floor: "3" }, "secX"))) === "nick_taken");
ok("same secret can update", (await api.save(room, token, "甲", { floor: "3" }, "secA")).ok === true);
ok("save reply B", (await api.save(room, token, "乙", { floor: "2" }, "secB")).ok === true);
ok("cap reached: third nick refused", (await code(api.save(room, token, "丙", {}, "secC"))) === "full");

const got = await api.getRoom(room, token);
ok("get returns both rows", got.rows.filter((r) => r.nick !== "__config").length === 2 && got.room.total === 2);
ok("participant is not admin", got.room.is_admin === false);
ok("admin flag", (await api.getRoom(room, adm)).room.is_admin === true);

// 4. Admin actions.
ok("cap below current total refused", (await code(api.adminUpdate(room, adm, { start: day(1), end: day(10), max: 1, deadline: null }))) === "bad_input");
ok("participant cannot update", (await code(api.adminUpdate(room, token, { start: day(1), end: day(10), max: 5, deadline: null }))) !== "ok");
ok("admin raises cap", (await api.adminUpdate(room, adm, { start: day(1), end: day(10), max: 5, deadline: null })).ok === true);
ok("third nick now accepted", (await api.save(room, token, "丙", {}, "secC")).ok === true);
ok("admin deletes a reply", (await api.adminDelete(room, adm, "丙")).ok === true);
const past = new Date(Date.now() - 6e4).toISOString();
await api.adminUpdate(room, adm, { start: day(1), end: day(10), max: 5, deadline: past });
ok("deadline passed blocks writes", (await code(api.save(room, token, "丁", {}, "secD"))) === "closed");
ok("deadline passed still readable", !!(await api.getRoom(room, token)).rows);

console.log(failed ? `\n${failed} FAILED (room ${room})` : `\nall passed (room ${room})`);
process.exit(failed ? 1 : 0);
