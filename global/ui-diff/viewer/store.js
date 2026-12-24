const memoryKey = storageKey + (hosted ? ":cache" : ":offline");
const catalogHeader = { "X-Review-Catalog": DATA.key };
const draftKey = storageKey + (hosted ? ":draft" : ":offline-draft");
const initial = () => ({ revision: 0, entries: {} });
let saved = initial(),
  changes = 0,
  sending = false,
  delayed,
  issue = "",
  collisions = [],
  refreshing = false,
  refreshAgain = false;
// A pending POST can still commit after the reviewer changes a row back to its saved value.
let submitted = {};
const equal = (a = blank, b = blank) => a.choice === b.choice && a.note === b.note;
function sameEntries(a, b) {
  return (
    Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every((k) => equal(a[k], b[k]))
  );
}
const needsSave = () => Object.keys(submitted).length > 0 || !sameEntries(entries, saved.entries);
function validate(data) {
  if (
    !data ||
    !Number.isSafeInteger(data.revision) ||
    data.revision < 0 ||
    !data.entries ||
    typeof data.entries !== "object" ||
    Array.isArray(data.entries)
  )
    throw Error("Unexpected review format.");
  const clean = {};
  for (const [key, x] of Object.entries(data.entries)) {
    if (
      !byId.has(key) ||
      !x ||
      !["take", "skip", "revise", ""].includes(x.choice) ||
      typeof x.note !== "string" ||
      x.note.length > 8000
    )
      throw Error("Unknown change or invalid decision.");
    if (x.choice || x.note) clean[key] = { choice: x.choice, note: x.note };
  }
  return { revision: data.revision, entries: clean };
}
function status() {
  const dirty = needsSave();
  const error = issue || collisions.length;
  const name = collisions.length
    ? "Resolve edits"
    : issue
      ? "Save issue"
      : !loaded
        ? "Loading"
        : dirty || sending
          ? "Saving…"
          : hosted
            ? "Saved locally"
            : "This browser";
  const button = $("save");
  button.innerHTML =
    ICON[
      error
        ? "TriangleAlert"
        : dirty || sending || !loaded
          ? "Clock4"
          : hosted
            ? "Check"
            : "HardDrive"
    ] +
    "<span>" +
    name +
    "</span>";
  button.classList.toggle("problem", !!error);
  tip(
    button,
    error
      ? issue || "Review conflicting edits"
      : hosted
        ? "Your review is saved on this computer. View storage details."
        : "Stored in this browser. Export your review to share it.",
  );
  const warning = $("alert");
  show(warning, error);
  if (error)
    warning.innerHTML = collisions.length
      ? `Another tab changed ${collisions.length === 1 ? collisions[0].id : collisions.length + " rows"}. Both versions are available.<button data-command="resolve">Compare edits</button>`
      : `${html(issue)} <button data-command="retry-save">Retry</button><button data-command="export">Download</button>`;
}
function remember() {
  try {
    if (!collisions.length && !needsSave()) sessionStorage.removeItem(draftKey);
    else {
      // A null marker reuses the current edit instead of duplicating potentially long notes.
      const pending = Object.fromEntries(
        Object.entries(submitted).map(([id, x]) => [id, equal(x, entries[id]) ? null : x]),
      );
      sessionStorage.setItem(
        draftKey,
        JSON.stringify({ base: saved, entries, collisions, pending }),
      );
    }
  } catch {}
}
function retrieveDraft() {
  try {
    const cache = JSON.parse(sessionStorage.getItem(draftKey));
    if (!cache) return;
    const base = validate(cache.base),
      local = validate({ revision: base.revision, entries: cache.entries }).entries;
    const pending = {};
    for (const [id, x] of Object.entries(cache.pending || {})) {
      if (byId.has(id))
        pending[id] =
          x === null
            ? local[id] || blank
            : validate({ revision: 0, entries: { [id]: x } }).entries[id] || blank;
    }
    saved = base;
    entries = local;
    submitted = pending;
    if (Array.isArray(cache.collisions))
      collisions = cache.collisions.filter((c) => byId.has(c.id)).map((c) => ({ id: c.id }));
  } catch {}
}
function put(target, id, x) {
  if (!x || (!x.choice && !x.note)) delete target[id];
  else target[id] = { choice: x.choice, note: x.note };
}
function refreshEdits() {
  if (active && $("note").value !== entry(active).note) $("note").value = entry(active).note;
  refreshUI();
}
function reconcile(remote) {
  const merged = { ...remote.entries };
  const problems = new Set(collisions.map((c) => c.id));
  const advanced = remote.revision > saved.revision;
  const acknowledged =
    remote.revision === saved.revision + 1 &&
    Object.keys(submitted).length > 0 &&
    DATA.rows.every(({ id }) => equal(remote.entries[id], submitted[id] || saved.entries[id]));
  for (const row of DATA.rows) {
    const id = row.id,
      local = entries[id],
      other = remote.entries[id],
      prior = acknowledged ? other : saved.entries[id];
    if (equal(local, other)) {
      problems.delete(id);
      continue;
    }
    if (equal(prior, local) && !submitted[id] && !problems.has(id)) continue;
    if (!equal(other, prior)) problems.add(id);
    put(merged, id, local);
  }
  // If GET raced the old POST, resubmit even a reverted choice to reserve the next revision.
  if (advanced) submitted = {};
  saved = remote;
  entries = merged;
  collisions = [...problems].map((id) => ({ id }));
  issue = "";
  remember();
  status();
  if (loaded) refreshEdits();
}
async function receipt(r) {
  if (r.status !== 409 && !r.ok) throw Error("Could not save.");
  return validate(await r.json());
}
function browserReview() {
  const raw = localStorage.getItem(memoryKey);
  const latest = raw ? validate(JSON.parse(raw)) : initial();
  if (latest.revision < saved.revision) throw Error("Missing or older review");
  return latest;
}
function saveInBrowser() {
  const latest = browserReview();
  if (latest.revision !== saved.revision || !sameEntries(latest.entries, saved.entries))
    reconcile(latest);
  if (collisions.length || sameEntries(entries, saved.entries)) return;
  const next = { revision: saved.revision + 1, entries: { ...entries } };
  if (!localWrite(memoryKey, next)) throw Error("Storage unavailable");
  saved = next;
}
async function syncRead() {
  if (sending || refreshing) {
    refreshAgain = true;
    return;
  }
  refreshing = true;
  refreshAgain = false;
  try {
    if (hosted) {
      const reply = await fetch("decisions", {
        cache: "no-store",
        headers: catalogHeader,
        signal: AbortSignal.timeout(4600),
      });
      const remote = await receipt(reply);
      if (remote.revision >= saved.revision) {
        reconcile(remote);
        localWrite(memoryKey, remote);
      } else issue = "The saved review is older than this copy. Download your changes first.";
    } else reconcile(browserReview());
  } catch {
    issue = hosted
      ? "The local review file is unavailable. Download a copy to keep your edits."
      : "Browser storage is unavailable. Download a copy to keep your edits.";
  } finally {
    refreshing = false;
    status();
    if (refreshAgain && !issue && !collisions.length) void syncRead();
    else if (loaded && !issue && !collisions.length && needsSave()) scheduleWrite();
  }
}
async function syncWrite() {
  clearTimeout(delayed);
  if (!loaded || sending || refreshing || collisions.length || !needsSave() || issue) return;
  sending = true;
  const start = changes;
  try {
    if (hosted) {
      const next = { revision: saved.revision, entries: { ...entries } };
      for (const { id } of DATA.rows) {
        if (submitted[id] || !equal(next.entries[id], saved.entries[id]))
          submitted[id] = next.entries[id] || blank;
      }
      remember();
      const body = JSON.stringify(next);
      const response = await fetch("decisions", {
        method: "POST",
        headers: { ...catalogHeader, "Content-Type": "application/json" },
        body,
        keepalive: new Blob([body]).size < 60000,
        signal: AbortSignal.timeout(7000),
      });
      const result = await receipt(response);
      if (response.status === 409) {
        if (result.revision <= saved.revision) throw Error("Unexpected save revision");
        reconcile(result);
      } else {
        if (result.revision !== saved.revision + 1 || !sameEntries(result.entries, next.entries))
          throw Error("Invalid save response");
        saved = result;
        submitted = {};
      }
      localWrite(memoryKey, saved);
    } else if (navigator.locks) {
      // Reading a revision and replacing it must be one operation across offline tabs.
      await navigator.locks.request(memoryKey, saveInBrowser);
    } else saveInBrowser();
  } catch {
    issue = hosted
      ? "Couldn’t save to this computer. Your edits are still here."
      : "Couldn’t save in this browser. Download to keep your edits.";
  } finally {
    sending = false;
    remember();
    status();
    if (refreshAgain && !issue && !collisions.length) void syncRead();
    else if (!issue && !collisions.length && (changes !== start || needsSave())) scheduleWrite();
  }
}
function scheduleWrite(wait = 0) {
  clearTimeout(delayed);
  remember();
  status();
  if (!issue && !collisions.length) {
    if (wait && hosted) delayed = setTimeout(syncWrite, wait);
    else void syncWrite();
  }
}
function change(id, data, undo = false, delay = 0) {
  const prev = entry(id),
    next = { ...prev, ...data };
  if (equal(prev, next)) return;
  if (undo) {
    undoStack.push([{ id, before: prev, after: next }]);
    if (undoStack.length > 200) undoStack.shift();
  }
  put(entries, id, next);
  changes++;
  collisions = collisions.filter((c) => !equal(entries[c.id], saved.entries[c.id]));
  scheduleWrite(delay);
}
async function load() {
  try {
    const cache = localRead(memoryKey, null);
    if (cache) {
      saved = validate(cache);
      entries = { ...saved.entries };
    }
  } catch {}
  retrieveDraft();
  await syncRead();
  loaded = true;
  status();
  if (!issue && !collisions.length && needsSave()) scheduleWrite();
}
function undo() {
  const batch = undoStack.at(-1);
  if (!batch) return;
  if (
    batch.some(
      (x) =>
        entry(x.id).choice !== x.after.choice ||
        (x.before.note !== x.after.note && entry(x.id).note !== x.after.note),
    )
  ) {
    toast("A newer edit is already saved for this change.");
    undoStack.pop();
    refreshUI();
    return;
  }
  undoStack.pop();
  for (const item of batch) {
    const updated =
      item.before.note === item.after.note ? { choice: item.before.choice } : item.before;
    put(entries, item.id, { ...entry(item.id), ...updated });
  }
  changes++;
  scheduleWrite();
  if (batch.length === 1) {
    const row = byId.get(batch[0].id);
    if (grouped() && match(row)) drawQueue(row.id);
    else navigate(row.id);
  } else refreshEdits();
  toast("Undid " + (batch.length === 1 ? batch[0].id : batch.length + " changes"));
}
window.addEventListener("pagehide", () => {
  remember();
  void syncWrite();
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) {
    remember();
    void syncWrite();
  } else if (loaded && !collisions.length) void syncRead();
});
window.addEventListener("storage", (e) => {
  if (e.key === memoryKey && loaded && !collisions.length) void syncRead();
});
