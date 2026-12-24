function votesUI() {
  if (!active) return;
  for (const btn of all("[data-choice]")) press(btn, choice(active) === btn.dataset.choice);
  const labelNow = decisions[choice(active)][0];
  $("wide-result").className = choice(active);
  $("wide-result").innerHTML = glyph(active) + html(labelNow);
  const has = filled(active);
  const note = $("feedback"),
    label = has ? "Edit note" : "Add note";
  note.innerHTML =
    ICON[has ? "MessageSquareText" : "MessageSquarePlus"] +
    `<span class="long">${label}</span><span class="compact">Note</span>`;
  note.classList.toggle("filled", has);
  tip(note, label + " (N)");
  expand(note, noteOpen);
  $("note-label").textContent = "Feedback on " + active;
  $("characters").textContent = entry(active).note.length.toLocaleString() + " / 8,000";
  $("note-info").textContent =
    choice(active) === "open"
      ? "Leave a note with or without a decision."
      : decisions[choice(active)][0] + " · " + active;
}
function setNote(open, focus = true) {
  noteOpen = open;
  show($("note-wrap"), open);
  expand($("feedback"), open);
  if (open) {
    if (isWide()) toggleWide(false);
    if (focus) {
      $("note").focus();
      $("note").setSelectionRange($("note").value.length, $("note").value.length);
    }
  } else {
    if (loaded) void syncWrite();
    if (focus) $("feedback").focus({ preventScroll: true });
  }
}
function vote(value) {
  if (!active || !loaded) return;
  const id = active,
    next = entry(id).choice === value ? "" : value;
  change(id, { choice: next }, true);
  keepActive = !match(current());
  if (next === "revise") setNote(true);
  refreshUI();
  announce(id + " · " + decisions[choice(id)][0]);
  if (prefs.auto && next && next !== "revise" && !noteOpen) {
    move(1);
    toast(decisions[next][0] + " · " + id);
  }
}
function reportObject() {
  const rows = reviewed();
  return {
    version: 1,
    product: "UI review",
    exportedAt: new Date().toISOString(),
    revision: saved.revision,
    entries: Object.fromEntries(rows.map((r) => [r.id, entry(r.id)])),
    changes: rows.map((r) => ({
      id: r.id,
      title: r.title,
      area: topics.get(r.topic),
      priority: r.priority,
      confidence: r.confidence,
      risk: r.risk,
      ...entry(r.id),
    })),
    unreviewed: DATA.rows.filter((r) => choice(r.id) === "open").map((r) => r.id),
  };
}
function download() {
  const a = document.createElement("a");
  const file = URL.createObjectURL(
    new Blob([JSON.stringify(reportObject(), null, 2) + "\n"], { type: "application/json" }),
  );
  a.href = file;
  a.download = "ui-diff-" + new Date().toISOString().slice(0, 10) + ".json";
  (hasDialog() ? $("dialog") : document.body).append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(file), 10000);
}
function reportText() {
  const lines = [
    "UI review",
    "Unmarked changes are undecided. Leave skipped changes out. Ask before publishing.",
  ];
  for (const state of ["take", "skip", "revise", "open"]) {
    const records = reviewed().filter((row) => choice(row.id) === state);
    if (!records.length) continue;
    lines.push("", "## " + (state === "open" ? "Notes without a decision" : decisions[state][0]));
    for (const r of records) {
      const scores = Object.entries(estimates)
        .filter(([key]) => r[key] !== undefined)
        .map(([key, label]) => label + " " + r[key] + "%");
      lines.push(["- " + r.id, r.title, ...scores].join(" · "));
      if (filled(r.id)) lines.push("  " + entry(r.id).note.trim().replaceAll("\n", "\n  "));
    }
  }
  return lines.join("\n");
}
function command(id, title, icon, style = "action") {
  return `<button class="${style}" data-command="${id}">${icon ? ICON[icon] : ""}${html(title)}</button>`;
}
function summary(filter = "") {
  const selected = filter === summaryFilter && dialogKind === "summary" ? "" : filter;
  summaryFilter = selected;
  const count = voted().length,
    rows = reviewed(),
    decided = selected ? DATA.rows.filter((r) => choice(r.id) === selected) : rows;
  const stats = ["take", "skip", "revise", "open"]
    .map(
      (key) =>
        `<button class="${key}" data-summary="${key}" aria-pressed="${key === selected}"><b>${DATA.rows.filter((r) => choice(r.id) === key).length}</b>${decisions[key][0]}</button>`,
    )
    .join("");
  const onlyNotes = rows.length - count;
  const noteText = onlyNotes
    ? " " + onlyNotes + (onlyNotes === 1 ? " row has" : " rows have") + " notes only."
    : "";
  const list = decided
    .map((r) => {
      const id = r.id,
        state = choice(id),
        ex = entry(id);
      return `<button class="linkrow ${state}" data-link="${id}"><span class="state">${glyph(id)}</span>
   <span class="text"><span class="subline"><span class="num">${id}</span>· ${decisions[state][0]}</span>
   <strong>${html(r.title)}</strong>${filled(id) ? `<p>${html(ex.note)}</p>` : ""}</span>${ICON.ChevronRight}</button>`;
    })
    .join("");
  dialog(
    "summary",
    "Decisions",
    `<div class="stats">${stats}</div>
 <p>${count} of ${DATA.rows.length} decisions made.${noteText} Your choices stay local. They don’t change code or merge PRs.</p>
 <div class="subhead"><span>${selected ? decisions[selected][0] : "Decisions and notes"}</span>${selected ? command("all-decisions", "Show all", "", "textlink") : ""}</div>
 <div class="decided">${list || `<p class="notice">${selected ? "No changes in this group yet." : "Choose Take, Skip or Needs work on a change. You can also leave a note and decide later."}</p>`}</div>`,
    command("load", "Import", "Upload", "textlink") +
      command("export", "Download JSON", "Download") +
      command("copy", "Copy for AI", "Copy", "action primary"),
    () => {
      $("dialog-foot").querySelector('[data-command="copy"]').disabled = !rows.length;
    },
  );
}
function storageDialog() {
  if (collisions.length) return resolveChanges();
  const statusText = hosted
    ? "Choices and notes save to decisions.json on this computer."
    : "This offline copy uses browser storage. Download your JSON or copy the decisions to share them with your AI assistant.";
  dialog(
    "storage",
    "Where feedback is saved",
    `<p>${statusText}</p><p>Your feedback stays on this computer.</p>
 ${issue ? `<p class="notice">${html(issue)}</p>` : ""}`,
    (issue ? command("retry-save", "Retry", "RefreshCw") : "") +
      command("load", "Import", "Upload") +
      command("export", "Download JSON", "Download", "action primary"),
  );
}
function loadFile(file) {
  if (!file) return;
  if (file.size > 12 * 1024 * 1024)
    return dialog("notice", "Import failed", "<p>Select a review JSON file under 12 MB.</p>");
  file
    .text()
    .then((text) => {
      const data = validate(JSON.parse(text));
      const update = [],
        replace = [];
      for (const [id, item] of Object.entries(data.entries)) {
        if (equal(entry(id), item)) continue;
        update.push({ id, before: entry(id), after: item });
        if (!equal(entry(id))) replace.push(id);
      }
      const n = update.length;
      dialog(
        "import",
        "Import decisions",
        `<p>${n ? n + (n === 1 ? " change will be updated." : " changes will be updated.") : "There are no new decisions in this file."} Rows absent from this file keep their current feedback.</p>
   ${replace.length ? `<p class="notice">This replaces the current choice and note on ${html(replace.join(", "))}.</p>` : ""}`,
        command("close", "Cancel") +
          (n ? command("apply", "Import " + n, "Upload", "action primary") : ""),
        () => {
          const apply = document.querySelector('[data-command="apply"]');
          if (!apply) return;
          apply.onclick = () => {
            if (update.some((x) => !equal(entry(x.id), x.before))) return loadFile(file);
            for (const x of update) put(entries, x.id, x.after);
            undoStack.push(update);
            changes++;
            scheduleWrite();
            closeDialog();
            $("note").value = entry(active).note;
            drawQueue(active);
            toast("Imported " + n + " changes");
          };
        },
      );
    })
    .catch(() =>
      dialog(
        "notice",
        "Import failed",
        "<p>Choose a JSON file from this review. No decisions have changed.</p>",
      ),
    );
}
function resolveChanges() {
  if (!collisions.length) {
    closeDialog();
    return;
  }
  const { id } = collisions[0];
  const local = entry(id),
    remote = saved.entries[id] || blank;
  const card = (
    name,
    x,
    which,
  ) => `<div class="box"><h4>${name} · ${decisions[x.choice || "open"][0]}</h4>
 <div class="notice">${html(x.note || "No note")}</div>${command("resolve-" + which, "Use " + name.toLowerCase())}</div>`;
  dialog(
    "conflict",
    "Choose which edit to keep",
    `<h3>${id} · ${html(byId.get(id).title)}</h3>${card("This tab", local, "local")}${card("Saved version", remote, "remote")}`,
    command("export", "Download this tab", "Download"),
    () => {
      for (const name of ["local", "remote"])
        document.querySelector('[data-command="resolve-' + name + '"]').onclick = () => {
          if (name === "remote") put(entries, id, remote);
          collisions.shift();
          changes++;
          scheduleWrite();
          $("note").value = entry(active).note;
          refreshUI();
          resolveChanges();
        };
    },
  );
}

function help() {
  const keys = [
    ["Side by side", "1"],
    ["Slider", "2"],
    ["Flip", "3"],
    ["Swap Before and After", "Space"],
    ["Take, skip, or request changes", "T", "S", "R"],
    ["Add or edit a note", "N"],
    ["Previous or next change", "←", "→"],
    ["Search the review", "/"],
    ["Next unreviewed change", "U"],
    ["Zoom in or out", "+", "−"],
    ["Fit width", "W"],
    ["Fit images", "0"],
    ["Full screen", "F"],
    ["Undo decision", navigator.userAgent.includes("Mac") ? "⌘" : "Ctrl", "Z"],
    ["Close a panel", "Esc"],
    ["Show shortcuts", "?"],
  ];
  dialog(
    "help",
    "Keyboard shortcuts",
    `<p>Compare each proposal with its original screenshot. Filter by area, type or decision.</p>
  <p>Choose a decision to save it. Choose it again to clear it. You can add a note at any time. Auto-next moves ahead after Take or Skip.</p>
  <h3>Keyboard shortcuts</h3><ul class="hotkeys">${keys.map(([action, ...buttons]) => `<li>${html(action)}<span>${buttons.map((k) => "<kbd>" + k + "</kbd>").join("")}</span></li>`).join("")}</ul>
  <p>Click an image to zoom. Drag a zoomed image to move both versions. In Slider view, drag the divider or focus it and use the arrow keys.</p>
  <details><summary>Icon licenses</summary>${$("licenses").innerHTML}</details>`,
    command("storage", "Saving feedback", "HardDrive") +
      command("close", "Done", "", "action primary"),
  );
}
function searchFocus() {
  if (isWide()) toggleWide(false);
  drawer(true, false);
  $("search").focus();
  $("search").select();
}
function handleKey(e) {
  const k = e.key.toLowerCase();
  if (e.isComposing || e.defaultPrevented) return;
  if (hasDialog()) return;
  if (document.body.classList.contains("drawer")) {
    if (e.key === "Escape") {
      e.preventDefault();
      drawer(false);
      return;
    }
    if (e.key === "Tab") {
      const list = all("a[href],button:not(:disabled),select,input", $("nav")).filter(
        (n) => n.getClientRects().length,
      );
      if (e.target === list.at(-1) && !e.shiftKey) {
        e.preventDefault();
        list[0].focus();
      } else if (e.target === list[0] && e.shiftKey) {
        e.preventDefault();
        list.at(-1).focus();
      }
    }
    if (!inField(e.target) && e.key !== "/") return;
  }
  if (inField(e.target)) {
    if (e.key === "Escape") {
      if (e.target === $("note")) setNote(false);
      else if (e.target === $("search")) {
        $("search").value = "";
        drawQueue(active);
        $("search").blur();
      }
      e.preventDefault();
    }
    if (e.target === $("note") && (e.metaKey || e.ctrlKey) && e.key === "Enter") {
      e.preventDefault();
      setNote(false);
    }
    if (e.target === $("search") && e.key === "Enter" && active) {
      e.preventDefault();
      navigate(active, { focus: true, preserve: true });
    }
    return;
  }
  if ((e.ctrlKey || e.metaKey) && !e.shiftKey && k === "z") {
    e.preventDefault();
    undo();
    return;
  }
  if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return;
  if (e.key === "Escape") {
    if (isWide()) toggleWide(false);
    else if (noteOpen) setNote(false);
    return;
  }
  if (e.key === "/") {
    e.preventDefault();
    searchFocus();
    return;
  }
  if (e.key === "?") {
    e.preventDefault();
    help();
    return;
  }
  if (!active) return;
  if (k === "u") {
    e.preventDefault();
    if (!e.repeat) nextUnreviewed();
    return;
  }
  const compareButton = e.target.closest(
    "[data-view][aria-pressed=true],[data-side-button][aria-pressed=true]",
  );
  if (e.key === " " && !compareButton && e.target.closest('button,a,input,[role="slider"]')) return;
  const key = { t: "take", s: "skip", r: "revise" }[k];
  if (key) {
    e.preventDefault();
    if (!e.repeat) vote(key);
    return;
  }
  if (k === "n") {
    e.preventDefault();
    setNote(true);
    return;
  }
  if (["arrowleft", "arrowright", "j", "k"].includes(k)) {
    if (e.target.closest('[role="slider"]')) return;
    e.preventDefault();
    move(k === "arrowleft" || k === "k" ? -1 : 1);
    return;
  }
  if (!current()?.pair) return;
  if (/^[123]$/.test(k)) {
    e.preventDefault();
    if (!e.repeat)
      switchView($("views").querySelector('[aria-keyshortcuts="' + k + '"]').dataset.view, true);
    return;
  }
  if (k === "w") {
    e.preventDefault();
    toggleWidth();
    return;
  }
  if (k === "f") {
    e.preventDefault();
    toggleWide();
    return;
  }
  if (k === " ") {
    e.preventDefault();
    if (!e.repeat) flip(1 - side);
    return;
  }
  if (k === "+" || k === "=" || k === "-" || k === "0") {
    e.preventDefault();
    magnify(k === "0" ? 0 : k === "-" ? metric.scale / 1.4 : metric.scale * 1.4);
  }
}
function listeners() {
  for (const type of ["pointerdown", "keydown"]) {
    document.addEventListener(
      type,
      () => {
        $("toast").hidden = true;
      },
      { capture: true },
    );
  }
  $("close-nav").onclick = () => drawer(false);
  $("open-nav").onclick = () => {
    drawer(true, false);
    $("close-nav").focus({ preventScroll: true });
  };
  $("veil").onclick = () => drawer(false);
  $("appearance").onchange = (e) => {
    prefs.theme = e.target.value;
    savePrefs();
    drawTheme();
  };
  $("feedback").onclick = () => setNote(!noteOpen);
  $("done").onclick = () => setNote(false);
  $("undo").onclick = undo;
  for (const control of [$("auto"), $("auto-mini")]) {
    control.checked = !!prefs.auto;
    control.onchange = () => {
      prefs.auto = control.checked;
      $("auto-mini").checked = $("auto").checked = prefs.auto;
      savePrefs();
    };
  }
  $("back").onclick = () => history.back();
  $("note").oninput = () => {
    const was = filled(active);
    change(active, { note: $("note").value }, false, 220);
    keepActive = !match(current());
    votesUI();
    progress();
    if (filled(active) !== was) renderList();
  };
  $("note").onblur = () => syncWrite();
  $("search").oninput = () => drawQueue();
  $("clear").onclick = () => {
    $("search").value = "";
    drawQueue();
    $("search").focus();
  };
  $("filter").onclick = () => {
    const open = $("filters").hidden;
    show($("filters"), open);
    expand($("filter"), open);
  };
  for (const id of ["area", "priority", "status"]) $(id).onchange = () => drawQueue();
  $("reset").onclick = $("show-all").onclick = () => {
    const same = active;
    clearFilters();
    drawQueue(same);
  };
  $("summary").onclick = $("progress").onclick = () => {
    if (drawerSize.matches) drawer(false, false);
    summary();
  };
  $("help").onclick = help;
  $("dismiss").onclick = closeDialog;
  $("dialog").onclose = () => (dialogKind = "");
  $("dialog").onclick = (e) => {
    if (e.target !== $("dialog")) return;
    const rect = e.target.getBoundingClientRect();
    if (
      e.clientX < rect.left ||
      e.clientX > rect.right ||
      e.clientY < rect.top ||
      e.clientY > rect.bottom
    )
      closeDialog();
  };
  $("save").onclick = storageDialog;
  $("identifier").onclick = () => copyText(active, () => toast("Copied " + active));
  $("import").onchange = () => {
    const f = $("import").files[0];
    $("import").value = "";
    loadFile(f);
  };
  document.addEventListener("click", (e) => {
    const btn = e.target.closest("button");
    if (!btn || btn.disabled) return;
    const d = btn.dataset;
    if (d.row) navigate(d.row, { preserve: true, focus: drawerSize.matches });
    if (d.link) visit(d.link);
    if (d.summary) summary(d.summary);
    if (d.go) move(+d.go);
    if (d.choice) vote(d.choice);
    if (d.command) {
      const actions = {
        export: download,
        copy: () => copyText(reportText(), () => flashButton(btn, "Copied")),
        load: () => $("import").click(),
        "retry-save": () => {
          closeDialog();
          void syncRead();
        },
        resolve: resolveChanges,
        storage: storageDialog,
        "all-decisions": () => summary(),
        close: closeDialog,
      };
      actions[d.command]?.();
    }
  });
  document.addEventListener("keydown", handleKey);
  addEventListener("hashchange", restoreRoute);
  addEventListener("popstate", restoreRoute);
  drawerSize.addEventListener("change", screenSize);
  mobile.addEventListener("change", () => displayCanvas(true));
}
async function boot() {
  for (const el of all("[data-icon]")) {
    if (!ICON[el.dataset.icon]) throw Error("Missing icon");
    el.insertAdjacentHTML("afterbegin", ICON[el.dataset.icon]);
  }
  for (const btn of all("button[aria-label]:not([title])"))
    btn.title = btn.getAttribute("aria-label");
  $("shell").inert = true;
  drawTheme();
  screenSize();
  initImages();
  await load();
  $("shell").inert = false;
  initQueue();
  listeners();
}
void boot();
