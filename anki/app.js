(() => {
  const STORAGE_KEY = "anki-batch-builder-v1";
  const $ = (id) => document.getElementById(id);
  const state = { rows: [], selectedTag: null, editingId: null, clozeCounter: 1, clozeOpen: null, dirty: false };
  let saveTimer, toastTimer;
  let activeEditor = null;
  let lastAutoAddAt = 0;

  const SLASH_MAP = {
    "/b": { cmd: "bold", tag: "strong", label: "Bold" },
    "/i": { cmd: "italic", tag: "em", label: "Italic" },
    "/u": { cmd: "underline", tag: "u", label: "Underline" },
  };

  const escapeHtml = (s) =>
    String(s ?? "").replace(/[&<>"']/g, (c) => ({
      "&": "&", "<": "<", ">": ">", '"': """, "'": "'",
    }[c]));
  const cleanText = (s) => String(s ?? "").trim();

  function notify(message) {
    const el = $("toast");
    if (!el) return;
    el.textContent = message;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 2200);
  }

  function setStatus(message, saved = false) {
    const el = $("saveStatus");
    if (!el) return;
    el.textContent = message;
    el.style.color = saved ? "#39856a" : "#a07835";
  }

  function getNames() {
    return [0, 1, 2].map((i) => cleanText($("name" + i)?.value));
  }

  function newRow(fields = ["", "", ""]) {
    return {
      id: typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random()),
      fields: [fields[0] ?? "", fields[1] ?? "", fields[2] ?? ""],
    };
  }

  function makeEditor(value = "", placeholder = "Type, paste, or drop content…") {
    const el = document.createElement("div");
    el.className = "editable";
    el.contentEditable = "true";
    el.spellcheck = true;
    el.dataset.placeholder = placeholder;
    el.setAttribute("role", "textbox");
    el.setAttribute("aria-multiline", "true");
    el.innerHTML = value || "";
    return el;
  }

  function syncRowField(editor) {
    const row = state.rows.find((r) => r.id === editor.dataset.row);
    if (row) row.fields[Number(editor.dataset.field)] = editor.innerHTML;
    scheduleSave();
  }

  function toggleFormatAtCaret(editor, spec) {
    const before = editor.innerHTML;
    let ok = false;
    try { ok = document.execCommand(spec.cmd, false, null); } catch (_) { ok = false; }
    if (!ok || editor.innerHTML === before) {
      const sel = window.getSelection();
      if (sel && sel.rangeCount) {
        const range = sel.getRangeAt(0);
        const el = document.createElement(spec.tag);
        const zwsp = document.createTextNode("\u200b");
        el.appendChild(zwsp);
        range.deleteContents();
        range.insertNode(el);
        const next = document.createRange();
        next.setStart(zwsp, 1);
        next.collapse(true);
        sel.removeAllRanges();
        sel.addRange(next);
      }
    }
  }

  function trySlashCommand(editor, addSpaceAfter = false) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return false;
    const range = sel.getRangeAt(0);
    const node = range.startContainer;
    if (!node || node.nodeType !== Node.TEXT_NODE || !editor.contains(node)) return false;

    const beforeCaret = node.textContent.slice(0, range.startOffset);
    const match = beforeCaret.match(/(?:^|[\s\u00a0])(\/[biu])$/i);
    if (!match) return false;

    const spec = SLASH_MAP[match[1].toLowerCase()];
    if (!spec) return false;

    const start = beforeCaret.length - match[1].length;
    const delRange = document.createRange();
    delRange.setStart(node, start);
    delRange.setEnd(node, range.startOffset);
    delRange.deleteContents();

    const caret = document.createRange();
    caret.setStart(node, start);
    caret.collapse(true);
    sel.removeAllRanges();
    sel.addRange(caret);

    toggleFormatAtCaret(editor, spec);

    if (addSpaceAfter) {
      try { document.execCommand("insertText", false, " "); }
      catch (_) {
        const s = window.getSelection();
        if (s && s.rangeCount) {
          const r = s.getRangeAt(0);
          const sp = document.createTextNode(" ");
          r.insertNode(sp);
          r.setStartAfter(sp);
          r.collapse(true);
        }
      }
    }

    syncRowField(editor);
    notify(`${spec.label} toggled`);
    return true;
  }

  function getSelectedRangeInEditor(editor) {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
    const range = sel.getRangeAt(0);
    if (!editor.contains(range.commonAncestorContainer)) return null;
    if (!sel.toString().length) return null;
    return { sel, range };
  }

  function insertPlainAtCaret(editor, text) {
    editor.focus();
    const sel = window.getSelection();
    const node = document.createTextNode(text);
    if (sel && sel.rangeCount && editor.contains(sel.getRangeAt(0).commonAncestorContainer)) {
      const range = sel.getRangeAt(0);
      range.deleteContents();
      range.insertNode(node);
      const after = document.createRange();
      after.setStartAfter(node);
      after.collapse(true);
      sel.removeAllRanges();
      sel.addRange(after);
    } else {
      editor.appendChild(node);
    }
    syncRowField(editor);
  }

  function handleEditorKeys(e) {
    const editor = e.currentTarget;
    activeEditor = editor;

    // Slash command triggers on Space or Enter (without modifier keys)
    if (!e.ctrlKey && !e.metaKey && !e.altKey && (e.key === " " || e.key === "Enter")) {
      if (trySlashCommand(editor, e.key === " ")) {
        e.preventDefault();
        return;
      }
    }

    // Native-style Anki cloze: Ctrl+Shift+C (or Ctrl+Alt+Shift+C to reuse counter)
    const isCloze =
      e.ctrlKey && !e.metaKey && e.shiftKey &&
      (e.key?.toLowerCase() === "c" || e.code === "KeyC");
    if (!isCloze) return;

    e.preventDefault();
    const selection = getSelectedRangeInEditor(editor);

    if (selection) {
      // Words are selected: enclose the full selection without erasing it
      const number = e.altKey ? Math.max(1, state.clozeCounter - 1) : state.clozeCounter++;
      const { sel, range } = selection;
      const fragment = range.extractContents();
      const open = document.createTextNode(`{{c${number}::`);
      const close = document.createTextNode("}}");
      range.insertNode(close);
      range.insertNode(fragment);
      range.insertNode(open);

      const after = document.createRange();
      after.setStartAfter(close);
      after.collapse(true);
      sel.removeAllRanges();
      sel.addRange(after);

      state.clozeOpen = null;
      syncRowField(editor);
      return;
    }

    // No words selected: close if open, otherwise open a new cloze
    if (state.clozeOpen !== null) {
      insertPlainAtCaret(editor, "}}");
      state.clozeOpen = null;
    } else {
      const number = e.altKey ? Math.max(1, state.clozeCounter - 1) : state.clozeCounter++;
      insertPlainAtCaret(editor, `{{c${number}::`);
      state.clozeOpen = number;
    }
  }

  function renderRows() {
    const host = $("rows");
    if (!host) return;
    host.innerHTML = "";

    if (!state.rows.length) {
      host.innerHTML = '<div class="empty-state">No cards in this batch. Add a row to begin.</div>';
    }

    const names = getNames();
    state.rows.forEach((row, index) => {
      const line = document.createElement("div");
      line.className = "card-row";
      line.dataset.id = row.id;

      row.fields.forEach((html, fieldIndex) => {
        const wrap = document.createElement("div");
        wrap.className = "field-wrap";
        const editor = makeEditor(html, `Card ${index + 1} · ${names[fieldIndex] || "Unnamed field"}`);
        editor.dataset.row = row.id;
        editor.dataset.field = String(fieldIndex);
        editor.addEventListener("focus", () => { activeEditor = editor; });
        editor.addEventListener("input", () => syncRowField(editor));
        editor.addEventListener("paste", handlePaste);
        editor.addEventListener("keydown", handleEditorKeys);
        wrap.appendChild(editor);
        line.appendChild(wrap);
      });

      const del = document.createElement("button");
      del.className = "row-delete";
      del.type = "button";
      del.title = "Delete card";
      del.setAttribute("aria-label", "Delete card");
      del.textContent = "×";
      del.addEventListener("click", () => {
        state.rows = state.rows.filter((r) => r.id !== row.id);
        renderRows();
        scheduleSave();
      });
      line.appendChild(del);
      host.appendChild(line);
    });

    if ($("rowCount")) {
      $("rowCount").textContent = `${state.rows.length} card${state.rows.length === 1 ? "" : "s"} in batch`;
    }
    if ($("columnHeadings")) {
      $("columnHeadings").innerHTML =
        names.map((n) => `<div>${escapeHtml(n || "Unnamed field")}</div>`).join("") + "<div></div>";
    }
  }

  function addRow(focus = true) {
    state.rows.push(newRow());
    renderRows();
    scheduleSave();
    if (focus) {
      const editors = $("rows")?.querySelectorAll(".editable");
      editors?.[editors.length - 3]?.focus();
    }
  }

  function maybeAppendRowOnScroll() {
    const distance = document.documentElement.scrollHeight - (window.scrollY + window.innerHeight);
    if (distance > 72 || state.rows.length === 0) return;
    const now = Date.now();
    if (now - lastAutoAddAt < 250) return;
    lastAutoAddAt = now;
    addRow(false);
  }
  window.addEventListener("scroll", maybeAppendRowOnScroll, { passive: true });

  function handlePaste(e) {
    const items = [...(e.clipboardData?.items || [])];
    const hasImage = items.some((item) => item.type.startsWith("image/"));
    if (!hasImage) return;
    e.preventDefault();
    for (const item of items) {
      if (item.type.startsWith("image/")) {
        const file = item.getAsFile();
        if (!file) continue;
        const reader = new FileReader();
        reader.onload = () => {
          const img = document.createElement("img");
          img.src = reader.result;
          img.alt = file.name || "Pasted image";
          insertNodeAtCursor(img);
          if (activeEditor) syncRowField(activeEditor);
        };
        reader.readAsDataURL(file);
      }
    }
  }

  document.addEventListener("focusin", (e) => {
    if (e.target.classList?.contains("editable")) activeEditor = e.target;
  });

  function insertNodeAtCursor(node) {
    const sel = window.getSelection();
    if (sel && sel.rangeCount) {
      const range = sel.getRangeAt(0);
      range.deleteContents();
      range.insertNode(node);
      range.setStartAfter(node);
      range.collapse(true);
      sel.removeAllRanges();
      sel.addRange(range);
    } else {
      activeEditor?.appendChild(node);
    }
  }

  function scheduleSave() {
    state.dirty = true;
    setStatus("Unsaved changes");
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveAll, 700);
  }

  function snapshot() {
    return {
      version: 1,
      fields: getNames(),
      tags: $("tagInput")?.value || "",
      rows: state.rows,
      savedAt: new Date().toISOString(),
    };
  }

  function loadLibrary() {
    try {
      const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{"cards":[]}');
      return { cards: Array.isArray(parsed.cards) ? parsed.cards : [] };
    } catch {
      return { cards: [] };
    }
  }

  function saveAll() {
    try {
      const data = loadLibrary();
      const current = snapshot();
      if (state.editingId) {
        const i = data.cards.findIndex((c) => c.id === state.editingId);
        if (i >= 0) data.cards[i] = { ...data.cards[i], ...current, id: state.editingId };
        else data.cards.push({ ...current, id: state.editingId });
      } else if (state.rows.some((r) => r.fields.some((v) => cleanText(v)))) {
        state.editingId = typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : String(Date.now());
        data.cards.push({ ...current, id: state.editingId });
      }
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
      state.dirty = false;
      setStatus("Saved locally", true);
      renderTagTree(data);
      if ($("cardCount")) $("cardCount").textContent = `${data.cards.length} saved`;
    } catch (err) {
      setStatus("Save failed");
      notify("Could not save. Browser storage may be full.");
      console.error(err);
    }
  }

  function parseTags(value) { return String(value || "").split(",").map((t) => t.trim()).filter(Boolean); }
  function countChildren(nodes) {
    return Object.values(nodes).reduce((n, node) => n + node._cards.length + countChildren(node._children), 0);
  }

  function renderTagTree(data = loadLibrary()) {
    const root = {};
    data.cards.forEach((card) =>
      parseTags(card.tags || "").forEach((path) => {
        let node = root;
        path.split("::").map((s) => s.trim()).filter(Boolean).forEach((part) => {
          node[part] ||= { _cards: [], _children: {} };
          node[part]._cards.push(card);
          node = node[part]._children;
        });
      })
    );
    const build = (nodes, prefix = "") =>
      Object.entries(nodes)
        .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
        .map(([name, node]) => {
          const path = prefix ? `${prefix}::${name}` : name;
          const total = node._cards.length + countChildren(node._children);
          return `<div class="tag-node"><div class="tag-line ${state.selectedTag === path ? "active" : ""}" data-tag="${escapeHtml(path)}"><span class="caret">${Object.keys(node._children).length ? "▾" : "•"}</span><span class="tag-label">${escapeHtml(name)}</span><span class="tag-count">${total}</span></div><div class="tag-children">${build(node._children, path)}</div></div>`;
        })
        .join("");
    if ($("tagTree")) {
      $("tagTree").innerHTML = Object.keys(root).length ? build(root) : '<div class="empty-state">Tags you save will appear here.</div>';
      $("tagTree").querySelectorAll("[data-tag]").forEach((el) => el.addEventListener("click", () => showTag(el.dataset.tag)));
    }
    if ($("cardCount")) $("cardCount").textContent = `${data.cards.length} saved`;
  }

  function showTag(path) {
    state.selectedTag = path;
    const data = loadLibrary();
    const matches = data.cards.filter((c) => parseTags(c.tags || "").some((t) => t === path || t.startsWith(path + "::")));
    renderTagTree(data);
    if ($("editorTitle")) $("editorTitle").textContent = path;
    if (!matches.length) { notify("No saved cards under this tag."); return; }
    loadCard(matches[matches.length - 1]);
    notify(`${matches.length} card${matches.length === 1 ? "" : "s"} found · loaded most recent`);
  }

  function loadCard(card) {
    state.editingId = card.id;
    state.rows = (card.rows || [newRow()]).map((r) => newRow(r?.fields));
    [0, 1, 2].forEach((i) => { if ($("name" + i)) $("name" + i).value = card.fields?.[i] ?? ["Front", "Back", "Extra"][i]; });
    if ($("tagInput")) $("tagInput").value = card.tags || "";
    if ($("editorTitle")) $("editorTitle").textContent = "Saved card batch";
    renderRows();
  }

  function startNew() {
    if (state.dirty) saveAll();
    state.editingId = null;
    state.rows = [newRow()];
    state.clozeCounter = 1;
    state.clozeOpen = null;
    if ($("editorTitle")) $("editorTitle").textContent = "New batch";
    if ($("tagInput")) $("tagInput").value = "";
    renderRows();
    scheduleSave();
  }

  function csvEscape(value, delimiter) {
    let s = String(value ?? "").replace(/\r\n/g, "\n");
    if (s.includes('"') || s.includes("\n") || s.includes(delimiter)) s = '"' + s.replace(/"/g, '""') + '"';
    return s;
  }

  function exportCSV() {
    const names = getNames();
    const delimiter = $("delimiter")?.value || ",";
    const rows = state.rows.filter((r) => r.fields.some((v) => cleanText(v)));
    const active = names.map((name, i) => ({ name, index: i })).filter((x) => x.name || rows.some((r) => cleanText(r.fields[x.index])));
    if (!active.length || !rows.length) { notify("Add card content before exporting."); return; }
    const lines = [active.map((x) => csvEscape(x.name, delimiter)).join(delimiter)];
    rows.forEach((row) => lines.push(active.map((x) => csvEscape(row.fields[x.index] || "", delimiter)).join(delimiter)));
    const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url; a.download = "anki-cards.csv"; a.click();
    URL.revokeObjectURL(url);
    notify(`Exported ${rows.length} card${rows.length === 1 ? "" : "s"}.`);
  }

  function boot() {
    [0, 1, 2].forEach((i) => $("name" + i)?.addEventListener("input", () => { renderRows(); scheduleSave(); }));
    $("tagInput")?.addEventListener("input", scheduleSave);
    $("saveBtn")?.addEventListener("click", () => { saveAll(); notify("Saved in this browser."); });
    $("newBtn")?.addEventListener("click", startNew);
    $("addRowBtn")?.addEventListener("click", () => addRow(true));
    $("addRowBottom")?.addEventListener("click", () => addRow(true));
    $("exportBtn")?.addEventListener("click", exportCSV);
    $("allCardsBtn")?.addEventListener("click", () => {
      state.selectedTag = null;
      renderTagTree();
      const d = loadLibrary();
      if (d.cards.length) { loadCard(d.cards[d.cards.length - 1]); if ($("editorTitle")) $("editorTitle").textContent = "Most recent saved batch"; }
      else notify("No saved cards yet.");
    });
    $("addTagBtn")?.addEventListener("click", () => {
      const tag = prompt("Enter a hierarchical tag (example: MGH::01_Cardiology::01_ACLS):");
      if (tag && $("tagInput")) { $("tagInput").value = $("tagInput").value ? $("tagInput").value + ", " + tag : tag; scheduleSave(); }
    });
    window.addEventListener("beforeunload", () => { if (state.dirty) saveAll(); });

    const saved = loadLibrary();
    renderTagTree(saved);
    state.rows = [newRow()];
    renderRows();
    const latest = saved.cards[saved.cards.length - 1];
    if (latest) {
      loadCard(latest);
      if ($("editorTitle")) $("editorTitle").textContent = "Continue editing";
      setStatus("Saved locally", true);
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot, { once: true });
  } else {
    boot();
  }
})();
