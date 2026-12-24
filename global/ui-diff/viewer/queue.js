const normalize = (text) =>
  text
    .toLocaleLowerCase()
    .replace(/[#‘’“”"\u0060]/g, "")
    .replace(/[‐‑‒–—]/g, "-")
    .replace(/\s+/g, " ")
    .trim();
const indexed = new Map(
  DATA.rows.map((r) => [
    r.id,
    normalize([r.id, r.title, r.caption, topics.get(r.topic), r.priority].join(" ")),
  ]),
);
const query = () => normalize($("search").value);
const grouped = () => !!$("area").value;
const sourceRows = () => DATA.rows;
function match(row) {
  if (!row) return false;
  const key = row.id,
    p = $("priority").value,
    t = $("area").value,
    f = $("status").value,
    q = query();
  if (q && byId.has(q.toUpperCase())) return key === q.toUpperCase();
  if ((p && p !== row.priority) || (t && t !== row.topic)) return false;
  if (f && (f === "notes" ? !filled(key) : choice(key) !== f)) return false;
  if (!q) return true;
  const hay = indexed.get(key) + " " + normalize(entry(key).note);
  return q.split(/\s+/).every((s) => hay.includes(s));
}
let shownQueue;
const rowState = new Map();
function renderList(scroll = false) {
  const focusID = document.activeElement?.dataset?.row;
  const searched = query(),
    filtered = $("priority").value || $("status").value || $("area").value;
  show($("clear"), !!$("search").value);
  show($("match"), !!(searched || filtered));
  const ids = queue.map((r) => r.id);
  $("matches").textContent = ids.length + (ids.length === 1 ? " result" : " results");
  $("filter").classList.toggle("active", !!filtered);
  const rebuild = shownQueue !== queue;
  if (rebuild) rowState.clear();
  let htmlOut = "",
    prev;
  for (const r of queue) {
    const id = r.id,
      selected = id === active,
      tag = choice(id);
    const state = tag + "-" + selected + "-" + filled(id);
    if (rowState.get(id) === state) continue;
    rowState.set(id, state);
    const key = r.topic + ":" + r.priority;
    if (prev !== key)
      htmlOut += `<h3><span>${html(topics.get(r.topic))}</span><span>${r.priority === "p0" ? "Fixes" : "Polish"}</span></h3>`;
    prev = key;
    const row = `<button class="entry ${tag}" data-row="${id}" aria-current="${selected}" aria-label="${html(id + " " + r.title + ", " + decisions[tag][0] + (filled(id) ? ", with note" : ""))}" title="${html(r.title)}">
    <span class="state">${tag === "open" && selected ? ICON.CircleDot : glyph(id)}</span>
    <span class="text"><span class="subline"><span class="num">${id}</span>${tag !== "open" ? " · " + decisions[tag][0] : ""}${filled(id) ? ICON.MessageSquareText : ""}</span>
    <span class="short">${html(r.title)}</span></span>
  </button>`;
    if (rebuild) htmlOut += row;
    else $("queue").querySelector('[data-row="' + id + '"]').outerHTML = row;
  }
  if (rebuild) {
    $("queue").innerHTML =
      htmlOut || '<p class="detail" style="padding:20px 10px">No matching changes</p>';
    shownQueue = queue;
  }
  if (focusID)
    $("queue")
      .querySelector('[data-row="' + focusID + '"]')
      ?.focus({ preventScroll: true });
  if (scroll) revealRow();
}
function progress() {
  const count = voted().length,
    notes = reviewed().length;
  const n = DATA.rows,
    done = n.filter((x) => choice(x.id) !== "open").length;
  $("total").textContent = done + " of " + n.length + " reviewed";
  $("percent").textContent =
    (done === n.length ? 100 : Math.min(99, Math.round((done * 100) / n.length))) + "%";
  $("fill").style.width = (100 * done) / n.length + "%";
  $("summary-count").textContent = notes;
  show($("summary-count"), notes > 0);
  tip(
    $("progress"),
    done + " of " + n.length + " reviewed here. " + count + " decisions in all queues.",
  );
  tip($("summary"), "Review decisions and export feedback" + (notes ? " (" + notes + ")" : ""));
  $("undo").disabled = !undoStack.length;
}
function clearFilters() {
  $("search").value = "";
  $("priority").value = "";
  $("area").value = "";
  $("status").value = "";
  keepActive = false;
}
function setIndex() {
  const i = queue.findIndex((r) => r.id === active),
    where = i + 1 + " / " + queue.length;
  $("indicator").textContent = where;
  $("wide-index").textContent = where;
  for (const btn of all('[data-go="-1"]')) btn.disabled = i < 1;
  const last = i === queue.length - 1;
  $("next").innerHTML = last
    ? " <span>Finish</span><span>" + ICON.ListChecks + "</span>"
    : "<span>Next</span><span>" + ICON.ChevronRight + "</span>";
  tip($("next"), last ? "Review decisions" : "Next change (Right)");
  for (const b of all('#wide-foot [data-go="1"]')) b.disabled = last;
}
function drawQueue(preferred = null, focus = false) {
  queue = sourceRows().filter(match);
  if (query()) {
    const found = queue.find((r) => r.id.toLowerCase() === query());
    if (found && !preferred) preferred = found.id;
  }
  const id = queue.some((row) => row.id === preferred) ? preferred : queue[0]?.id;
  $("empty-title").textContent = "No matching changes";
  $("empty-info").textContent = "Try a different search term or clear the filters.";
  if (id) selectRow(id, focus);
  else {
    if (isWide()) toggleWide(false);
    active = null;
    setNote(false, false);
    show($("reader"), false);
    show($("blank"), true);
    $("topic").textContent = "UI review";
    renderList();
    progress();
    $("queue").scrollTop = 0;
  }
}
function refreshUI() {
  progress();
  if (!active) return;
  renderList();
  votesUI();
}
function updateBack() {
  const id = history.state?.from;
  const visible = byId.has(id);
  show($("back"), visible);
  if (visible) {
    $("back").innerHTML = ICON.ArrowLeft + id;
    tip($("back"), "Return to " + id);
  }
}
function visit(id) {
  if (active && active !== id && byId.has(id)) {
    const snapshot = {
      id: active,
      view,
      side,
      zoom,
      fitWidth,
      point,
      wipe,
      values: ["area", "priority", "status", "search"].map((k) => $(k).value),
      filters: !$("filters").hidden,
      scroll: $("queue").scrollTop,
      position: $("content").scrollTop,
    };
    try {
      history.replaceState({ ...history.state, snapshot }, "");
      history.pushState({ from: active }, "", "#" + id);
    } catch {}
  }
  navigate(id, { focus: true });
}
function restoreRoute() {
  if (!loaded) return;
  const target = location.hash.slice(1).toUpperCase();
  const state = history.state?.snapshot;
  updateBack();
  if (target === active) return;
  if (!state || state.id !== target || !byId.has(target)) {
    navigate(target, { focus: true });
    return;
  }
  closeDialog();
  clearFilters();
  ["area", "priority", "status", "search"].forEach((k, i) => ($(k).value = state.values[i]));
  show($("filters"), state.filters);
  expand($("filter"), state.filters);
  queue = sourceRows().filter(match);
  if (!queue.includes(byId.get(target)))
    queue = sourceRows().filter((r) => r.id === target || match(r));
  selectRow(target, true);
  keepActive = !match(current());
  if (current().pair) {
    view = state.view;
    side = state.side;
    zoom = state.zoom;
    fitWidth = state.fitWidth;
    point = state.point;
    wipe = state.wipe;
    displayCanvas();
  }
  $("queue").scrollTop = state.scroll;
  $("content").scrollTop = state.position;
}
function navigate(id, { focus = false, preserve = false } = {}) {
  if (!byId.has(id)) return;
  closeDialog();
  if (drawerSize.matches && document.body.classList.contains("drawer")) drawer(false, false);
  if (preserve && keepActive && id !== active) {
    queue = sourceRows().filter(match);
    if (!queue.some((r) => r.id === id)) return drawQueue(null, focus);
  }
  if (!preserve && !queue.some((r) => r.id === id)) {
    clearFilters();
    queue = sourceRows().filter(match);
  }
  selectRow(id, focus);
}
const estimates = { confidence: "AI confidence", risk: "Regression risk" };

function showEstimates(row) {
  const container = $("estimates");
  container.replaceChildren();
  for (const [key, label] of Object.entries(estimates)) {
    const value = row[key];
    if (value === undefined) continue;
    const group = document.createElement("span");
    const meter = document.createElement("span");
    group.className = "estimate";
    group.title = key === "confidence"
      ? "AI confidence that the new design improves this flow"
      : "AI estimate of the risk of breaking other flows";
    meter.className = "meter " + key;
    meter.setAttribute("role", "meter");
    meter.setAttribute("aria-label", label);
    meter.setAttribute("aria-valuenow", value);
    meter.setAttribute("aria-valuemin", 0);
    meter.setAttribute("aria-valuemax", 100);
    const fill = document.createElement("span");
    fill.style.width = value + "%";
    meter.append(fill);
    group.append(label, meter, value + "%");
    container.append(group);
  }
  show(container, container.childElementCount > 0);
}

function selectRow(id, focus = false) {
  const r = byId.get(id),
    changed = id !== active;
  if (!r) return;
  updateBack();
  if (changed) {
    if (loaded) void syncWrite();
    setNote(false, false);
    keepActive = false;
    active = id;
  }
  show($("blank"), false);
  show($("reader"), true);
  $("topic").textContent = topics.get(r.topic);
  $("identifier").innerHTML = id + ICON.Copy;
  tip($("identifier"), "Copy ID " + id);
  $("kind").textContent = r.priority === "p1" ? "P1 · Polish" : "P0 · Layout & UX";
  $("title").textContent = r.title;
  $("wide-title").textContent = r.title;
  $("wide-id").textContent = id;
  $("caption").textContent = r.caption;
  showEstimates(r);
  if (changed || !view) {
    fitWidth = false;
    zoom = 0;
    point = [0.5, 0.5];
    side = 1;
    wipe = 50;
    displayCanvas(true);
  }
  $("note").value = entry(id).note;
  if (changed && filled(id) && !isWide() && innerHeight >= 790 && !mobile.matches)
    setNote(true, false);
  setIndex();
  progress();
  renderList(true);
  votesUI();
  if (changed) {
    $("content").scrollTop = 0;
    $("reader").scrollTop = 0;
  }
  if (focus && !isWide()) $("title").focus({ preventScroll: true });
  if (location.hash !== "#" + id) {
    try {
      history.replaceState({ ...history.state, snapshot: null }, "", "#" + id);
    } catch {}
  }
  prefs.active = id;
  savePrefs();
  document.title = id + " · " + r.title + " · UI review";
  announce(id + " " + r.title);
}
function move(dir) {
  if (!active) return;
  const i = queue.findIndex((r) => r.id === active);
  const found = queue[i + dir];
  if (keepActive) {
    const next = queue.slice(i + 1).find(match),
      prior = queue.slice(0, i).reverse().find(match);
    drawQueue((dir > 0 ? next || prior : prior || next)?.id, true);
  } else if (found) selectRow(found.id, true);
  else if (dir === 1 && !isWide()) summary();
}
function nextUnreviewed() {
  const index = queue.indexOf(current());
  const next = queue
    .slice(index + 1)
    .concat(queue.slice(0, index))
    .find((row) => choice(row.id) === "open");
  if (!next) {
    toast("No other unreviewed changes here");
    return;
  }
  navigate(next.id, { preserve: true, focus: true });
}
function initQueue() {
  for (const [key, title] of topics) $("area").add(new Option(title, key));
  const chosen = [location.hash.slice(1).toUpperCase(), prefs.active, DATA.rows[0].id].find((k) =>
    byId.has(k),
  );
  drawQueue(chosen);
}
