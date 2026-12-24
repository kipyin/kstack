const $ = (id) => document.getElementById(id),
  all = (query, root = document) => Array.from(root.querySelectorAll(query));
const html = (val) =>
  String(val ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
const byId = new Map(DATA.rows.map((row) => [row.id, row])),
  topics = new Map(DATA.topics.map(([key, name]) => [key, name]));
const decisions = {
  take: ["Take", "Check"],
  skip: ["Skip", "X"],
  revise: ["Needs work", "PenLine"],
  open: ["Unreviewed", "CircleDashed"],
  notes: ["Notes", "MessageSquareText"],
};
const blank = Object.freeze({ choice: "", note: "" }),
  mobile = matchMedia("(max-width:675px)"),
  drawerSize = matchMedia("(max-width:1020px)");
const hosted = location.protocol === "http:" && location.hostname === "127.0.0.1";
const storageKey = "jstack:review:" + DATA.key,
  prefsKey = storageKey + ":prefs";
function localRead(key, defaultValue) {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? defaultValue;
  } catch {
    return defaultValue;
  }
}
function localWrite(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}
let prefs = localRead(prefsKey, {});
if (!prefs || typeof prefs !== "object" || Array.isArray(prefs)) prefs = {};
let entries = {},
  queue = [],
  active = null,
  noteOpen = false,
  loaded = false,
  summaryFilter = "",
  keepActive = false;
let view = "",
  side = 1,
  zoom = 0,
  point = [0.5, 0.5],
  wipe = 50,
  noticeTimer,
  dialogKind = "";
const undoStack = [];
const entry = (id) => entries[id] || blank;
const choice = (id) => entry(id).choice || "open";
const voted = () => DATA.rows.filter((x) => entry(x.id).choice);
const reviewed = () => DATA.rows.filter((x) => entry(x.id).choice || entry(x.id).note);
const filled = (id) => !!entry(id).note.trim();
const glyph = (id) => ICON[decisions[choice(id)][1]];
const current = () => byId.get(active);
const hasDialog = () => $("dialog").open;
const isWide = () => $("main").classList.contains("inspect");
const inField = (el) =>
  !!el.closest("input:not([type=checkbox]),textarea,select,[contenteditable]");
function savePrefs() {
  localWrite(prefsKey, prefs);
}
function announce(s) {
  $("live").textContent = s;
}
function toast(s) {
  clearTimeout(noticeTimer);
  $("toast").textContent = s;
  $("toast").hidden = false;
  noticeTimer = setTimeout(() => ($("toast").hidden = true), 2200);
}
function tip(el, label) {
  el.title = label;
  el.setAttribute("aria-label", label);
}
function show(el, visible) {
  el.hidden = !visible;
}
function press(el, checked) {
  el.setAttribute("aria-pressed", String(!!checked));
}
function expand(el, open) {
  el.setAttribute("aria-expanded", String(!!open));
}
const systemTheme = matchMedia("(prefers-color-scheme: dark)");
function drawTheme() {
  const selection = prefs.theme ?? (prefs.dark == null ? "system" : prefs.dark ? "dark" : "light");
  const control = $("appearance");
  control.value = selection;
  document.documentElement.classList.toggle(
    "dark",
    selection === "system" ? systemTheme.matches : selection === "dark",
  );
  $("theme").innerHTML =
    ICON[selection === "system" ? "MonitorSmartphone" : selection === "dark" ? "Moon" : "Sun"];
  control.title = "Theme · " + control.selectedOptions[0].text;
}
systemTheme.addEventListener("change", drawTheme);
function flashButton(b, label) {
  const old = b.innerHTML;
  b.innerHTML = ICON.Check + html(label);
  setTimeout(() => {
    if (b.isConnected && b.textContent === label) b.innerHTML = old;
  }, 1300);
}
async function copyText(content, success) {
  try {
    await navigator.clipboard.writeText(content);
    success();
    return;
  } catch {}
  const box = document.createElement("textarea");
  box.value = content;
  box.readOnly = true;
  box.className = "sr";
  (hasDialog() ? $("dialog") : document.body).append(box);
  box.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch {}
  box.remove();
  if (ok) success();
  else
    dialog(
      "copy",
      "Copy this text",
      `<textarea readonly aria-label="Review text">${html(content)}</textarea>`,
      "",
      () => document.querySelector("#dialog textarea").select(),
    );
}
function dialog(kind, title, body, foot = "", init = null) {
  dialogKind = kind;
  $("dialog-title").textContent = title;
  $("dialog-content").innerHTML = body;
  $("dialog-foot").innerHTML = foot;
  if (!hasDialog()) $("dialog").showModal();
  $("dialog-title").focus({ preventScroll: true });
  $("dialog-content").scrollTop = 0;
  init?.();
}
function closeDialog() {
  if (hasDialog()) $("dialog").close();
  dialogKind = "";
}
function revealRow() {
  const el = $("queue").querySelector("[aria-current=true]");
  if (!el || !el.getClientRects().length) return;
  const port = $("queue"),
    r = el.getBoundingClientRect(),
    box = port.getBoundingClientRect();
  if (r.top >= box.top + 40 && r.bottom <= box.bottom - 8) return;
  let first = el;
  while (
    first.previousElementSibling?.matches("[data-row]") &&
    r.bottom - first.previousElementSibling.getBoundingClientRect().top < box.height * 0.6
  ) {
    first = first.previousElementSibling;
  }
  let heading = first.previousElementSibling;
  while (heading && heading.tagName !== "H3") heading = heading.previousElementSibling;
  const inset = heading?.offsetHeight || 0;
  port.scrollTop += first.getBoundingClientRect().top - box.top - inset;
}
function drawer(open, focus = true) {
  const small = drawerSize.matches;
  if (open) requestAnimationFrame(revealRow);
  if (small) {
    document.body.classList.toggle("drawer", open);
    $("main").inert = open;
    if (open && focus) $("search").focus();
    if (!open && focus) $("open-nav").focus({ preventScroll: true });
  } else {
    document.body.classList.toggle("folded", !open);
    prefs.folded = !open;
    savePrefs();
    if (focus) $(open ? "close-nav" : "open-nav").focus({ preventScroll: true });
  }
}
function screenSize() {
  document.body.classList.remove("drawer");
  $("main").inert = false;
  document.body.classList.toggle("folded", !drawerSize.matches && !!prefs.folded);
  $("close-nav").innerHTML = drawerSize.matches ? ICON.X : ICON.PanelLeftClose;
  requestAnimationFrame(revealRow);
}
