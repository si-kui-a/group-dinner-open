// Client for the gdo_* RPC functions (see schema.sql). The browser never touches a table:
// every call goes through /rest/v1/rpc/<name>. Without a config.js it falls back to a local
// simulation of the same API so the page can be tried offline (data stays in this browser only).
// config.js is git-ignored; without it (or with the example placeholders) the page runs in local mode.
const loaded = await import("./config.js").then((m) => m.CONFIG, () => ({}));
export const CONFIG = { supabaseUrl: "", supabaseAnonKey: "", ...loaded };

export const CONFIG_NICK = "__config";

// Server error codes (raise exception '<code>') -> message shown to the user.
export const ERROR_TEXT = {
  closed: "收件期限已過，不能再送出或修改。",
  full: "人數已額滿，無法再加入。",
  locked: "密碼錯誤次數過多，這個房間暫時鎖定 10 分鐘。",
  bad_password: "密碼不正確。",
  bad_token: "登入已過期，請重新輸入密碼。",
  bad_key: "管理金鑰不正確。",
  bad_input: "輸入內容不符合規則，請檢查後再試。",
  not_found: "找不到這個房間。",
  nick_taken: "這個暱稱已被別的裝置使用，請換一個暱稱。",
  final_locked: "這個暱稱已送出最終選擇，不能再修改。",
  rate_limited: "操作太頻繁，稍後會自動重試。",
  network: "連線不穩，請稍後再試。",
};
export const errorText = (e) => ERROR_TEXT[e?.code] || ERROR_TEXT.network;

const fail = (code) => Object.assign(new Error(code), { code });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hex = (n) => Array.from(crypto.getRandomValues(new Uint8Array(n)), (b) => b.toString(16).padStart(2, "0")).join("");

// ---- online: PostgREST RPC with retry on network errors and 5xx only ----
export function onlineApi() {
  const base = CONFIG.supabaseUrl.replace(/\/+$/, "");
  async function rpc(name, body) {
    let last;
    for (let i = 0; i < 3; i++) {
      try {
        const res = await fetch(`${base}/rest/v1/rpc/${name}`, {
          method: "POST",
          headers: { apikey: CONFIG.supabaseAnonKey, Authorization: `Bearer ${CONFIG.supabaseAnonKey}`, "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        if (res.ok) return await res.json();
        if (res.status === 429) throw fail("rate_limited");
        if (res.status >= 500) { last = fail("network"); }
        else {
          // 4xx: a business error. The message is the code raised in the function.
          let msg = "";
          try { msg = (await res.json()).message || ""; } catch { /* body not JSON */ }
          throw fail(msg in ERROR_TEXT ? msg : "network");
        }
      } catch (e) {
        if (e.code) throw e; // already classified, do not retry
        last = fail("network");
      }
      await sleep(400 * 2 ** i);
    }
    throw last;
  }
  return {
    mode: "online",
    createRoom: (a) => rpc("gdo_create_room", { p_title: a.title, p_password: a.password, p_start: a.start, p_end: a.end, p_max: a.max, p_deadline: a.deadline }),
    join: (room, password) => rpc("gdo_join_room", { p_room: room, p_password: password }),
    adminJoin: (room, key) => rpc("gdo_admin_join", { p_room: room, p_admin_key: key }),
    getRoom: (room, token) => rpc("gdo_get_room", { p_room: room, p_token: token }),
    save: (room, token, nick, data, secret) => rpc("gdo_save_response", { p_room: room, p_token: token, p_nick: nick, p_data: data, p_secret: secret }),
    adminUpdate: (room, token, a) => rpc("gdo_admin_update_room", { p_room: room, p_token: token, p_start: a.start, p_end: a.end, p_max: a.max, p_deadline: a.deadline }),
    adminDelete: (room, token, nick) => rpc("gdo_admin_delete_response", { p_room: room, p_token: token, p_nick: nick }),
  };
}

// ---- local simulation (same codes as the server; passwords are NOT hashed, testing only) ----
export function localApi(storage = globalThis.localStorage) {
  const KEY = "gdo:local";
  const load = () => JSON.parse(storage.getItem(KEY) || '{"rooms":{},"rows":{},"tokens":{}}');
  const put = (db) => storage.setItem(KEY, JSON.stringify(db));
  const headsOf = (d) => 1 + Math.min(9, Math.max(0, Math.floor(+d?.extra || 0)));
  const total = (db, room) => Object.entries(db.rows[room] || {}).filter(([n]) => n !== CONFIG_NICK).reduce((s, [, r]) => s + headsOf(r.data), 0);
  const auth = (db, room, tok) => {
    const t = db.tokens[tok];
    if (!t || t.room !== room) throw fail("bad_token");
    return t.admin;
  };
  const issue = (db, room, admin) => { const t = hex(24); db.tokens[t] = { room, admin }; return t; };
  const valid = (a) => a.start && a.end && a.end >= a.start && (Date.parse(a.end) - Date.parse(a.start)) / 864e5 <= 59 && a.max >= 2 && a.max <= 100;
  return {
    mode: "local",
    async createRoom(a) {
      if (!a.title || a.title.length > 60 || (a.password || "").length < 6 || (a.password || "").length > 72 || !valid(a)) throw fail("bad_input");
      const db = load(), id = hex(8), key = hex(16);
      db.rooms[id] = { id, title: a.title, pw: a.password, key, date_start: a.start, date_end: a.end, max_people: a.max, deadline: a.deadline || null };
      db.rows[id] = {};
      put(db);
      return { room: id, admin_key: key };
    },
    async join(room, password) {
      const db = load(), r = db.rooms[room];
      if (!r || r.pw !== password) return { error: "bad_password" };
      const token = issue(db, room, false); put(db);
      return { token };
    },
    async adminJoin(room, key) {
      const db = load(), r = db.rooms[room];
      if (!r || r.key !== key) throw fail("bad_key");
      const token = issue(db, room, true); put(db);
      return { token };
    },
    async getRoom(room, token) {
      const db = load(), adm = auth(db, room, token), r = db.rooms[room];
      return {
        room: { id: r.id, title: r.title, date_start: r.date_start, date_end: r.date_end, max_people: r.max_people, deadline: r.deadline, now: new Date().toISOString(), is_admin: adm, total: total(db, room) },
        rows: Object.entries(db.rows[room]).map(([nick, v]) => ({ nick, data: v.data, updated_at: v.at })),
      };
    },
    async save(room, token, nick, data, secret) {
      const db = load(); auth(db, room, token);
      const r = db.rooms[room], rows = db.rows[room], old = rows[nick];
      if (!nick || nick.length > 20 || typeof data !== "object" || Array.isArray(data) || data === null) throw fail("bad_input");
      if (nick === CONFIG_NICK) {
        if (Object.keys(data).some((k) => !["hours", "early", "hostess"].includes(k))) throw fail("bad_input");
        rows[nick] = { data, at: new Date().toISOString() }; put(db); return { ok: true };
      }
      if (r.deadline && Date.parse(r.deadline) <= Date.now()) throw fail("closed");
      if (old) {
        if (old.data.final) throw fail("final_locked");
        if (old.secret && old.secret !== secret) throw fail("nick_taken");
      } else if (Object.keys(rows).length >= 150) throw fail("full");
      if (total(db, room) - (old ? headsOf(old.data) : 0) + headsOf(data) > r.max_people) throw fail("full");
      rows[nick] = { data, secret, at: new Date().toISOString() };
      put(db);
      return { ok: true };
    },
    async adminUpdate(room, token, a) {
      const db = load();
      if (!auth(db, room, token)) throw fail("bad_token");
      if (!valid(a) || a.max < total(db, room)) throw fail("bad_input");
      Object.assign(db.rooms[room], { date_start: a.start, date_end: a.end, max_people: a.max, deadline: a.deadline || null });
      put(db); return { ok: true };
    },
    async adminDelete(room, token, nick) {
      const db = load();
      if (!auth(db, room, token)) throw fail("bad_token");
      if (nick !== CONFIG_NICK) delete db.rows[room][nick];
      put(db); return { ok: true };
    },
  };
}

export const hasBackend = () =>
  /^https:\/\/[a-z0-9-]+\.supabase\.co\/?$/i.test(CONFIG.supabaseUrl) && !CONFIG.supabaseUrl.includes("YOUR-PROJECT") && !!CONFIG.supabaseAnonKey && !CONFIG.supabaseAnonKey.startsWith("YOUR-");

// ---- session helper bound to one room ----
// Token and admin key live in sessionStorage (gone when the tab closes); the per-nick secret that
// proves nick ownership lives in localStorage so a reload can still edit the same draft.
export function createRoomSession(room, { api = hasBackend() ? onlineApi() : localApi(), session = globalThis.sessionStorage, local = globalThis.localStorage } = {}) {
  const tokKey = `gdo:tok:${room}`, adminKey = `gdo:key:${room}`;
  const secretKey = (nick) => `gdo:secret:${room}:${nick}`;
  const secretFor = (nick) => {
    let s = local.getItem(secretKey(nick));
    if (!s) { s = hex(16); local.setItem(secretKey(nick), s); }
    return s;
  };
  // Re-authenticate with the admin key if we have one; otherwise the caller must ask for the password.
  async function reauth() {
    const k = session.getItem(adminKey);
    if (!k) throw fail("bad_token");
    session.setItem(tokKey, (await api.adminJoin(room, k)).token);
  }
  async function authed(fn) {
    if (!session.getItem(tokKey)) await reauth();
    try { return await fn(session.getItem(tokKey)); }
    catch (e) {
      if (e.code !== "bad_token") throw e;
      await reauth();
      return fn(session.getItem(tokKey));
    }
  }
  return {
    mode: api.mode,
    hasToken: () => !!session.getItem(tokKey),
    hasAdminKey: () => !!session.getItem(adminKey),
    setAdminKey: (k) => session.setItem(adminKey, k),
    async login(password) {
      const r = await api.join(room, password);
      if (r.error) throw fail(r.error);
      session.setItem(tokKey, r.token);
    },
    async loginAdmin() { await reauth(); },
    logout: () => session.removeItem(tokKey),
    async get() {
      const r = await authed((t) => api.getRoom(room, t));
      return { room: r.room, rows: r.rows.map((x) => ({ nick: x.nick, ...x.data })) };
    },
    save: (nick, data) => authed((t) => api.save(room, t, nick, data, nick === CONFIG_NICK ? "" : secretFor(nick))),
    adminUpdate: (a) => authed((t) => api.adminUpdate(room, t, a)),
    adminDelete: (nick) => authed((t) => api.adminDelete(room, t, nick)),
  };
}

export const createRoomApi = () => (hasBackend() ? onlineApi() : localApi());
