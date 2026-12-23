import { MENU } from "./menu-data.js";
import { rawLine, FINISH_BY, EARLY_LABEL, NOON_LABEL, FOOD_FROM, stayHours, slotWindow, clock, heads, headCount, MAX_EXTRA, SLOTS, WEEKDAYS, FLOOR_NAME, CAP_HOURS, withFee, median, dateRange, availability, attendeesOn, offSummary, commonDays, splitTwoGroups, groupTopPlans, plan, openDates, topSlots, topPlans, pickTop, upcoming, ymd, md, dayLabel } from "./core.js";
import { CONFIG_NICK, errorText, createRoomApi, createRoomSession, hasBackend, loginByPassword, formatCode } from "./store.js";
import { roomDates, normalizePerson, budgetLow, withoutAlcohol } from "./core.js";
import { renderShare } from "./share.js";
import { esc, planName, top5Card, splitTop5, planCard as planCardOf, setHtmlKeepOpen, validNick } from "./view.js";
import { mountScrollFab } from "./scroll-fab.js";

mountScrollFab();
const $ = (id) => document.getElementById(id);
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
// The hash carries the room id, so the jump bar must scroll in place instead of navigating to "#section".
document.querySelector(".jump-bar")?.addEventListener("click", (e) => {
  const a = e.target.closest("a[href^='#']");
  if (!a) return;
  e.preventDefault();
  document.getElementById(a.getAttribute("href").slice(1))?.scrollIntoView({ behavior: "smooth", block: "start" });
});
const show = (...ids) => ["home", "gate", "admin", "survey"].forEach((id) => ($(id).hidden = !ids.includes(id)));

const me = { nick: "", extra: 0, askCosplay: false, floor: null, budget: null, early: false, hours: CAP_HOURS, dishes: [], offDates: {}, offWeek: {}, prefDates: [] };
let cfg = { early: false, hostess: null }; // hostess: null = floor default (2F adds 1 鐘), 0 = off
let people = [];
let info = null; // room settings from the server
let serverSkew = 0; // server now minus client now, so the deadline never depends on the client clock
let savedNick = localStorage.getItem(`gdo:me:${room}`) || "";
// Set only after the final submit succeeded; this nick can no longer be edited from this browser.
// Host who must attend both split groups: picked in the results, remembered per room in this browser.
let orgNick = localStorage.getItem(`gdo:org:${room}`) || "";
const organizerNick = () => orgNick;
const organizerFixed = () => false;
// Extra people (besides the host) who attend BOTH groups; only days they are free count. Remembered per room.
let extraNicks = (() => { try { return JSON.parse(localStorage.getItem(`gdo:orgx:${room}`) || "[]").filter((x) => typeof x === "string"); } catch { return []; } })();
let finalNick = localStorage.getItem(`gdo:final:${room}`) || "";
let top5Scope = "all"; // Top 5 audience when the people are split: "all" | "A" | "B"
const MENU_DRY = withoutAlcohol(MENU); // built once so the plan cache keeps keying on the same array
let top5Cfg = { hostess: null, ktv: false, mode: "late", heads: 0, dishes: 0, wine: true }; // wine=false drops alcohol from the Top 5 menu // UI-only: Top 5 has its own copy of the toggles, computed apart from the plan cards
let ktv1 = false; // UI-only (not saved: the server only stores hours/early/hostess): add the 1F KTV room fee
let viewMode = "late"; // UI-only (never saved): "late" | "early" | "noon" — which entry the floor cards show
const modeOf = (p) => (p.early ? "early" : p.noon ? "noon" : "late");
let delay = 3000;
const pastDeadline = () => !!info?.deadline && Date.now() + serverSkew > Date.parse(info.deadline);
const locked = () => (!!finalNick && me.nick.trim() === finalNick) || pastDeadline();
let dates = [];
let selDate = "";

// ---- inputs (rendered once so polling never steals focus) ----
const toggle = (arr, v) => (arr.includes(v) ? arr.filter((x) => x !== v) : [...arr, v]);
// attrs = extra attributes for the button (e.g. `data-floor="1"`); never user text unless already escaped.
const chip = (text, on, attrs = "") => `<button type="button" class="chip" aria-pressed="${on}"${attrs ? ` ${attrs}` : ""}>${esc(text)}</button>`;

// Hostess / KTV toggles plus the three pricing modes; `a` supplies each button's data-* attribute (plan list vs Top 5).
const MODE_CHIPS = [["late", () => "原價（不限時間）"], ["early", () => `${EARLY_LABEL}（餐點半價）`], ["noon", () => NOON_LABEL]];
const modeChips = (s, a) => chip("2F 預設含公關 1 鐘", s.hostess, a.hostess) + chip("1F 加 KTV 包廂", s.ktv, a.ktv)
  + `<span class="seg">${MODE_CHIPS.map(([m, t]) => chip(t(), s.mode === m, a.mode(m))).join("")}</span>`;

function renderWeek() {
  const head = `<span></span>${SLOTS.map((s) => `<span class="note">${esc(s.label)}</span>`).join("")}`;
  const rows = WEEKDAYS.map((w, d) =>
    `<span>週${w}</span>` + SLOTS.map((s) => `<button type="button" class="chip on-off" data-wd="${d}" data-slot="${s.id}" aria-pressed="${!!me.offWeek[d]?.includes(s.id)}" aria-label="週${w} ${esc(s.label)} 不行" title="不行">✕</button>`).join(""),
  ).join("");
  $("weekGrid").innerHTML = head + rows;
}

// One date button (M/D plus weekday); attrs carry the data-* hooks and aria state.
const dayBtn = (d, attrs) => `<button type="button" class="chip day" ${attrs}>${md(d)}<small>${WEEKDAYS[new Date(d + "T00:00:00").getDay()]}</small></button>`;
// Every date stays selectable; dates someone else has blocked are only dimmed.
function renderOffDate() {
  const others = people.filter((p) => p.nick && p.nick !== me.nick.trim());
  const open = new Set(openDates(others, dates));
  const mine = (d) => (me.offDates[d]?.length || 0) > 0;
  $("dateGrid").innerHTML = dates.map((d) => {
    return dayBtn(d, `data-pick="${d}" data-mine="${mine(d)}" aria-pressed="${d === selDate}"${open.has(d) ? "" : ' style="opacity:.55" title="已有人不行"'}`);
  }).join("");
  $("hiddenNote").textContent = dates.length ? "" : "可填寫的日期已全部過去，無法再標示不行的時間。";
  $("prefGrid").innerHTML = dates.filter((d) => open.has(d)).map((d) => {
    return dayBtn(d, `data-pref="${d}" aria-pressed="${!!me.prefDates?.includes(d)}"`);
  }).join("");
  $("offSlots").innerHTML = selDate && dates.includes(selDate) ?SLOTS.map((s) => `<button type="button" class="chip on-off" data-slot="${s.id}" aria-pressed="${!!me.offDates[selDate]?.includes(s.id)}" aria-label="${esc(s.label)} 不行">${esc(s.label)} ✕</button>`).join("") : "";
}

// Party size stepper (base 1 = just me).
function renderParty() {
  const n = heads(me);
  $("partyPick").innerHTML =
    `<span class="note">同行共幾人（含自己）</span><button type="button" class="chip" data-party="-1" aria-label="減少人數" ${n <= 1 ? "disabled" : ""}>−</button><b class="party-n">${n}</b><button type="button" class="chip" data-party="1" aria-label="增加人數" ${n >= MAX_EXTRA + 1 ? "disabled" : ""}>＋</button>`;
}

function renderFloor() {
  $("floorPick").innerHTML = FLOORS.map(([v, t]) => chip(t, me.floor === v, `data-floor="${v}"`)).join("");
}

// Food shows its half price once I accept finishing the meal by 20:00 (drinks are never discounted).
const shownPrice = (m) => withFee(m.price * (me.early && m.kind === "food" ? 0.5 : 1));
function renderEarly() {
  $("earlyPick").innerHTML = chip(`接受${EARLY_LABEL}（餐點半價）`, !!me.early, 'data-early="1"');
}
// Longest stay I can do; the plans bill and recommend the median of everyone's answers.
function renderStay() {
  $("stayPick").innerHTML = [1, 2, 3].map((h) => chip(`${h} 小時${h === CAP_HOURS ? "以上" : ""}`, me.hours === h, `data-stay="${h}"`)).join("");
}
const dishRow = (m) => `<div class="dish${me.dishes.includes(m.id) ? " picked" : ""}" data-row="${m.id}"><label><input type="checkbox" data-dish="${m.id}" ${me.dishes.includes(m.id) ? "checked" : ""}> ${esc(m.name)}</label><span class="votes" data-votes="${m.id}"></span><span class="price">${shownPrice(m)}</span></div>`;
function group(items, head) {
  // One folded section per category; the first two start open so a long menu stays scannable.
  let cat = "", html = "", n = 0;
  for (const m of items) {
    const c = head ? head(m) : m.cat;
    if (c !== cat) {
      if (n) html += "</details>";
      html += `<details class="cat-fold"${n++ < 2 ? " open" : ""}><summary class="cat">${esc((cat = c))}</summary>`;
    }
    html += dishRow(m);
  }
  return n ? html + "</details>" : html;
}
// "展開全部" opens every category; "只看已選" hides unpicked rows (CSS) and opens the rest so picks are visible.
function menuAct(b) {
  const menu = $("menu");
  if (b.dataset.menuAct === "picked") {
    const on = menu.classList.toggle("only-picked");
    b.setAttribute("aria-pressed", on);
    if (on) menu.querySelectorAll("details").forEach((d) => (d.open = true));
  } else menu.querySelectorAll("details").forEach((d) => (d.open = true));
}
let dishRows = null; // id -> [row, votes label]; rebuilt after the menu markup is replaced
// Early-bird only changes food prices: patch the price text instead of rebuilding ~160 rows.
function refreshPrices() {
  for (const m of MENU) {
    const el = document.querySelector(`[data-row="${m.id}"] .price`);
    if (el) el.textContent = shownPrice(m);
  }
}
function renderMenu() {
  dishRows = null;
  const food = MENU.filter((x) => x.floor === "all");
  // One drinks block for both floors: shared items first, then each floor's own (tagged by floor).
  const drinks = ["all", "2", "1"].flatMap((f) => MENU.filter((x) => x.kind !== "food" && x.floor === f));
  setHtmlKeepOpen($("menu"),
    `<details open><summary><b>餐點（1F、2F 共用）</b></summary>${group(food)}</details>` +
    `<details><summary><b>酒水（1F、2F）</b></summary>${group(drinks, (m) => `${m.floor === "all" ? "共通" : FLOOR_NAME[m.floor]}・${m.cat}`)}</details>`);
}

// ---- results (re-rendered on every poll) ----
// Everyone's stored data plus my unsubmitted draft; the draft is a preview only until "送出".
const roster = () => {
  const mine = me.nick.trim();
  const others = people.filter((p) => p.nick && p.nick !== mine);
  return mine ? [...others, { ...me, nick: mine }] : others;
};


// Pre-submit reminder: unmarked days count as available, which people often read the other way round.
function renderOffHint() {
  const { marked, free } = offSummary(me, dates);
  const warn = marked > 0 && free > marked ? "若你其實只有少數日子能來，請把其他日子也標成「不行」。" : "";
  $("offSummary").textContent = dates.length ? `你目前有 ${marked} 天標了不行，其餘 ${free} 天都算可以。${warn}` : "";
}

// The ONLY way to refresh the results area. Every click, keystroke, checkbox and poll asks here; requests made close
// together collapse into one render (the earliest requested time wins, so typing is throttled, never starved).
// Do not call renderNow() from anywhere else (tests/render-entry.test.mjs enforces this).
let renderTimer = 0, renderDue = Infinity, lastResultsHtml = "";
function scheduleRender(wait = 0) {
  const due = Date.now() + wait;
  if (renderTimer && renderDue <= due) return;
  clearTimeout(renderTimer);
  renderDue = due;
  renderTimer = setTimeout(() => { renderTimer = 0; renderDue = Infinity; renderNow(); }, wait);
}
function renderNow() {
  renderOffHint();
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
    const w = slotWindow(x.slot, stay, rows.find((r) => r.date === x.date), viewMode === "early" ? FINISH_BY : Infinity);
    return `${dayLabel(x.date)}${clock(w.start)}–${clock(w.end)}`;
  };
  const slots5 = named.length ? topSlots(rows, named, 5, viewMode === "early" ? FINISH_BY : Infinity) : [];
  const byNick = new Map(named.map((p) => [p.nick, p]));
  const who = (nick) => esc(nick) + (heads(byNick.get(nick) || {}) > 1 ? `＋${heads(byNick.get(nick)) - 1}` : "");
  const lateNote = (x) => (x.notEarly.length ? `・<span class="tag">無法在 20:00 前完食 ${x.notEarly.reduce((s, n) => s + heads(byNick.get(n)), 0)} 人</span>：${x.notEarly.filter(validNick).map(who).join("、")}` : "");
  const recommend = slots5.length ? `<p class="recommend">推薦：<b>${when(slots5[0])}</b>（可待時長中位數 ${stay} 小時）；${slots5[0].blocked.length ? `<span class="st st-miss">${slots5[0].lostHeads} 人不行</span> ${slots5[0].blocked.filter(validNick).map(who).join("、")}` : "全員可"}${lateNote(slots5[0])}</p>` : "";
  // Two-line slot card: date + status pill, then the "who can't" / "not there by 20:00" notes.
  const top5 = named.length
    ? slots5.map((x, i) => {
      const subs = [];
      if (x.blocked.length) subs.push(`不行：${x.blocked.filter(validNick).map(who).join("、")}`);
      if (x.notEarly.length) subs.push(`20:00 前未到：${x.notEarly.filter(validNick).map(who).join("、")}`);
      const pill = x.blocked.length ? `<span class="st st-miss">${x.lostHeads} 人不行</span>` : '<span class="st st-all">全員可</span>';
      return `<li class="slot"><div class="slot-main"><span>${i + 1}. ${when(x)}${x.hearts ? `・♡ ${x.hearts}` : ""}</span>${pill}</div>${subs.length ? `<div class="slot-sub">${subs.join("　")}</div>` : ""}</li>`;
    }).join("")
    : "";
  const floorCards = ["2", "1"]
    .map((f) => ({ r: plan(f, named, MENU, { ...cfg, ktv: ktv1, early: viewMode === "early", noon: viewMode === "noon" }), l: plan(f, named, MENU, { ...cfg, ktv: ktv1, early: false }) }))
    .filter((x) => x.r)
    .sort((a, b) => a.r.perPerson - b.r.perPerson);
  const earlyN = named.reduce((s, p) => s + (p.early ? heads(p) : 0), 0);
  const dishVotes = {};
  named.forEach((p) => (p.dishes || []).forEach((id) => (dishVotes[id] = (dishVotes[id] || 0) + heads(p))));
  const topDishes = MENU.filter((m) => dishVotes[m.id]).sort((a, b) => dishVotes[b.id] - dishVotes[a.id] || a.id.localeCompare(b.id)).slice(0, 3);
  // No voters -> show a labelled example so the Top 5 area is never blank.
  const example = !named.length;
  const planPeople = example ? [{ nick: "範例", budget: 1500, hours: 3, early: true, floor: "2", dishes: MENU.slice(0, 3).map((m) => m.id) }] : named;
  // Optional typed headcount (UI-only, 0 = everyone): the room and head fees scale to it while dish votes stay as entered.
  const prefDays = [...new Set(named.flatMap((p) => p.prefDates || []))].filter((d) => dates.includes(d)).sort();
  const validNamed = named.filter((p) => validNick(p.nick));
  const split = named.length && !days.length ? splitTwoGroups(validNamed, dates, { organizer: organizerNick(), extras: extraNicks, menu: MENU, cfg: { ...cfg } }) : null;
  // Top 5 audience: everyone, or one split group (its members only; the group's shared slots limit the time modes).
  const grouped = !!(split && split.groups.length);
  const scopeIdx = top5Scope === "A" ? 0 : top5Scope === "B" ? 1 : -1;
  const scopeGroup = split && split.groups.length && scopeIdx >= 0 ? split.groups[scopeIdx] : null;
  const dayPeople = scopeGroup ? planPeople.filter((p) => scopeGroup.nicks.includes(p.nick)) : planPeople;
  const modeFits = (m) => !scopeGroup || m === "late" || scopeGroup.slots.includes("noon") || (m === "early" && scopeGroup.slots.includes("early"));
  const typedN = !example && top5Cfg.heads > 0 ? top5Cfg.heads : 0;
  // One source of truth for the head count: the typed override, else the audience's own count. Typing the default itself is not an override.
  const defHeads = scopeGroup ? scopeGroup.heads : total;
  const isCustom = typedN > 0 && typedN !== defHeads;
  const plans5 = !dayPeople.length || !modeFits(top5Cfg.mode) ? [] : pickTop(topPlans(dayPeople, top5Cfg.wine ? MENU : MENU_DRY, { ...cfg, hostess: top5Cfg.hostess, ktv: top5Cfg.ktv, heads: typedN, dishes: top5Cfg.dishes }, 99).filter((p) => modeOf(p) === top5Cfg.mode), 5);
  const scopeName = scopeGroup ? ` · ${["第一組", "第二組"][scopeIdx]}（${scopeGroup.heads} 人）` : "";

  // No slot works for everyone -> propose at most two groups that each share dates and hours (core.splitTwoGroups).
  const range = (r) => `${clock(r[0])}–${clock(r[1])}`;
  const hoursOf = (day) => day.ranges.reduce((s, r) => s + r[1] - r[0], 0);
  const MODE_NAME = { noon: "13–18 進場", early: "20:00 前結束", late: "一般時段" };
  const groupCard = (g, i) => {
    const days = [...g.days].sort((x, y) => y.hearts - x.hearts || hoursOf(y) - hoursOf(x) || x.date.localeCompare(y.date)).slice(0, 5);
    const pl = g.plan ? `<p class="note-grey">建議 ${MODE_NAME[g.plan.mode]}・${esc(g.plan.label || "")}・約每人 $${Math.round(g.plan.perPerson)}</p>` : "";
    const top = g.plan ? `<p class="note-grey">${["第一組", "第二組"][i]}專屬 Top 5 菜單方案（只算本組成員的點菜與預算）：</p>${splitTop5(groupTopPlans(g, planPeople, top5Cfg.wine ? MENU : MENU_DRY, { ...cfg }, 5))}` : "";
    const pick = days[0] ? `<p class="split-pick"><b>${dayLabel(days[0].date)} ${days[0].ranges.map(range).join("、")}</b>（本組建議日期與時段）</p>` : "";
    return `<div class="split-group"><p><b>${["第一組", "第二組"][i]}・${g.heads} 人</b>：${g.nicks.map(who).join("、")}</p>${pick}${pl}${top}<p class="note-grey">共同可行 ${g.days.length} 天${g.hearts ? `，${g.hearts} 人的愛心日期落在其中` : ""}${g.days.length > days.length ? `，列出前 ${days.length} 天（愛心優先、再比時段長短）` : ""}</p><ul class="split-days">${days.map((d) => `<li>${dayLabel(d.date)} ${d.ranges.map(range).join("、")}${d.hearts ? " ♥" : ""}</li>`).join("")}</ul></div>`;
  };
  const orgPick = `<label class="note-grey">主揪（兩組都到場）：<select id="orgPick"><option value="">不指定</option>${validNamed.map((p) => `<option value="${esc(p.nick)}"${split && split.organizer === p.nick ? " selected" : ""}>${esc(p.nick)}</option>`).join("")}</select></label>`;
  const splitNotes = !split ? "" : [
    split.organizerBlocked ? "主揪在所有日期的所有時段都標了不行，無法讓主揪同時出席兩組。" : "",
    split.organizerMissing ? "找不到主揪的填寫紀錄，已暫時不指定主揪。" : "",
    split.extrasDropped.length ? `${split.extrasDropped.map(who).join("、")} 與主揪（及其他追加者）沒有共同時段，無法兩組都到，已略過。` : "",
  ].filter(Boolean).map((t) => `<p class="note-grey">${t}</p>`).join("");
  const sharedOthers = !split ? [] : split.shared.filter((n) => n !== split.organizer);
  const extrasPick = !split || !split.candidates.length ? "" : `<p class="note-grey">另外要兩組都到場的人（預設只有主揪；只算他有空的日期，點選可追加或取消）：</p><div class="chips">${split.candidates.map((n) => chip(n, sharedOthers.includes(n), `data-xtra="${esc(n)}"`)).join("")}</div>`;
  const splitBox = !split ? ""
    : `<section class="split-box"><h3>沒有全員都可以的日期，建議分兩組</h3>${organizerFixed() ? "" : orgPick}${extrasPick}${splitNotes}${split.groups.length
      ? `<p class="note-grey">已自動分成兩組${split.organizer ? "，主揪兩組都在" : ""}；${split.relaxed ? "沒有任何一組全員同時有空，所以各組只挑一個最多人能到的時段，" : ""}排序依序為：${split.relaxed ? "能到的人數最多、" : ""}兩組人數接近、愛心日期涵蓋多、每人均攤較低、想吃的菜色合意度高、共同時段多、日期早。</p>${split.groups.map(groupCard).join("")}`
      : '<p class="note-grey">就算分成兩組，也找不到各自共同可行的時段，請再放寬「不行」的標記。</p>'}${split.leftOut.length ? `<p class="note-grey">${split.relaxed ? "兩組時段都不行、" : split.organizer ? "與主揪沒有任何共同時段、" : "所有時段都標了不行、"}無法排進任何一組：${split.leftOut.map(who).join("、")}</p>` : ""}</section>`;
  // Plain-text summary for pasting into a chat (replaces the old image card).
  const copyText = example || !slots5.length || !plans5.length ? ""
    : `聚餐建議：${when(slots5[0])}\n${planName(plans5[0])}・${plans5[0].label || ""}・約每人 $${Math.round(plans5[0].perPerson)}（${total} 人）`;
  const shareBox = copyText ? `<p><button type="button" class="chip" data-copy-text="${esc(copyText)}">複製建議文字</button> <span class="note-grey" id="copyMsg" role="status"></span></p>` : "";
  const html = `
    ${splitBox}
    <h3>參與者（${total}）</h3>
    <div class="chips">${named.length ? named.filter((p) => validNick(p.nick)).map((p) => `<span class="tag who">${esc(p.nick)}${heads(p) > 1 ? ` ＋${heads(p) - 1}` : ""}</span>`).join("") : '<span class="empty">尚無資料</span>'}</div>
    <h3>樓層票數</h3>
    <div class="chips"><span class="tag">1F 舞廳 <b>${votes[1]}</b></span><span class="tag">2F KTV <b>${votes[2]}</b></span><span class="tag">都可以 <b>${votes.any}</b></span><span class="tag">接受${EARLY_LABEL} <b>${earlyN}／${total}</b></span>${askN ? `<span class="tag">請代問角色扮演 <b>${askN}</b></span>` : ""}</div>
    ${grouped ? '<p class="note-grey">已分兩組：日期、時段與方案請看上方各組，下方不再列全員合算的結果。</p>' : `<h3>前五組日期與時段</h3>
    ${top5 ? `<ul class="slots">${top5}</ul>` : '<p class="empty">尚無資料</p>'}`}
    <details class="fold"><summary>最多人選的餐點／酒水</summary>
    <div class="chips">${topDishes.length ? topDishes.map((m) => `<span class="tag heat${dishVotes[m.id] / dishVotes[topDishes[0].id] > 0.75 ? " hot" : ""}" style="--v:${dishVotes[m.id] / dishVotes[topDishes[0].id]}">${esc(m.name)} ♡ <b>${dishVotes[m.id]}</b></span>`).join("") : '<span class="empty">尚無資料</span>'}</div></details>
    ${grouped ? "" : `<h3>方案（1F、2F 全列，依全體 ${total} 人計算）</h3>
    ${recommend}
    <div class="chips plan-filter">${modeChips({ hostess: cfg.hostess !== 0, ktv: ktv1, mode: viewMode }, { hostess: 'data-cfg="hostess"', ktv: 'data-view-ktv="1"', mode: (m) => `data-view="${m}"` })}</div>
    ${viewMode === "late" ? "" : `<p class="note-grey">${viewMode === "early" ? "只列 20:00 前開始的時段，半價限餐點、須 20:00 前吃完。" : `餐點不半價（官方未說明），${FOOD_FROM}:00 後才供餐。`}</p>`}
    ${floorCards.length ? floorCards.map((x) => planCardOf(x)).join("") : '<p class="empty">尚無人填寫</p>'}`}
    <h3>符合預算中位數區間 Top 5${example ? "（範例試算：1 人・預算 1500）" : ""}${scopeName}</h3>
    ${split && split.groups.length ? `<span class="seg cap" role="group" aria-label="Top 5 對象">${chip(`全員（${total} 人）`, !scopeGroup, 'data-scope="all"')}${chip(`第一組（${split.groups[0].heads} 人）`, scopeIdx === 0, 'data-scope="A"')}${chip(`第二組（${split.groups[1].heads} 人）`, scopeIdx === 1, 'data-scope="B"')}</span>` : ""}
    <div class="chips plan-filter">${modeChips({ hostess: top5Cfg.hostess !== 0, ktv: top5Cfg.ktv, mode: top5Cfg.mode }, { hostess: 'data-top="hostess"', ktv: 'data-top="ktv"', mode: (m) => `data-top="${m}"` })}<span class="seg" role="group" aria-label="酒水">${chip("有酒", top5Cfg.wine, 'data-top="wine"')}${chip("無酒", !top5Cfg.wine, 'data-top="dry"')}</span></div>
    ${example ? "" : `<div class="top5-ctl"><label class="num-field"><span class="nf-label">試算人數${isCustom ? `<em class="badge-custom">已自訂</em>` : ""}</span><span class="nf-row"><input type="number" id="top5Heads" min="1" max="99" inputmode="numeric" placeholder="${defHeads}" value="${typedN || ""}"> <span>人</span>${isCustom ? `<button type="button" class="chip" data-top5-reset="1">重設</button>` : ""}</span><small>預設帶入${scopeGroup ? ["第一組", "第二組"][scopeIdx] : "全員"}（${defHeads} 人）</small></label><label class="num-field"><span class="nf-label">目標餐點數</span><span class="nf-row"><input type="number" id="top5Dishes" min="1" max="99" inputmode="numeric" placeholder="不限" value="${top5Cfg.dishes || ""}"> <span>道</span></span><small>留空為不限</small></label></div>${prefDays.length && !scopeGroup ? `<div class="day-chips"><span class="note-grey">各日期可成行</span>${prefDays.map((d) => `<span class="day-chip">${md(d)} · ${headCount(attendeesOn(named, d))}人</span>`).join("")}</div>` : ""}`}
    <p class="note-grey">僅影響本區 Top 5 排序，不改動上方方案與群組人數。 <span class="info-tip" tabindex="0" role="note" title="每組右上角標示是否落在預算中位數區間。" aria-label="每組右上角標示是否落在預算中位數區間。">i</span></p>
    ${!modeFits(top5Cfg.mode) ? '<p class="note-grey">這一組的共同時段進不了這個時間模式，請改選「原價」或別的模式。</p>' : !plans5.length ? '<p class="note-grey">此設定下沒有可列的組合（例如沒有人接受 20:00 前完食）。</p>' : ""}
    ${!example && !plans5.some((p) => p.hits) ? '<p class="note-grey">還沒有人選餐點，以下為固定費用試算。</p>' : ""}
    <div class="top5">${plans5.map(top5Card).join("")}</div>
    ${shareBox}
    <p class="note">價格以現場為準。</p>`;
  // Identical markup (e.g. a poll that changed nothing visible) skips DOM replace and canvas repaint.
  if (html !== lastResultsHtml) {
    lastResultsHtml = html;
    setHtmlKeepOpen($("results"), html);
  }

  const top = Math.max(1, ...Object.values(dishVotes));
  if (!dishRows) dishRows = new Map([...document.querySelectorAll("[data-row]")].map((r) => [r.dataset.row, [r, r.querySelector(".votes")]]));
  for (const [id, [row, label]] of dishRows) {
    const v = dishVotes[id] || 0;
    row.style.setProperty("--v", v / top);
    row.classList.toggle("voted", v > 0);
    const t = v ? `♡ ${v}` : "";
    if (label.textContent !== t) label.textContent = t;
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
  if (!dates.includes(selDate)) selDate = "";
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
    people = rows.filter((x) => x.nick !== CONFIG_NICK).map(normalizePerson);
    applyInfo(r, rows);
    // Nothing new from the server (same room info, config and rows): the screen already shows it.
    const sig = JSON.stringify([r, rows]);
    const same = sig === lastPollSig;
    lastPollSig = sig;
    if (r.is_admin) renderAdmin(); else show("survey");
    if (!same) { renderOffDate(); scheduleRender(); }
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
let lastPollSig = "", pollTimer = 0, polling = false;
// Hidden tab: no timer at all (nothing wakes the CPU); one catch-up poll when the tab is shown again.
function loop() {
  clearTimeout(pollTimer);
  if (document.hidden) { pollTimer = 0; return; }
  pollTimer = setTimeout(async () => {
    if (await poll()) loop();
  }, delay);
}
document.addEventListener("visibilitychange", () => {
  if (document.hidden || !polling) return;
  clearTimeout(pollTimer);
  poll().then((again) => { if (again) loop(); });
});

// Any change only updates the local draft and the live preview; nothing reaches the database until submit().
function touch(wait = 0) {
  if (!locked()) localStorage.setItem(`gdo:draft:${room}`, JSON.stringify(me));
  scheduleRender(wait);
}
const TYPING_WAIT = 250; // keystrokes in nick/budget re-render at most this often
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
  if (b.dataset.copyText) {
    const msg = $("copyMsg");
    return navigator.clipboard.writeText(b.dataset.copyText).then(() => { msg.textContent = "已複製"; }, () => { msg.textContent = "此瀏覽器無法複製，請手動選取文字。"; });
  }
  if (b.dataset.menuAct) return menuAct(b);
  if (b.dataset.del) {
    if (!confirm(`刪除「${b.dataset.del}」的回覆？此動作無法復原。`)) return;
    return store.adminDelete(b.dataset.del).then(poll, (err) => ($("admNote").textContent = errorText(err)));
  }
  if (b.dataset.scope) {
    top5Scope = b.dataset.scope;
    // A typed override survives a scope switch (shown as 已自訂 + a reset button); without one the count just follows the new audience.
    return scheduleRender();
  }
  if (b.dataset.top5Reset) {
    top5Cfg.heads = 0;
    return scheduleRender();
  }
  if (b.dataset.xtra) {
    const n = b.dataset.xtra;
    extraNicks = extraNicks.includes(n) ? extraNicks.filter((x) => x !== n) : [...extraNicks, n];
    localStorage.setItem(`gdo:orgx:${room}`, JSON.stringify(extraNicks));
    return scheduleRender();
  }
  if (b.dataset.top) {
    if (b.dataset.top === "hostess") top5Cfg.hostess = top5Cfg.hostess === 0 ? null : 0;
    else if (b.dataset.top === "ktv") top5Cfg.ktv = !top5Cfg.ktv;
    else if (b.dataset.top === "wine" || b.dataset.top === "dry") top5Cfg.wine = b.dataset.top === "wine";
    else top5Cfg.mode = b.dataset.top;
    return scheduleRender();
  }
  if (b.dataset.viewKtv) {
    ktv1 = !ktv1;
    return scheduleRender();
  }
  if (b.dataset.view) {
    viewMode = b.dataset.view;
    return scheduleRender();
  }
  if (b.dataset.cfg === "hostess") {
    cfg.hostess = cfg.hostess === 0 ? null : 0;
    return saveCfg();
  }
  if (locked()) return;
  if (b.dataset.party) {
    me.extra = Math.min(MAX_EXTRA, Math.max(0, heads(me) - 1 + +b.dataset.party));
    renderParty();
  } else if (b.dataset.early) {
    me.early = !me.early;
    renderEarly();
    refreshPrices();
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
  if (e.target.id === "orgPick") {
    orgNick = e.target.value;
    localStorage.setItem(`gdo:org:${room}`, orgNick);
    return scheduleRender();
  }
  if (e.target.id === "top5Dishes") {
    const v = Math.floor(+e.target.value);
    top5Cfg.dishes = v > 0 ? Math.min(99, v) : 0;
    return scheduleRender();
  }
  if (e.target.id === "top5Heads") {
    const v = Math.floor(+e.target.value);
    top5Cfg.heads = v > 0 ? Math.min(99, v) : 0;
    return scheduleRender();
  }
  const t = e.target;
  if (t.dataset.dish) {
    if (locked()) { t.checked = me.dishes.includes(t.dataset.dish); return; }
    me.dishes = toggle(me.dishes, t.dataset.dish);
    t.closest(".dish")?.classList.toggle("picked", t.checked);
    touch();
  }
});
$("nick").addEventListener("input", (e) => { me.nick = e.target.value; say(""); touch(TYPING_WAIT); });
$("budget").addEventListener("input", (e) => {
  me.budget = +e.target.value > 0 ? +e.target.value : null;
  $("budgetWarn").hidden = !budgetLow(me.budget);
  touch(TYPING_WAIT);
});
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
  $("budgetWarn").hidden = !budgetLow(me.budget);
  renderParty(); renderWeek(); renderOffDate(); renderFloor(); renderEarly(); renderStay(); renderMenu();
  polling = true;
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
