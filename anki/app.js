(() => {
  const STORAGE_KEY = "anki-batch-builder-v1";
  const $ = (id) => document.getElementById(id);
  const state = { rows: [], selectedTag: null, editingId: null, clozeCounter: 1, clozeOpen: null, dirty: false };
  let saveTimer, toastTimer;

  const escapeHtml = (s) =>
    String(s).replace(/[&<>"']/g, (c) => ({ "&": "&", "<": "<", ">": ">", '"': """, "'": "'" }[c]));
  const cleanText = (s) => (s || "").trim();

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
    return { id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random()), fields };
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

  function renderRows() {
    const host = $("rows");
    if (!host) return;
    host.innerHTML = "";
    if (!state.rows.length) {
      host.innerHTML = '<div class="empty-state">No cards in this batch. Add a row to begin.</div>';
    }
    state.rows.forEach((row, index) => {
      const line = document.createElement("div");
      line.className = "card-row";
      line.dataset.id = row.id;
      row.fields.forEach((html, fieldIndex) => {
        const wrap = document.createElement("div");
        wrap.className = "field-wrap";
        const editor = makeEditor(html, `Card ${index + 1} · ${getNames()[fieldIndex] || "Unnamed field"}`);
        editor.dataset.row = row.id;
        editor.dataset.field = fieldIndex;
        editor.addEventListener("input", () => {
          row.fields[fieldIndex] = editor.innerHTML;
          scheduleSave();
        });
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
        getNames().map((n) => `<div>${escapeHtml(n || "Unnamed field")}</div>`).join("") + "<div></div>";
    }
  }

  function addRow(focus = true) {
    state.rows.push(newRow());
    renderRows();
    scheduleSave();
    if (focus) {
      const editors = $("rows")?.querySelectorAll(".editable") || [];
      editors[editors.length - 3]?.focus();
    }
  }

  let lastAutoAddAt = 0;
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
          updateActiveEditor();
        };
        reader.readAsDataURL(file);
      }
    }
    const text = e.clipboardData.getData("text/html") || e.clipboardData.getData("text/plain");
    if (text && !hasImage) document.execCommand("insertHTML", false, text);
  }

  let activeEditor = null;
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

  function updateActiveEditor() {
    if (!activeEditor) return;
    const row = state.rows.find((r) => r.id === activeEditor.dataset.row);
    if (row) row.fields[Number(activeEditor.dataset.field)] = activeEditor.innerHTML;
    scheduleSave();
  }

  function insertText(text) {
    if (!activeEditor) return;
    document.execCommand("insertText", false, text);
    updateActiveEditor();
  }

  function handleEditorKeys(e) {
    // 3. Ctrl+Enter (or Cmd+Enter) -> move to field 0 of next row (create if at end)
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      const editor = e.currentTarget;
      const idx = state.rows.findIndex((r) => r.id === editor.dataset.row);
      if (idx === -1) return;
      state.rows[idx].fields[Number(editor.dataset.field)] = editor.innerHTML;
      const nextRow = state.rows[idx + 1] || newRow();
      if (!state.rows[idx + 1]) state.rows.push(nextRow);
      renderRows();
      scheduleSave();
      const target = $("rows")?.querySelector(`.card-row[data-id="${nextRow.id}"] .editable[data-field="0"]`);
      target?.focus();
      return;
    }

    if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "c") {
      e.preventDefault();
      if (state.clozeOpen !== null) {
        insertText("}}");
        state.clozeOpen = null;
      } else if (e.altKey) {
        const number = Math.max(1, state.clozeCounter - 1);
        insertText(`{{c${number}::`);
        state.clozeOpen = number;
      } else {
        const number = state.clozeCounter++;
        insertText(`{{c${number}::`);
        state.clozeOpen = number;
      }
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
      savedAt: new Date().toISOString()
    };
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
        state.editingId = crypto.randomUUID ? crypto.randomUUID() : String(Date.now());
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

  function loadLibrary() {
    try {
      const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{"cards":[]}');
      return { cards: Array.isArray(parsed.cards) ? parsed.cards : [] };
    } catch {
      return { cards: [] };
    }
  }

  function parseTags(value) {
    return value.split(",").map((t) => t.trim()).filter(Boolean);
  }

  function renderTagTree(data = loadLibrary()) {
    const host = $("tagTree");
    if (!host) return;
    const root = {};
    data.cards.forEach((card) =>
      parseTags(card.tags || "").forEach((path) => {
        let node = root;
        path
          .split("::")
          .map((s) => s.trim())
          .filter(Boolean)
          .forEach((part) => {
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
    host.innerHTML = Object.keys(root).length ? build(root) : '<div class="empty-state">Tags you save will appear here.</div>';
    host.querySelectorAll("[data-tag]").forEach((el) => el.addEventListener("click", () => showTag(el.dataset.tag)));
    if ($("cardCount")) $("cardCount").textContent = `${data.cards.length} saved`;
  }

  function countChildren(nodes) {
    return Object.values(nodes).reduce((n, node) => n + node._cards.length + countChildren(node._children), 0);
  }

  function showTag(path) {
    state.selectedTag = path;
    const data = loadLibrary();
    const matches = data.cards.filter((c) => parseTags(c.tags || "").some((t) => t === path || t.startsWith(path + "::")));
    renderTagTree(data);
    if ($("editorTitle")) $("editorTitle").textContent = path;
    if (!matches.length) {
      notify("No saved cards under this tag.");
      return;
    }
    const card = matches[matches.length - 1];
    loadCard(card);
    notify(`${matches.length} card${matches.length === 1 ? "" : "s"} found · loaded most recent`);
  }

  function loadCard(card) {
    state.editingId = card.id;
    // 2. Guard against empty or non-array rows
    state.rows = Array.isArray(card.rows) && card.rows.length ? card.rows : [newRow()];
    [0, 1, 2].forEach((i) => {
      const el = $("name" + i);
      if (el) el.value = card.fields?.[i] ?? ["Front", "Back", "Extra"][i];
    });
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
