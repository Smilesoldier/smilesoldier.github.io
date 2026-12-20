(() => {
  const STORAGE_KEY = "anki-batch-builder-v1";
  const DEFAULT_FIELDS = ["Front", "Back", "Extra"];
  const MAX_AUTO_ADD_GAP_MS = 250;
  const SCROLL_THRESHOLD_PX = 72;
  const SAVE_DEBOUNCE_MS = 700;

  const $ = (id) => document.getElementById(id);

  const state = {
    rows: [],
    selectedTag: null,
    editingId: null,
    clozeCounter: 1,
    clozeOpen: null,
    dirty: false
  };

  let activeEditor = null;
  let saveTimer = null;
  let toastTimer = null;
  let lastAutoAddAt = 0;

  // --- Utilities ---

  const ENTITY_MAP = {
    "&": "&",
    "<": "<",
    ">": ">",
    '"': """,
    "'": "'"
  };

  function escapeHtml(value) {
    return String(value ?? "").replace(/[&<>"']/g, (ch) => ENTITY_MAP[ch]);
  }

  function cleanText(value) {
    return String(value ?? "").trim();
  }

  function makeId() {
    return typeof crypto !== "undefined" && crypto.randomUUID
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
  }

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

  function getFieldNames() {
    return [0, 1, 2].map((i) => cleanText($(`name${i}`)?.value));
  }

  function createRow(fields = ["", "", ""]) {
    return {
      id: makeId(),
      fields: [0, 1, 2].map((i) => (typeof fields[i] === "string" ? fields[i] : ""))
    };
  }

  function sanitizeRows(rows) {
    if (!Array.isArray(rows) || rows.length === 0) return [createRow()];
    const normalized = rows
      .filter((row) => row && typeof row === "object")
      .map((row) => ({
        id: typeof row.id === "string" && row.id ? row.id : makeId(),
        fields: [0, 1, 2].map((i) => (typeof row.fields?.[i] === "string" ? row.fields[i] : ""))
      }));
    return normalized.length ? normalized : [createRow()];
  }

  // --- Editor Rendering & Focus ---

  function createEditorElement(html, placeholder) {
    const editor = document.createElement("div");
    editor.className = "editable";
    editor.contentEditable = "true";
    editor.spellcheck = true;
    editor.dataset.placeholder = placeholder;
    editor.setAttribute("role", "textbox");
    editor.setAttribute("aria-multiline", "true");
    editor.innerHTML = html || "";
    return editor;
  }

  function syncField(rowId, fieldIndex, editor) {
    const row = state.rows.find((r) => r.id === rowId);
    if (!row) return;
    row.fields[fieldIndex] = editor.innerHTML;
    scheduleSave();
  }

  function renderColumnHeadings() {
    const host = $("columnHeadings");
    if (!host) return;
    const names = getFieldNames();
    host.innerHTML =
      names.map((name) => `<div>${escapeHtml(name || "Unnamed field")}</div>`).join("") +
      "<div></div>";
  }

  function renderRows() {
    const host = $("rows");
    if (!host) return;

    state.rows = sanitizeRows(state.rows);
    const names = getFieldNames();
    const fragment = document.createDocumentFragment();

    state.rows.forEach((row, rowIndex) => {
      const line = document.createElement("div");
      line.className = "card-row";
      line.dataset.id = row.id;

      row.fields.forEach((html, fieldIndex) => {
        const wrap = document.createElement("div");
        wrap.className = "field-wrap";

        const placeholder = `Card ${rowIndex + 1} · ${names[fieldIndex] || "Unnamed field"}`;
        const editor = createEditorElement(html, placeholder);
        editor.dataset.row = row.id;
        editor.dataset.field = String(fieldIndex);

        editor.addEventListener("input", () => syncField(row.id, fieldIndex, editor));
        editor.addEventListener("paste", handlePaste);
        editor.addEventListener("keydown", handleEditorKeydown);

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
        if (!state.rows.length) state.rows = [createRow()];
        renderRows();
        scheduleSave();
      });

      line.appendChild(del);
      fragment.appendChild(line);
    });

    host.replaceChildren(fragment);

    const countEl = $("rowCount");
    if (countEl) {
      countEl.textContent = `${state.rows.length} card${state.rows.length === 1 ? "" : "s"} in batch`;
    }
    renderColumnHeadings();
  }

  function focusEditorEnd(editor) {
    if (!editor) return;
    editor.focus();
    activeEditor = editor;
    const sel = window.getSelection();
    if (!sel) return;
    const range = document.createRange();
    range.selectNodeContents(editor);
    range.collapse(false);
    sel.removeAllRanges();
    sel.addRange(range);
  }

  function addRow(shouldFocus = true) {
    const row = createRow();
    state.rows.push(row);
    renderRows();
    scheduleSave();
    if (shouldFocus) {
      const target = $("rows")?.querySelector(`.card-row[data-id="${row.id}"] .editable[data-field="0"]`);
      focusEditorEnd(target);
    }
  }

  function moveToNextCardFirstField(editor) {
    const rowId = editor?.dataset?.row;
    const fieldIndex = Number(editor?.dataset?.field);
    const idx = state.rows.findIndex((r) => r.id === rowId);
    if (idx === -1) return;

    if (!Number.isNaN(fieldIndex)) {
      state.rows[idx].fields[fieldIndex] = editor.innerHTML;
    }

    let nextRow = state.rows[idx + 1];
    if (!nextRow) {
      nextRow = createRow();
      state.rows.push(nextRow);
      renderRows();
    }

    scheduleSave();
    const nextEditor = $("rows")?.querySelector(
      `.card-row[data-id="${nextRow.id}"] .editable[data-field="0"]`
    );
    focusEditorEnd(nextEditor);
  }

  // --- Clipboard & Image Paste ---

  function insertNodeAtRange(node) {
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0) {
      const range = sel.getRangeAt(0);
      range.deleteContents();
      range.insertNode(node);
      const after = document.createRange();
      after.setStartAfter(node);
      after.collapse(true);
      sel.removeAllRanges();
      sel.addRange(after);
    } else if (activeEditor) {
      activeEditor.appendChild(node);
    }
  }

  function handlePaste(e) {
    const items = [...(e.clipboardData?.items || [])];
    const imageItems = items.filter((item) => item.type.startsWith("image/"));
    if (!imageItems.length) return; // Native rich-text paste handles text/HTML.

    e.preventDefault();
    const editor = e.currentTarget;
    activeEditor = editor;

    imageItems.forEach((item) => {
      const file = item.getAsFile();
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        const img = document.createElement("img");
        img.src = String(reader.result || "");
        img.alt = file.name || "Pasted image";
        insertNodeAtRange(img);
        syncField(editor.dataset.row, Number(editor.dataset.field), editor);
      };
      reader.readAsDataURL(file);
    });
  }

  // --- Retype-Cloze (Rich-Formatting Preserving) ---

  function findOwningEditor(node) {
    if (!node) return null;
    const el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    const editor = el?.closest?.(".editable") || null;
    return editor && $("rows")?.contains(editor) ? editor : null;
  }

  function allocateClozeNumber(editor, reuseSame) {
    const text = editor.textContent || "";
    const matches = [...text.matchAll(/\{\{c(\d+)::/g)].map((m) => Number(m[1]));
    const highestInField = matches.length ? Math.max(...matches) : 0;

    if (reuseSame) {
      const num = Math.max(1, highestInField || state.clozeCounter - 1 || 1);
      state.clozeCounter = Math.max(state.clozeCounter, num + 1);
      return num;
    }

    const num = Math.max(state.clozeCounter, highestInField + 1);
    state.clozeCounter = num + 1;
    return num;
  }

  function serializeSelectionHtml(range) {
    const wrapper = document.createElement("div");
    wrapper.appendChild(range.cloneContents());
    return wrapper.innerHTML;
  }

  function retypeSelectionWithCloze(editor, reuseSame = false) {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return false;
    const range = sel.getRangeAt(0);
    if (range.collapsed) return false;

    const startEditor = findOwningEditor(range.startContainer);
    const endEditor = findOwningEditor(range.endContainer);
    if (!startEditor || startEditor !== endEditor || startEditor !== editor) return false;

    const richHtml = serializeSelectionHtml(range);
    if (!richHtml && !range.toString().length) return false;

    const clozeNum = allocateClozeNumber(editor, reuseSame);
    const wrappedHtml = `{{c${clozeNum}::${richHtml}}}`;

    // Delete highlighted content, then re-insert wrapped HTML as a fresh fragment.
    range.deleteContents();
    const fragment = range.createContextualFragment(wrappedHtml);
    const lastInserted = fragment.lastChild;
    range.insertNode(fragment);

    if (lastInserted) {
      const caret = document.createRange();
      caret.setStartAfter(lastInserted);
      caret.collapse(true);
      sel.removeAllRanges();
      sel.addRange(caret);
    }

    syncField(editor.dataset.row, Number(editor.dataset.field), editor);
    return true;
  }

  function insertPlainAtSelection(editor, text) {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    range.deleteContents();
    const node = document.createTextNode(text);
    range.insertNode(node);

    const caret = document.createRange();
    caret.setStartAfter(node);
    caret.collapse(true);
    sel.removeAllRanges();
    sel.addRange(caret);
    syncField(editor.dataset.row, Number(editor.dataset.field), editor);
  }

  function handleEditorKeydown(e) {
    const editor = e.currentTarget;
    const hasModifier = e.ctrlKey || e.metaKey;

    // Ctrl+Enter / Cmd+Enter -> jump to field 0 of next card (create if needed)
    if (hasModifier && !e.altKey && !e.shiftKey && e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      moveToNextCardFirstField(editor);
      return;
    }

    // Ctrl+Shift+C (sequential) / Ctrl+Alt+Shift+C (same number)
    if (hasModifier && e.shiftKey && e.key.toLowerCase() === "c") {
      e.preventDefault();
      e.stopPropagation();

      const reuseSame = Boolean(e.altKey);
      const sel = window.getSelection();
      const hasSelection = sel && sel.rangeCount > 0 && !sel.getRangeAt(0).collapsed;

      if (hasSelection) {
        retypeSelectionWithCloze(editor, reuseSame);
        state.clozeOpen = null;
        return;
      }

      // Unselected fallback: toggle open/close cloze markers like Anki.
      if (state.clozeOpen !== null) {
        insertPlainAtSelection(editor, "}}");
        state.clozeOpen = null;
      } else {
        const num = allocateClozeNumber(editor, reuseSame);
        insertPlainAtSelection(editor, `{{c${num}::`);
        state.clozeOpen = num;
      }
    }
  }

  // --- Persistence & Hierarchical Tag Tree ---

  function loadLibrary() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return { cards: [] };
      const parsed = JSON.parse(raw);
      return { cards: Array.isArray(parsed?.cards) ? parsed.cards : [] };
    } catch {
      return { cards: [] };
    }
  }

  function buildSnapshot() {
    return {
      version: 1,
      fields: getFieldNames(),
      tags: $("tagInput")?.value || "",
      rows: state.rows,
      savedAt: new Date().toISOString()
    };
  }

  function saveAll() {
    try {
      const library = loadLibrary();
      const current = buildSnapshot();
      const hasContent = state.rows.some((r) => r.fields.some((v) => cleanText(v)));

      if (state.editingId) {
        const idx = library.cards.findIndex((c) => c.id === state.editingId);
        const record = { ...(idx >= 0 ? library.cards[idx] : {}), ...current, id: state.editingId };
        if (idx >= 0) library.cards[idx] = record;
        else library.cards.push(record);
      } else if (hasContent) {
        state.editingId = makeId();
        library.cards.push({ ...current, id: state.editingId });
      }

      localStorage.setItem(STORAGE_KEY, JSON.stringify(library));
      state.dirty = false;
      setStatus("Saved locally", true);
      renderTagTree(library);
    } catch (err) {
      setStatus("Save failed");
      notify("Could not save. Browser storage may be full.");
      console.error(err);
    }
  }

  function scheduleSave() {
    state.dirty = true;
    setStatus("Unsaved changes");
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveAll, SAVE_DEBOUNCE_MS);
  }

  function parseTags(value) {
    return String(value || "")
      .split(",")
      .map((t) => t.trim())
      .filter(Boolean);
  }

  function countDescendantCards(nodes) {
    return Object.values(nodes).reduce(
      (sum, node) => sum + node._cards.length + countDescendantCards(node._children),
      0
    );
  }

  function renderTagTree(library = loadLibrary()) {
    const host = $("tagTree");
    const countEl = $("cardCount");
    if (countEl) countEl.textContent = `${library.cards.length} saved`;
    if (!host) return;

    const root = {};
    library.cards.forEach((card) => {
      parseTags(card.tags).forEach((path) => {
        let cursor = root;
        path
          .split("::")
          .map((part) => part.trim())
          .filter(Boolean)
          .forEach((part) => {
            cursor[part] ||= { _cards: [], _children: {} };
            cursor[part]._cards.push(card);
            cursor = cursor[part]._children;
          });
      });
    });

    const buildHtml = (nodes, prefix = "") =>
      Object.entries(nodes)
        .sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }))
        .map(([name, node]) => {
          const fullPath = prefix ? `${prefix}::${name}` : name;
          const hasChildren = Object.keys(node._children).length > 0;
          const total = node._cards.length + countDescendantCards(node._children);
          const activeClass = state.selectedTag === fullPath ? "active" : "";
          return (
            `<div class="tag-node">` +
            `<div class="tag-line ${activeClass}" data-tag="${escapeHtml(fullPath)}">` +
            `<span class="caret">${hasChildren ? "▾" : "•"}</span>` +
            `<span class="tag-label">${escapeHtml(name)}</span>` +
            `<span class="tag-count">${total}</span>` +
            `</div>` +
            `<div class="tag-children">${buildHtml(node._children, fullPath)}</div>` +
            `</div>`
          );
        })
        .join("");

    const keys = Object.keys(root);
    host.innerHTML = keys.length
      ? buildHtml(root)
      : '<div class="empty-state">Tags you save will appear here.</div>';

    host.querySelectorAll("[data-tag]").forEach((el) => {
      el.addEventListener("click", () => selectTag(el.dataset.tag));
    });
  }

  function loadCard(card) {
    state.editingId = card.id;
    state.rows = sanitizeRows(card.rows);
    [0, 1, 2].forEach((i) => {
      const input = $(`name${i}`);
      if (input) input.value = card.fields?.[i] ?? DEFAULT_FIELDS[i];
    });
    const tagInput = $("tagInput");
    if (tagInput) tagInput.value = card.tags || "";
    const titleEl = $("editorTitle");
    if (titleEl) titleEl.textContent = "Saved card batch";
    renderRows();
  }

  function selectTag(path) {
    state.selectedTag = path;
    const library = loadLibrary();
    const matches = library.cards.filter((card) =>
      parseTags(card.tags).some((t) => t === path || t.startsWith(`${path}::`))
    );
    renderTagTree(library);
    const titleEl = $("editorTitle");
    if (titleEl) titleEl.textContent = path;

    if (!matches.length) {
      notify("No saved cards under this tag.");
      return;
    }
    loadCard(matches[matches.length - 1]);
    notify(`${matches.length} card${matches.length === 1 ? "" : "s"} found · loaded most recent`);
  }

  function startNewBatch() {
    if (state.dirty) saveAll();
    state.editingId = null;
    state.rows = [createRow()];
    state.clozeCounter = 1;
    state.clozeOpen = null;
    const tagInput = $("tagInput");
    if (tagInput) tagInput.value = "";
    const titleEl = $("editorTitle");
    if (titleEl) titleEl.textContent = "New batch";
    renderRows();
    scheduleSave();
  }

  // --- CSV Export ---

  function escapeCsvCell(value, delimiter) {
    const normalized = String(value ?? "").replace(/\r\n/g, "\n");
    if (
      normalized.includes('"') ||
      normalized.includes("\n") ||
      normalized.includes(delimiter)
    ) {
      return `"${normalized.replace(/"/g, '""')}"`;
    }
    return normalized;
  }

  function exportCSV() {
    const names = getFieldNames();
    const delimiter = $("delimiter")?.value || ",";
    const nonEmptyRows = state.rows.filter((r) => r.fields.some((v) => cleanText(v)));

    // Exclude columns whose heading is blank AND have no text in any exported row.
    const activeColumns = names
      .map((name, index) => ({ name, index }))
      .filter(
        ({ name, index }) =>
          Boolean(name) || nonEmptyRows.some((row) => cleanText(row.fields[index]))
      );

    if (!activeColumns.length || !nonEmptyRows.length) {
      notify("Add card content before exporting.");
      return;
    }

    const lines = [
      activeColumns.map((col) => escapeCsvCell(col.name, delimiter)).join(delimiter)
    ];

    nonEmptyRows.forEach((row) => {
      const cells = activeColumns.map((col) =>
        escapeCsvCell(row.fields[col.index] || "", delimiter)
      );
      lines.push(cells.join(delimiter));
    });

    const blob = new Blob(["\uFEFF" + lines.join("\r\n")], {
      type: "text/csv;charset=utf-8"
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "anki-cards.csv";
    link.click();
    URL.revokeObjectURL(url);

    notify(`Exported ${nonEmptyRows.length} card${nonEmptyRows.length === 1 ? "" : "s"}.`);
  }

  // --- Event Wiring & Boot ---

  function maybeAppendRowOnScroll() {
    const distance =
      document.documentElement.scrollHeight - (window.scrollY + window.innerHeight);
    if (distance > SCROLL_THRESHOLD_PX || state.rows.length === 0) return;
    const now = Date.now();
    if (now - lastAutoAddAt < MAX_AUTO_ADD_GAP_MS) return;
    lastAutoAddAt = now;
    addRow(false);
  }

  document.addEventListener("focusin", (e) => {
    if (e.target?.classList?.contains("editable")) {
      activeEditor = e.target;
    }
  });

  [0, 1, 2].forEach((i) => {
    $(`name${i}`)?.addEventListener("input", () => {
      renderRows();
      scheduleSave();
    });
  });

  $("tagInput")?.addEventListener("input", scheduleSave);
  $("saveBtn")?.addEventListener("click", () => {
    saveAll();
    notify("Saved in this browser.");
  });
  $("newBtn")?.addEventListener("click", startNewBatch);
  $("addRowBtn")?.addEventListener("click", () => addRow(true));
  $("addRowBottom")?.addEventListener("click", () => addRow(true));
  $("exportBtn")?.addEventListener("click", exportCSV);

  $("allCardsBtn")?.addEventListener("click", () => {
    state.selectedTag = null;
    const library = loadLibrary();
    renderTagTree(library);
    if (library.cards.length) {
      loadCard(library.cards[library.cards.length - 1]);
      const titleEl = $("editorTitle");
      if (titleEl) titleEl.textContent = "Most recent saved batch";
    } else {
      notify("No saved cards yet.");
    }
  });

  $("addTagBtn")?.addEventListener("click", () => {
    const tag = prompt("Enter a hierarchical tag (example: MGH::01_Cardiology::01_ACLS):");
    const input = $("tagInput");
    if (!tag || !input) return;
    input.value = input.value ? `${input.value}, ${tag}` : tag;
    scheduleSave();
  });

  window.addEventListener("scroll", maybeAppendRowOnScroll, { passive: true });
  window.addEventListener("beforeunload", () => {
    if (state.dirty) saveAll();
  });

  // Initial mount
  const initialLibrary = loadLibrary();
  state.rows = [createRow()];
  renderTagTree(initialLibrary);
  renderRows();

  const latestCard = initialLibrary.cards[initialLibrary.cards.length - 1];
  if (latestCard) {
    loadCard(latestCard);
    const titleEl = $("editorTitle");
    if (titleEl) titleEl.textContent = "Continue editing";
    setStatus("Saved locally", true);
  }
})();
