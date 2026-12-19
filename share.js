// Share cards shown right after a room is created: friend link, host link, QR code.
// Pure DOM (no innerHTML). Links are always the full URL; nothing is sent to any third party.
import { qrMatrix, drawQr } from "./qr.js";

const el = (tag, cls, text) => {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
};

/**
 * Copies text. execCommand runs first because it is synchronous inside the click gesture;
 * navigator.clipboard.writeText can hang forever when the page lacks permission or focus.
 */
export async function copyText(text, input) {
  try {
    input.focus(); input.select();
    if (document.execCommand("copy")) return true;
  } catch { /* fall through to the async API */ }
  try {
    await Promise.race([
      navigator.clipboard.writeText(text),
      new Promise((_, rej) => setTimeout(() => rej(new Error("timeout")), 1500)),
    ]);
    return true;
  } catch { return false; }
}

function linkCard({ title, warn, url, live }) {
  const card = el("div", warn ? "share-card warn" : "share-card");
  card.append(el("h3", "", title));
  if (warn) card.append(el("p", "share-warn", warn));
  const row = el("div", "share-row");
  const input = el("input", "share-url");
  input.type = "text"; input.readOnly = true; input.value = url;
  input.setAttribute("aria-label", title);
  input.addEventListener("focus", () => input.select());
  const btn = el("button", "chip copy-btn", "一鍵複製");
  btn.type = "button";
  let timer;
  btn.addEventListener("click", async () => {
    const ok = await copyText(url, input);
    live.textContent = ok ? `${title}已複製` : "複製失敗，請手動選取網址";
    btn.textContent = ok ? "已複製 ♡" : "請手動複製";
    clearTimeout(timer);
    timer = setTimeout(() => { btn.textContent = "一鍵複製"; }, 2000);
  });
  row.append(input, btn);
  card.append(row);
  return card;
}

function qrPanel({ friendUrl, adminUrl, dialog }) {
  const box = el("div", "share-card qr-card");
  box.append(el("h3", "", "QR Code"));
  const tabs = el("div", "chips");
  const bFriend = el("button", "chip", "朋友版 QR");
  const bAdmin = el("button", "chip", "主辦者版 QR");
  [bFriend, bAdmin].forEach((b) => { b.type = "button"; });
  tabs.append(bFriend, bAdmin);
  const frame = el("div", "qr-frame");
  const canvas = el("canvas", "qr-canvas");
  canvas.setAttribute("role", "img");
  const fail = el("p", "note qr-fail");
  fail.hidden = true;
  frame.append(canvas);
  const actions = el("div", "chips");
  const dl = el("button", "chip", "下載 PNG");
  const zoom = el("button", "chip", "放大掃碼");
  [dl, zoom].forEach((b) => { b.type = "button"; });
  actions.append(dl, zoom);
  box.append(tabs, frame, fail, actions);

  let mode = "friend";
  const current = () => (mode === "friend" ? friendUrl : adminUrl);
  const label = () => (mode === "friend" ? "朋友版" : "主辦者版");
  const render = (target, scale) => {
    try {
      drawQr(target, qrMatrix(current()), { scale });
      return true;
    } catch { return false; }
  };
  const refresh = () => {
    bFriend.setAttribute("aria-pressed", String(mode === "friend"));
    bAdmin.setAttribute("aria-pressed", String(mode === "admin"));
    const ok = render(canvas, 6);
    frame.hidden = !ok; actions.hidden = !ok; fail.hidden = ok;
    fail.textContent = ok ? "" : `QR Code 產生失敗，請改用上方的完整連結：${current()}`;
    canvas.setAttribute("aria-label", `${label()} QR Code`);
  };
  bFriend.addEventListener("click", () => { mode = "friend"; refresh(); });
  bAdmin.addEventListener("click", () => { mode = "admin"; refresh(); });
  dl.addEventListener("click", () => {
    const big = document.createElement("canvas");
    if (!render(big, 12)) return;
    big.toBlob((blob) => {
      if (!blob) return;
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = mode === "friend" ? "group-dinner-friend-qr.png" : "group-dinner-host-qr.png";
      document.body.append(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    }, "image/png");
  });
  zoom.addEventListener("click", () => {
    const c = dialog.querySelector("canvas");
    if (!render(c, 10)) return;
    dialog.querySelector(".qr-cap").textContent = `${label()} QR Code`;
    dialog.showModal();
  });
  refresh();
  return box;
}

function zoomDialog() {
  const d = el("dialog", "qr-dialog");
  d.setAttribute("aria-label", "放大 QR Code");
  const frame = el("div", "qr-frame");
  frame.append(el("canvas", "qr-canvas big"));
  const close = el("button", "chip", "關閉");
  close.type = "button";
  close.addEventListener("click", () => d.close());
  d.addEventListener("click", (e) => { if (e.target === d) d.close(); });
  d.append(el("p", "qr-cap"), frame, close);
  return d;
}

/**
 * Fills `host` with the share UI. `onEnter` runs when the host confirms they saved the links.
 * `showTestBadge` adds the TEST ROOM pill (a reminder that the room is for testing).
 */
export function renderShare(host, { friendUrl, adminUrl, code, onEnter, showTestBadge = true }) {
  host.textContent = "";
  const wrap = el("div", "share");
  if (showTestBadge) wrap.append(el("span", "test-badge", "TEST ROOM"));
  const live = el("p", "sr-only");
  live.setAttribute("aria-live", "polite");
  const dialog = zoomDialog();
  wrap.append(
    linkCard({ title: "給朋友的連結", url: friendUrl, live }),
    el("p", "note share-pw", "朋友打開連結就直接進房，不必輸入代碼；連結遺失時，朋友也能在首頁只輸入下方房間代碼進入。"),
    linkCard({ title: "房間代碼", url: code, live }),
    linkCard({ title: "你的主辦者連結", warn: "含管理金鑰，請勿外流；遺失無法找回。", url: adminUrl, live }),
    qrPanel({ friendUrl, adminUrl, dialog }),
    live, dialog,
  );
  const go = el("button", "chip enter-btn", "我已存好，進入房間");
  go.type = "button";
  go.addEventListener("click", onEnter);
  wrap.append(go);
  host.append(wrap);
}
