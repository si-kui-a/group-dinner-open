import { MENU } from "./menu-data.js";
import { EARLY_BEFORE, stayHours, slotWindow, clock, heads, headCount, MAX_EXTRA, SLOTS, WEEKDAYS, FLOOR_NAME, CAP_HOURS, withFee, median, dateRange, availability, commonDays, plan, openDates, topSlots, topPlans, upcoming, ymd } from "./core.js";
import { CONFIG_NICK, errorText, createRoomApi, createRoomSession, hasBackend, loginByPassword, formatCode } from "./store.js";
import { roomDates } from "./core.js";
import { renderShare } from "./share.js";

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const FLOORS = [["1", "1F 舞廳"], ["2", "2F KTV"], ["any", "都可以"]];

// Hash: "#r=<room>" for guests, "#r=<room>&k=<adminKey>" for the host. No room = home page (create one).
// The admin key is moved into sessionStorage and removed from the address bar right away.
const params = new URLSearchParams(location.hash.slice(1));
const room = /^[\w-]{4,40}$/.test(params.get("r") || "") ? params.get("r") : "";
const store = room ? createRoomSession(room) : null;
if (room && (params.get("k") || params.get("g"))) {
  if (params.get("k")) store.setAdminKey(params.get("k"));
  if (params.get("g")) store.setGuestKey(params.get("g"));
  history.replaceState(null, "", `${location.pathname}${location.search}#r=${room}`);
}
window.addEventListener("hashchange", () => location.reload());
const show = (...ids) => ["home", "gate", "admin", "survey"].forEach((id) => ($(id).hidden = !ids.includes(id)));

const me = { nick: "", extra: 0, askCosplay: false, floor: null, budget: null, early: false, hours: CAP_HOURS, dishes: [], offDates: {}, offWeek: {}, prefDates: [] };
let cfg = { early: false, hostess: 0 };
let people = [];
let info = null; // room settings from the server
let serverSkew = 0; // server now minus client now, so the deadline never depends on the client clock
let savedNick = localStorage.getItem(`gdo:me:${room}`) || "";
// Set only after the final submit succeeded; this nick can no longer be edited from this browser.
let finalNick = localStorage.getItem(`gdo:final:${room}`) || "";
let viewEarly = false; // UI-only (never saved): which 20:00 slot the floor cards show
let delay = 3000;
const pastDeadline = () => !!info?.deadline && Date.now() + serverSkew > Date.parse(info.deadline);
const locked = () => (!!finalNick && me.nick.trim() === finalNick) || pastDeadline();
let dates = [];
let selDate = "";
const md = (d) => `${+d.slice(5, 7)}/${+d.slice(8)}`;

// ---- inputs (rendered once so polling never steals focus) ----
const toggle = (arr, v) => (arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);
const chip = (text, on, extra = "") => `<button type="button" class="chip ${extra}" aria-pressed="${on}">${esc(text)}</button>`;

function renderWeek() {
  const head = `<span></span>${SLOTS.map((s) => `<span class="note">${esc(s.label)}</span>`).join("")}`;
  const rows = WEEKDAYS.map((w, d) =>
    `<span>週${w}</span>` + SLOTS.map((s) => `<button type="button" class="chip on-off" data-wd="${d}" data-slot="${s.id}" aria-pressed="${!!me.offWeek[d]?.includes(s.id)}" aria-label="週${w} ${esc(s.label)} 不行" title="不行">✕</button>`).join(""),
  ).join("");
  $("weekGrid").innerHTML = head + rows;
}

// Every date stays selectable; dates someone else has blocked are only dimmed.
function renderOffDate() {
  const others = people.filter((p) => p.nick && p.nick !== me.nick.trim());
  const open = new Set(openDates(others, dates));
  const mine = (d) => (me.offDates[d]?.length || 0) > 0;
  $("dateGrid").innerHTML = dates.map((d) => {
    const wd = WEEKDAYS[new Date(d + "T00:00:00").getDay()];
    const blocked = !open.has(d);
    return `<button type="button" class="chip day" data-pick="${d}" data-mine="${mine(d)}" aria-pressed="${d === selDate}"${blocked ? ' style="opacity:.55" title="已有人不行"' : ""}>${+d.slice(5, 7)}/${+d.slice(8)}<small>${wd}</small></button>`;
  }).join("");
  $("hiddenNote").textContent = dates.length ? "" : "可填寫的日期已全部過去，無法再標示不行的時間。";
  $("prefGrid").innerHTML = dates.filter((d) => open.has(d)).map((d) => {
    const wd = WEEKDAYS[new Date(d + "T00:00:00").getDay()];
    return `<button type="button" class="chip day" data-pref="${d}" aria-pressed="${!!me.prefDates?.includes(d)}">${+d.slice(5, 7)}/${+d.slice(8)}<small>${wd}</small></button>`;
  }).join("");
  $("offSlots").innerHTML = selDate ? SLOTS.map((s) => `<button type="button" class="chip on-off" data-slot="${s.id}" aria-pressed="${!!me.offDates[selDate]?.includes(s.id)}" aria-label="${esc(s.label)} 不行">${esc(s.label)} ✕</button>`).join("") : "";
}

// Party size stepper (base 1 = just me).
function renderParty() {
  const n = heads(me);
  $("partyPick").innerHTML =
    `<span class="note">同行共幾人（含自己）</span><button type="button" class="chip" data-party="-1" aria-label="減少人數" ${n <= 1 ? "disabled" : ""}>−</button><b class="party-n">${n}</b><button type="button" class="chip" data-party="1" aria-label="增加人數" ${n >= MAX_EXTRA + 1 ? "disabled" : ""}>＋</button>`;
}

function renderFloor() {
  $("floorPick").innerHTML = FLOORS.map(([v, t]) => chip(t, me.floor === v).replace("<button", `<button data-floor="${v}"`)).join("");
}

// Food shows its half price once I accept entering before 20:00 (drinks are never discounted).
const shownPrice = (m) => withFee(m.price * (me.early && m.kind === "food" ? 0.5 : 1));
function renderEarly() {
  $("earlyPick").innerHTML = chip("接受 20:00 前入場（餐點半價）", !!me.early).replace("<button", '<button data-early="1"');
}
// Longest stay I can do; the plans bill and recommend the median of everyone's answers.
function renderStay() {
  $("stayPick").innerHTML = [1, 2, 3].map((h) => chip(`${h} 小時${h === CAP_HOURS ? "以上" : ""}`, me.hours === h).replace("<button", `<button data-stay="${h}"`)).join("");
}
const dishRow = (m) => `<div class="dish" data-row="${m.id}"><label><input type="checkbox" data-dish="${m.id}" ${me.dishes.includes(m.id) ? "checked" : ""}> ${esc(m.name)}</label><span class="votes" data-votes="${m.id}"></span><span class="price">${shownPrice(m)}</span></div>`;
function group(items, withKind) {
  let cat = "", html = "";
  for (const m of items) {
    const c = withKind ? `${m.kind === "food" ? "餐點" : "酒水"}・${m.cat}` : m.cat;
    if (c !== cat) html += `<div class="cat">${esc((cat = c))}</div>`;
    html += dishRow(m);
  }
  return html;
}
function renderMenu() {
  const food = MENU.filter((x) => x.floor === "all");
  const drinks = (f) => MENU.filter((x) => x.floor === f);
  $("menu").innerHTML =
    `<details open><summary><b>餐點（1F、2F 共用）</b></summary>${group(food)}</details>` +
    ["2", "1"].map((f) => `<details><summary><b>${FLOOR_NAME[f]} 酒水</b></summary>${group(drinks(f))}</details>`).join("");
}

// ---- results (re-rendered on every poll) ----
// Everyone's stored data plus my unsubmitted draft; the draft is a preview only until "送出".
const roster = () => {
  const mine = me.nick.trim();
  const others = people.filter((p) => p.nick && p.nick !== mine);
  return mine ? [...others, { ...me, nick: mine }] : others;
};
const planName = (r) => `${r.floor === "1" ? "1F 舞廳" : "2F KTV"} • ${r.early ? "20:00 前入場" : "20:00 後入場"}`;
const STATUS = { ok: ["st-ok", "符合區間"], near: ["st-near", "微超標"], over: ["st-over", "超標"], none: ["st-none", "無預算資料"] };
const top5Card = (p, i) => {
  const [cls, text] = STATUS[p.status];
  const tag = p.status === "near" || p.status === "over" ? `${text} +$${p.over}` : text;
  const chips = p.items.length
    ? p.items.map((m) => `<span class="tag">${esc(m.name)}${p.early && m.kind === "food" ? " ½" : ""}</span>`).join("")
    : '<span class="empty">只有固定費用</span>';
  const range = p.lo == null ? "" : `區間 ${p.lo}–${p.hi}`;
  return `<div class="top-card${i === 0 ? " first" : ""}"><div class="top-head"><span class="rank">#${i + 1}</span><span class="pill-title">${FLOOR_NAME[p.floor]} • ${p.early ? "20:00 前" : "20:00 後"}</span><span class="st ${cls}">${tag}</span></div>
    <p class="note">${esc(p.label)}${range ? `・${range}` : ""}</p><div class="chips">${chips}</div>
    <table><tr><td>包廂／座位（計 ${p.hours} 小時）</td><td class="num">${p.room}</td></tr><tr><td>人頭費（每人入場收一次）</td><td class="num">${p.head}</td></tr><tr><td>公關（${p.hostessUnits} ${p.floor === "1" ? "× 10 分鐘" : "鐘"}）</td><td class="num">${p.hostess}</td></tr>${p.foodSum != null ? `<tr><td>餐點（含服務費）</td><td class="num">${p.foodSum}</td></tr><tr><td>酒水（含服務費）</td><td class="num">${p.drinkSum}</td></tr>` : `<tr><td>餐飲小計（含服務費）</td><td class="num">${p.sum}</td></tr>`}${p.credit ? `<tr><td>人頭費抵餐飲</td><td class="num">−${p.credit}</td></tr>` : ""}</table>
    <div class="total"><span>合計 <b>${p.total}</b></span><span>每人 <b>${p.perPerson}</b></span></div></div>`;
};
const planCard = ({ r, l }) => {
  const diff = viewEarly && l ? l.perPerson - r.perPerson : 0;
  const saveTag = !viewEarly ? "" : diff > 0 ? `<span class="save">省 ${diff} / 人</span>` : '<span class="note-grey">早鳥僅餐點半價</span>';
  const alt = r.combos.slice(1).map((c, i) => `<li>第 ${i + 2} 組：${c.items.map((m) => esc(m.name)).join("、")}（♡ ${c.votes}・合計 ${c.total}・每人 ${c.perPerson}）</li>`).join("");
  const alts = alt ? `<p class="note">其他高票組合（同樣符合預算中位數）</p><ul>${alt}</ul>` : "";
  const rows = r.picked.map((m) => `<tr><td>${esc(m.name)}</td><td class="num" title="${m.votes} 票">♡ ${m.votes}</td><td class="num">${m.line}</td></tr>`).join("");
  // Over-budget dishes stay listed with their price; the extra cost and per-person figure are shown in red.
  const allSum = r.voted.reduce((s, m) => s + m.line, 0);
  const allTotal = r.creditable
    ? r.total - Math.max(r.head, r.itemsSum) + Math.max(r.head, allSum)
    : r.total + allSum - r.itemsSum;
  const skipRows = r.skipped.map((m) => `<tr class="over-row"><td>${esc(m.name)}（超出預算）</td><td class="num">♡ ${m.votes}</td><td class="num">${m.line}</td></tr>`).join("");
  const skip = r.skipped.length ? `<p class="over">全部列入：合計 <b>${allTotal}</b>・每人 <b>${Math.ceil(allTotal / r.n)}</b>，超出預算中位數 ${allTotal - r.cap * r.n}（${Math.ceil(allTotal / r.n) - r.cap} / 人）</p>` : "";
  const over = r.overBudget ? `<p class="over">固定費用（包廂、人頭、公關）已超過人均中位數，請調高預算或換樓層。</p>` : "";
  const lateOnes = r.early && r.earlyCount < r.n ? `<p class="warn">有 ${r.n - r.earlyCount} 人未勾選接受 20:00 前入場，此方案需他們提早到。</p>` : "";
  const head = `人頭費 200×${r.n}`;
  const credit = r.credit ? `<tr><td>人頭費抵餐飲</td><td></td><td class="num">−${r.credit}</td></tr>` : "";
  const split = r.perPerson * r.n - r.total;
  return `<div class="card"><div class="card-head"><b class="pill-title">${planName(r)}</b><span class="meta">${r.n} 人・預算中位數 ${r.cap ?? "—"}/人・${r.earlyCount}／${r.n} 人接受 20:00 前入場</span></div>
    <table><tr><td>${esc(r.roomName)}（${r.n} 人）每小時 ${r.roomRate} × ${r.hours} 小時<small class="hint">${r.floor === "1" ? "1F 為開放座位，座位費最多計 3 小時" : r.early ? "2F 20:00 前入場，包廂只計 1 小時" : "2F 包廂最多計 3 小時，此處用大家「最長可待」的中位數"}</small></td><td></td><td class="num">${r.room}</td></tr>
    <tr><td>${head}<small class="hint">入場每人收一次；${r.creditable ? "可抵餐飲，不足仍收" : "不可抵餐飲"}；官方資料未載明滯留時長，以現場為準</small></td><td></td><td class="num">${r.head}</td></tr>
    <tr><td>公關 ${r.hostessUnits} ${r.floor === "1" ? "× 10 分鐘（每 10 分鐘 260）" : "鐘（每鐘 1800）"}<small class="hint">${r.floor === "1" ? "1F 必點公關，最低節數暫以 6 節（1 小時）計，另加的 +1 為額外 10 分鐘；" : r.hostessUnits ? "" : "未加；"}舞廳原話：「公關一小時6節 1560的。加人頭費一人220元。可以抵餐，公關小姐一個小時1560元。人頭費220 可以抵餐。」最低節數官方尚未確認，6 節為預設值，以現場為準；人頭費可否抵餐的樓層亦未註明</small></td><td></td><td class="num">${r.hostess}</td></tr>${rows}${skipRows}${credit}</table>
    <div class="total"><span>合計 <b>${r.total}</b></span><span>每人 <b>${r.perPerson}</b></span>${saveTag}</div>
    <p class="note">均攤：合計 ${r.total} ÷ ${r.n} 人，無條件進位${split ? `，多收 ${split} 元` : "，剛好整除"}；以上金額皆已含一成服務費${r.creditable ? "。2F 人頭費可抵餐飲，餐飲不足時仍收人頭費" : "。1F 人頭費不可抵餐飲"}</p>${over}${lateOnes}${skip}${alts}</div>`;
};

function renderResults() {
  const named = roster();
  const rows = availability(named, dates);
  const days = commonDays(rows);
  const budgets = named.map((p) => p.budget).filter((b) => b > 0);
  const med = median(budgets);
  const votes = { 1: 0, 2: 0, any: 0 };
  named.forEach((p) => p.floor && (votes[p.floor] += heads(p)));
  const total = headCount(named);
  const askN = named.filter((p) => p.askCosplay).length;
  const lead = votes[1] === votes[2] ? "平手" : votes[1] > votes[2] ? "1F 舞廳" : "2F KTV";

  $("summary").textContent = named.length
    ? `${total} 人填寫・共同可行 ${days.length} 天・人均中位數 ${med ?? "—"}・樓層領先：${named.some((p) => p.floor) ? lead : "—"}`
    : "尚無人填寫，你是第一位！";

  const stay = stayHours(named);
  const when = (x) => {
    const w = slotWindow(x.slot, stay, rows.find((r) => r.date === x.date));
    return `${+x.date.slice(5, 7)}/${+x.date.slice(8)}（週${WEEKDAYS[new Date(x.date + "T00:00:00").getDay()]}）${clock(w.start)}–${clock(w.end)}`;
  };
  const slots5 = named.length ? topSlots(rows, named, 5, viewEarly ? EARLY_BEFORE : Infinity) : [];
  const who = (nick) => esc(nick) + (heads(named.find((p) => p.nick === nick) || {}) > 1 ? `＋${heads(named.find((p) => p.nick === nick)) - 1}` : "");
  const lateNote = (x) => (x.notEarly.length ? `・<span class="tag">20:00 前無法到場 ${x.notEarly.reduce((s, n) => s + heads(named.find((p) => p.nick === n)), 0)} 人</span>：${x.notEarly.map(who).join("、")}` : "");
  const recommend = slots5.length ? `<p class="recommend">推薦：<b>${when(slots5[0])}</b>（可待時長中位數 ${stay} 小時）；${slots5[0].blocked.length ? `${slots5[0].lostHeads} 人不行：${slots5[0].blocked.map(who).join("、")}` : "全員可"}${lateNote(slots5[0])}</p>` : "";
  const top5 = named.length
    ? slots5.map((x, i) => `<li>${i + 1}. ${when(x)}${x.hearts ? `・♡ ${x.hearts}` : ""}・${x.blocked.length ? `<span class="tag">${x.lostHeads} 人不行</span>：${x.blocked.map(who).join("、")}` : '<span class="tag ok">全員可</span>'}${lateNote(x)}</li>`).join("")
    : "";
  const floorCards = ["2", "1"]
    .map((f) => ({ r: plan(f, named, MENU, { ...cfg, early: viewEarly }), l: plan(f, named, MENU, { ...cfg, early: false }) }))
    .filter((x) => x.r)
    .sort((a, b) => a.r.perPerson - b.r.perPerson);
  const earlyN = named.reduce((s, p) => s + (p.early ? heads(p) : 0), 0);
  const dishVotes = {};
  named.forEach((p) => (p.dishes || []).forEach((id) => (dishVotes[id] = (dishVotes[id] || 0) + heads(p))));
  const topDishes = MENU.filter((m) => dishVotes[m.id]).sort((a, b) => dishVotes[b.id] - dishVotes[a.id] || a.id.localeCompare(b.id)).slice(0, 3);
  // No voters -> show a labelled example so the Top 5 area is never blank.
  const example = !named.length;
  const planPeople = example ? [{ nick: "範例", budget: 1500, hours: 3, early: true, floor: "2", dishes: MENU.slice(0, 3).map((m) => m.id) }] : named;
  const plans5 = topPlans(planPeople, MENU, cfg, 5);

  const tally = {};
  named.forEach((p) => (p.prefDates || []).forEach((d) => (tally[d] = (tally[d] || 0) + heads(p))));
  const prefList = Object.entries(tally).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 5);
  const pref = prefList.length
    ? `<h3>最期望的日期</h3><p>${prefList.map(([d, c]) => `${+d.slice(5, 7)}/${+d.slice(8)}（週${WEEKDAYS[new Date(d + "T00:00:00").getDay()]}）♡ ${c}`).map(esc).join("・")}</p>`
    : "";

  $("results").innerHTML = `
    <h3>參與者（${total}）</h3>
    <div class="chips">${named.length ? named.map((p) => `<span class="tag who">${esc(p.nick)}${heads(p) > 1 ? ` ＋${heads(p) - 1}` : ""}</span>`).join("") : '<span class="empty">尚無資料</span>'}</div>
    <h3>樓層票數</h3>
    <div class="chips"><span class="tag">1F 舞廳 <b>${votes[1]}</b></span><span class="tag">2F KTV <b>${votes[2]}</b></span><span class="tag">都可以 <b>${votes.any}</b></span><span class="tag">接受 20:00 前入場 <b>${earlyN}／${total}</b></span>${askN ? `<span class="tag">請代問角色扮演 <b>${askN}</b></span>` : ""}</div>
    <h3>前五組日期與時段</h3>
    ${top5 ? `<ul>${top5}</ul>` : '<p class="empty">尚無資料</p>'}
    ${pref}
    <h3>最多人選的餐點／酒水</h3>
    <div class="chips">${topDishes.length ? topDishes.map((m) => `<span class="tag heat${dishVotes[m.id] / dishVotes[topDishes[0].id] > 0.75 ? " hot" : ""}" style="--v:${dishVotes[m.id] / dishVotes[topDishes[0].id]}">${esc(m.name)} ♡ <b>${dishVotes[m.id]}</b></span>`).join("") : '<span class="empty">尚無資料</span>'}</div>
    <h3>方案（1F、2F 全列，依全體 ${total} 人計算）</h3>
    ${recommend}
    <div class="chips">
      ${chip("公關 +1（2F 一鐘／1F 10 分鐘）", cfg.hostess > 0).replace("<button", '<button data-cfg="hostess"')}
      <span class="seg">${chip("20:00 後入場", !viewEarly).replace("<button", '<button data-view="late"')}${chip("20:00 前入場（早鳥半價）", viewEarly).replace("<button", '<button data-view="early"')}</span>
    </div>
    <p class="note-grey">早鳥僅餐點半價；2F 包廂只算 1 小時；上方推薦與前五組只列 20:00 前入場的時段。</p>
    ${floorCards.length ? floorCards.map(planCard).join("") : '<p class="empty">尚無人填寫</p>'}
    <h3>符合預算中位數區間 Top 5${example ? "（範例試算：1 人・預算 1500）" : ""}</h3>
    <p class="note-grey">與上方「公關 +1」「20:00 前／後入場」同一組設定；每組右上角標示是否落在預算中位數區間。</p>
    ${!example && !plans5.some((p) => p.hits) ? '<p class="note-grey">還沒有人選餐點，以下為固定費用試算。</p>' : ""}
    <div class="top5">${plans5.map(top5Card).join("")}</div>
    <p class="note">價格以現場為準。</p>`;

  const count = (id) => named.reduce((s, p) => s + (p.dishes?.includes(id) ? heads(p) : 0), 0);
  const top = Math.max(1, ...MENU.map((m) => count(m.id)));
  for (const m of MENU) {
    const v = count(m.id);
    const row = document.querySelector(`[data-row="${m.id}"]`);
    if (!row) continue;
    row.style.setProperty("--v", v / top);
    row.classList.toggle("hot", v / top > 0.75);
    row.querySelector(".votes").textContent = v ? `♡ ${v}` : "";
  }
}

// ---- sync ----
const toLocalInput = (iso) => {
  if (!iso) return "";
  const d = new Date(iso);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};
const toIso = (v) => (v ? new Date(v).toISOString() : null);
const fmtTime = (iso) => new Date(iso).toLocaleString("zh-TW", { hour12: false });

// Applies the server's room settings: date range, banner for deadline / cap.
function applyInfo(r, rows) {
  info = r;
  serverSkew = Date.parse(r.now) - Date.now();
  dates = upcoming(roomDates(r.date_start, r.date_end), ymd(new Date(Date.now() + serverSkew)));
  document.title = `${r.title}｜聚餐統計`;
  $("rangeText").textContent = `可填寫 ${md(r.date_start)}–${md(r.date_end)}`;
  const parts = [];
  if (r.deadline) parts.push(pastDeadline() ? `收件已於 ${fmtTime(r.deadline)} 截止，只能查看。` : `收件期限：${fmtTime(r.deadline)}`);
  const left = r.max_people - r.total;
  if (left <= 0 && !rows.some((p) => p.nick === me.nick.trim())) parts.push(`人數已滿（${r.total}／${r.max_people}），無法再新增。`);
  else parts.push(`目前 ${r.total}／${r.max_people} 人`);
  $("banner").textContent = parts.join(" ");
}

async function poll() {
  try {
    const { room: r, rows } = await store.get();
    const c = rows.find((x) => x.nick === CONFIG_NICK);
    if (c) cfg = { ...cfg, ...c };
    people = rows.filter((x) => x.nick !== CONFIG_NICK);
    applyInfo(r, rows);
    if (r.is_admin) renderAdmin(); else show("survey");
    renderOffDate();
    renderResults();
    applyLock();
    $("mode").textContent = store.mode === "local" ? "本機測試模式：資料只存在這個瀏覽器。" : "";
    delay = 3000;
    return true;
  } catch (e) {
    if (e.code === "bad_token") { store.logout(); show("gate"); $("gateNote").textContent = "登入已過期，請重新輸入房間代碼。"; return false; }
    if (e.code === "not_found") { show("home"); $("homeNote").textContent = "找不到這個房間。"; return false; }
    if (e.code === "rate_limited") delay = Math.min(delay * 2, 30000);
    $("mode").textContent = errorText(e) + "（自動重試中）";
    return true;
  }
}
function loop() {
  setTimeout(async () => {
    const again = document.hidden ? true : await poll();
    if (again) loop();
  }, delay);
}

// Any change only updates the local draft and the live preview; nothing reaches the database until submit().
function touch() {
  if (!locked()) localStorage.setItem(`gdo:draft:${room}`, JSON.stringify(me));
  renderResults();
}
const say = (t) => { $("submitNote").textContent = t; };
function applyLock() {
  const on = locked();
  ["nick", "budget", "submit"].forEach((id) => ($(id).disabled = on));
  document.body.classList.toggle("locked", on);
  if (on) say(pastDeadline() ? "收件已截止，不能再修改。" : "已送出最終選擇，不能再修改。");
}
async function submit() {
  if (locked()) return;
  const nick = me.nick.trim();
  if (!nick || nick === CONFIG_NICK) return say("請先填暱稱。");
  if (nick.length > 20) return say("暱稱最多 20 字。");
  if (!me.floor) return say("請先選樓層。");
  $("submit").disabled = true;
  try {
    const { rows } = await store.get();
    if (rows.some((r) => r.nick === nick && r.final)) return say("這個暱稱已有人送出最終選擇，不能覆蓋，請換暱稱。");
    if (!confirm("送出後不能再修改，確定送出嗎？")) return say("已取消，尚未送出。");
    const { nick: _n, ...data } = me;
    await store.save(nick, { ...data, final: true });
    finalNick = savedNick = nick;
    localStorage.setItem(`gdo:me:${room}`, nick);
    localStorage.setItem(`gdo:final:${room}`, nick);
    localStorage.removeItem(`gdo:draft:${room}`);
    await poll();
  } catch (e) {
    if (e.code === "bad_token") { store.logout(); show("gate"); $("gateNote").textContent = "登入已過期，請重新輸入房間代碼；你的草稿還在。"; }
    else say(errorText(e));
  } finally {
    applyLock();
    if (!locked()) $("submit").disabled = false;
  }
}
const saveCfg = async () => {
  try { await store.save(CONFIG_NICK, { ...cfg }); } catch (e) { $("banner").textContent = errorText(e); }
  poll();
};

// ---- home / gate / admin ----
const roomUrl = (id) => `${location.origin}${location.pathname}#r=${id}`;
async function create() {
  const note = $("homeNote");
  note.textContent = "";
  $("createBtn").disabled = true;
  try {
    const r = await createRoomApi().createRoom({
      title: $("newTitle").value.trim(),
      start: $("newStart").value, end: $("newEnd").value,
      max: +$("newMax").value, deadline: toIso($("newDeadline").value),
    });
    const s = createRoomSession(r.room);
    s.setAdminKey(r.admin_key);
    // The admin key is shown once; the host must keep this link, a lost key cannot be recovered.
    note.textContent = "";
    renderShare(note, {
      friendUrl: `${roomUrl(r.room)}&g=${r.guest_key}`, code: formatCode(r.guest_key),
      adminUrl: `${roomUrl(r.room)}&k=${r.admin_key}`,
      onEnter: () => { location.hash = `#r=${r.room}`; },
    });
  } catch (e) {
    note.textContent = errorText(e);
    $("createBtn").disabled = false;
  }
}
async function enter() {
  $("gateNote").textContent = "";
  try {
    if (store.hasAdminKey() && !$("gatePw").value) await store.loginAdmin();
    else await store.login($("gatePw").value);
  } catch (e) { return ($("gateNote").textContent = errorText(e)); }
  $("gatePw").value = "";
  start();
}
let adminFilled = false;
function renderAdmin() {
  show("admin", "survey");
  if (!adminFilled) {
    adminFilled = true;
    $("admStart").value = info.date_start; $("admEnd").value = info.date_end;
    $("admMax").value = info.max_people; $("admDeadline").value = toLocalInput(info.deadline);
    $("tzName").textContent = Intl.DateTimeFormat().resolvedOptions().timeZone;
    $("shareLink").textContent = info.guest_key ? `${roomUrl(room)}&g=${info.guest_key}` : roomUrl(room);
  }
  $("admList").innerHTML = people.map((p) => `<button type="button" class="chip" data-del="${esc(p.nick)}" aria-label="刪除 ${esc(p.nick)} 的回覆">${esc(p.nick)} ✕</button>`).join("") || '<span class="empty">尚無回覆</span>';
}
async function admSave() {
  $("admNote").textContent = "";
  try {
    await store.adminUpdate({ start: $("admStart").value, end: $("admEnd").value, max: +$("admMax").value, deadline: toIso($("admDeadline").value) });
    $("admNote").textContent = "已儲存。";
    await poll();
  } catch (e) { $("admNote").textContent = errorText(e); }
}

// ---- events ----
document.addEventListener("click", (e) => {
  const b = e.target.closest("button");
  if (!b || ["submit", "createBtn", "gateBtn", "admSave"].includes(b.id)) return;
  if (b.dataset.del) {
    if (!confirm(`刪除「${b.dataset.del}」的回覆？此動作無法復原。`)) return;
    return store.adminDelete(b.dataset.del).then(poll, (err) => ($("admNote").textContent = errorText(err)));
  }
  if (b.dataset.view) {
    viewEarly = b.dataset.view === "early";
    return renderResults();
  }
  if (b.dataset.cfg === "hostess") {
    cfg.hostess = cfg.hostess > 0 ? 0 : 1;
    return saveCfg();
  }
  if (locked()) return;
  if (b.dataset.party) {
    me.extra = Math.min(MAX_EXTRA, Math.max(0, heads(me) - 1 + +b.dataset.party));
    renderParty();
  } else if (b.dataset.early) {
    me.early = !me.early;
    renderEarly();
    renderMenu();
  } else if (b.dataset.stay) {
    me.hours = +b.dataset.stay;
    renderStay();
  } else if (b.dataset.wd !== undefined) {
    const d = b.dataset.wd;
    me.offWeek[d] = toggle(me.offWeek[d] || [], b.dataset.slot);
    renderWeek();
  } else if (b.dataset.pref) {
    me.prefDates = toggle(me.prefDates || [], b.dataset.pref);
    renderOffDate();
  } else if (b.dataset.pick) {
    selDate = selDate === b.dataset.pick ? "" : b.dataset.pick;
    return renderOffDate();
  } else if (b.closest("#offSlots") && selDate) {
    me.offDates[selDate] = toggle(me.offDates[selDate] || [], b.dataset.slot);
    renderOffDate();
  } else if (b.dataset.floor) {
    me.floor = b.dataset.floor;
    renderFloor();
  } else return;
  touch();
});
document.addEventListener("change", (e) => {
  const t = e.target;
  if (t.dataset.dish) {
    if (locked()) { t.checked = me.dishes.includes(t.dataset.dish); return; }
    me.dishes = toggle(me.dishes, t.dataset.dish);
    touch();
  }
});
$("nick").addEventListener("input", (e) => { me.nick = e.target.value; say(""); touch(); });
$("budget").addEventListener("input", (e) => { me.budget = +e.target.value > 0 ? +e.target.value : null; touch(); });
$("submit").addEventListener("click", submit);
$("createBtn").addEventListener("click", create);
async function joinByPw() {
  const note = $("joinNote"), btn = $("joinBtn");
  note.textContent = "";
  btn.disabled = true;
  try {
    const id = await loginByPassword($("joinPw").value);
    $("joinPw").value = "";
    location.hash = `#r=${id}`;
  } catch (e) { note.textContent = errorText(e); }
  finally { btn.disabled = false; }
}
$("joinBtn").addEventListener("click", joinByPw);
$("joinPw").addEventListener("keydown", (e) => { if (e.key === "Enter") joinByPw(); });
// Every code field can be revealed so people can check what they typed.
document.querySelectorAll("[data-pw-toggle]").forEach((b) => b.addEventListener("click", () => {
  const input = $(b.dataset.pwToggle), reveal = input.type === "password";
  input.type = reveal ? "text" : "password";
  b.textContent = reveal ? "隱藏代碼" : "顯示代碼";
  b.setAttribute("aria-pressed", String(reveal));
}));
$("gateBtn").addEventListener("click", enter);
$("gatePw").addEventListener("keydown", (e) => { if (e.key === "Enter") enter(); });
$("admSave").addEventListener("click", admSave);

// ---- boot ----
// Called once we hold a token: restore my draft (or my saved reply), then start polling.
async function start() {
  show("survey");
  let draft = null;
  try { draft = JSON.parse(localStorage.getItem(`gdo:draft:${room}`) || "null"); } catch { /* ignore corrupt draft */ }
  if (draft && !finalNick) {
    Object.assign(me, draft);
  } else if (savedNick) {
    me.nick = savedNick; // keep the lock even if the server is unreachable
    const got = await store.get().catch(() => null);
    const mine = got?.rows.find((r) => r.nick === savedNick);
    if (mine) {
      const { nick, final: _f, ...rest } = mine;
      Object.assign(me, { nick }, rest);
    }
  }
  $("nick").value = me.nick;
  $("budget").value = me.budget ?? "";
  renderParty(); renderWeek(); renderOffDate(); renderFloor(); renderEarly(); renderStay(); renderMenu();
  if (await poll()) loop();
}

(function boot() {
  if (!room) {
    show("home");
    const t = new Date(Date.now() + 86400000), e = new Date(Date.now() + 22 * 86400000);
    $("newStart").value = ymd(t); $("newEnd").value = ymd(e);
    $("mode").textContent = store?.mode === "local" || !hasBackend() ? "本機測試模式：資料只存在這個瀏覽器。" : "";
    return;
  }
  if (store.hasToken() || store.hasAdminKey() || store.hasGuestKey()) {
    // Admin key (or a still-valid token): try straight in; a bad token falls back to the password gate.
    show("survey");
    start();
  } else show("gate");
})();
