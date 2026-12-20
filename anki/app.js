(() => {
  const STORAGE_KEY = "anki-batch-builder-v1";
  const FIELD_COUNT = 3;
  const DEFAULT_NAMES = ["Front", "Back", "Extra"];
  const SLASH_COMMANDS = { "/b": "bold", "/i": "italic", "/u": "underline" };

  const $ = (id) => document.getElementById(id);
  const state = {
    rows: [],
    selectedTag: null,
    editingId: null,
    clozeCounter: 1,
    clozeOpen: null,
    dirty: false,
  };
  let saveTimer, toastTimer;
  let activeEditor = null;
  let lastAutoAddAt = 0;
  let lastTouchY = null;

  const escapeHtml = (s) =>
    String(s).replace(/[&<>"']/g, (c) => ({
      "&": "&",
      "<": "<",
      ">": ">",
      '"': """,
      "'": "'",
    }[c]));

  const cleanText = (s) => (s || "").trim();
  const stripHtml = (s) => String(s || "").replace(/<[^>]*>/g, " ").replace(/ /gi, " ");
  const normalizeFields = (fields) =>
    Array.from({ length: FIELD_COUNT }, (_, i) => (Array.isArray(fields) ? fields[i] ?? "" : ""));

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
    return Array.from({ length: FIELD_COUNT }, (_, i) => cleanText($("name" + i)?.value));
  }

  function newRow(fields = ["", "", ""]) {
    return {
      id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now() + Math.random()),
      fields: normalizeFields(fields),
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

  function renderColumnHeadings() {
    const headings = $("columnHeadings");
    if (!headings) return;
    const names = getNames();
    headings.style.gridTemplateColumns = `repeat(${FIELD_COUNT}, minmax(0, 1fr)) auto`;
    headings.innerHTML =
      names.map((n) => `<div>${escapeHtml(n || "Unnamed field")}</div>`).join("") + "<div></div>";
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
      row.fields = normalizeFields(row.fields);
      const line = document.createElement("div");
      line.className = "card-row";
      line.dataset.id = row.id;
      line.style.gridTemplateColumns = `repeat(${FIELD_COUNT}, minmax(0, 1fr)) auto`;

      row.fields.forEach((html, fieldIndex) => {
        const wrap = document.createElement("div");
        wrap.className = "field-wrap";
        const editor = makeEditor(
          html,
          `Card ${index + 1} · ${names[fieldIndex] || "Unnamed field"}`
        );
        editor.dataset.row = row.id;
        editor.dataset.field = fieldIndex;
        editor.addEventListener("input", (e) => {
          if (e.inputType === "insertParagraph") {
            tryConsumeSlashCommand(editor, row, fieldIndex, "");
          }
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

    const rowCount = $("rowCount");
    if (rowCount) {
      rowCount.textContent = `${state.rows.length} card${state.rows.length === 1 ? "" : "s"} in batch`;
    }
    renderColumnHeadings();
  }

  function addRow(focus = true) {
    state.rows.push(newRow());
    renderRows();
    scheduleSave();
    if (focus) {
      const editors = $("rows")?.querySelectorAll(".editable");
      editors?.[editors.length - FIELD_COUNT]?.focus();
    }
  }

  function getScrollMetrics(target) {
    const el =
      target instanceof Element
        ? target.closest("[data-scroll-container], .editor, main, #rows")
        : null;
    if (el && el.scrollHeight > el.clientHeight + 1) {
      return {
        scrollable: true,
        distance: el.scrollHeight - (el.scrollTop + el.clientHeight),
      };
    }
    const doc = document.documentElement;
    const scrollHeight = Math.max(doc.scrollHeight, document.body?.scrollHeight || 0);
    const clientHeight = window.innerHeight;
    const scrollTop = window.scrollY || doc.scrollTop || document.body?.scrollTop || 0;
    return {
      scrollable: scrollHeight > clientHeight + 1,
      distance: scrollHeight - (scrollTop + clientHeight),
    };
  }

  function tryAppendRow(target, forceWhenShort = false) {
    const { scrollable, distance } = getScrollMetrics(target);
    if (scrollable && distance > 72) return;
    if (!scrollable && !forceWhenShort) return;

    const now = Date.now();
    if (now - lastAutoAddAt < 350) return;
    lastAutoAddAt = now;

    if (!state.rows.length) {
      state.rows.push(newRow());
      renderRows();
      scheduleSave();
      return;
    }
    addRow(false);
  }

  document.addEventListener("scroll", (e) => tryAppendRow(e.target, false), {
    passive: true,
    capture: true,
  });
  document.addEventListener(
    "wheel",
    (e) => {
      if (e.deltaY > 0) tryAppendRow(e.target, true);
    },
    { passive: true, capture: true }
  );
  document.addEventListener(
    "touchstart",
    (e) => {
      lastTouchY = e.touches?.[0]?.clientY ?? null;
    },
    { passive: true, capture: true }
  );
  document.addEventListener(
    "touchmove",
    (e) => {
      const y = e.touches?.[0]?.clientY;
      if (lastTouchY !== null && typeof y === "number" && lastTouchY - y > 8) {
        tryAppendRow(e.target, true);
      }
      lastTouchY = y ?? null;
    },
    { passive: true, capture: true }
  );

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

  function handlePaste(e) {
    const items = [...(e.clipboardData?.items || [])];
    const imageItems = items.filter((item) => item.type.startsWith("image/"));
    if (!imageItems.length) return;
    e.preventDefault();
    for (const item of imageItems) {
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

  function tryConsumeSlashCommand(editor, row, fieldIndex, triggerChar = "") {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount) return false;
    const range = sel.getRangeAt(0);
    if (!editor.contains(range.startContainer)) return false;

    const node = range.startContainer;
    if (node.nodeType !== Node.TEXT_NODE) return false;

    const beforeCaret = node.textContent.slice(0, range.startOffset);
    const match = beforeCaret.match(/(?:^|\s)(\/[biu])$/i);
    if (!match) return false;

    const command = SLASH_COMMANDS[match[1].toLowerCase()];
    if (!command) return false;

    const cmdStart = beforeCaret.length - match[1].length;
    const deleteRange = document.createRange();
    deleteRange.setStart(node, cmdStart);
    deleteRange.setEnd(node, range.startOffset);
    deleteRange.deleteContents();

    const nextRange = document.createRange();
    nextRange.setStart(node, cmdStart);
    nextRange.collapse(true);
    sel.removeAllRanges();
    sel.addRange(nextRange);

    document.execCommand(command, false, null);
    if (triggerChar === " ") {
      document.execCommand("insertText", false, " ");
    }

    row.fields[fieldIndex] = editor.innerHTML;
    scheduleSave();
    notify(`Toggled ${command}`);
    return true;
  }

  function getSelectedTextInEditor(editor) {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
    const range = sel.getRangeAt(0);
    if (!editor.contains(range.commonAncestorContainer)) return null;
    const text = sel.toString();
    return text.trim().length > 0 ? { sel, range, text } : null;
  }

  function handleEditorKeys(e) {
    const editor = e.currentTarget;
    const row = state.rows.find((r) => r.id === editor.dataset.row);
    const fieldIndex = Number(editor.dataset.field);

    if (e.key === " " && !e.ctrlKey && !e.metaKey && !e.altKey && row) {
      if (tryConsumeSlashCommand(editor, row, fieldIndex, " ")) {
        e.preventDefault();
        return;
      }
    }

    if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "c") {
      e.preventDefault();
      const selection = getSelectedTextInEditor(editor);
      const number = e.altKey ? Math.max(1, state.clozeCounter - 1) : state.clozeCounter++;

      if (selection) {
        const wrapped = `{{c${number}::${selection.text}}}`;
        selection.range.deleteContents();
        const textNode = document.createTextNode(wrapped);
        selection.range.insertNode(textNode);
        selection.range.setStartAfter(textNode);
        selection.range.collapse(true);
        selection.sel.removeAllRanges();
        selection.sel.addRange(selection.range);
        state.clozeOpen = null;
        updateActiveEditor();
        return;
      }

      if (state.clozeOpen !== null) {
        if (!e.altKey) state.clozeCounter = Math.max(1, state.clozeCounter - 1);
        insertText("}}");
        state.clozeOpen = null;
      } else {
        insertText(`{{c${number}::`);
        state.clozeOpen = number;
      }
    }
  }

  document.addEventListener("focusin", (e) => {
    if (e.target.classList?.contains("editable")) activeEditor = e.target;
  });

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
      rows: state.rows.map((r) => ({ id: r.id, fields: normalizeFields(r.fields) })),
      savedAt: new Date().toISOString(),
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
      } else if (state.rows.some((r) => r.fields.some((v) => cleanText(stripHtml(v))))) {
        state.editingId = crypto.randomUUID ? crypto.randomUUID() : String(Date.now());
        data.cards.push({ ...current, id: state.editingId });
      }
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
      state.dirty = false;
      setStatus("Saved locally", true);
      renderTagTree(data);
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

  function countChildren(nodes) {
    return Object.values(nodes).reduce(
      (n, node) => n + node._cards.length + countChildren(node._children),
      0
    );
  }

  function renderTagTree(data = loadLibrary()) {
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
          return `<div class="tag-node"><div class="tag-line ${
            state.selectedTag === path ? "active" : ""
          }" data-tag="${escapeHtml(path)}"><span class="caret">${
            Object.keys(node._children).length ? "▾" : "•"
          }</span><span class="tag-label">${escapeHtml(name)}</span><span class="tag-count">${total}</span></div><div class="tag-children">${build(
            node._children,
            path
          )}</div></div>`;
        })
        .join("");

    const tree = $("tagTree");
    if (tree) {
      tree.innerHTML = Object.keys(root).length
        ? build(root)
        : '<div class="empty-state">Tags you save will appear here.</div>';
      tree.querySelectorAll("[data-tag]").forEach((el) =>
        el.addEventListener("click", () => showTag(el.dataset.tag))
      );
    }

    const cardCount = $("cardCount");
    if (cardCount) cardCount.textContent = `${data.cards.length} saved`;
  }

  function showTag(path) {
    state.selectedTag = path;
    const data = loadLibrary();
    const matches = data.cards.filter((c) =>
      parseTags(c.tags || "").some((t) => t === path || t.startsWith(path + "::"))
    );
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
    state.rows = Array.isArray(card.rows) && card.rows.length
      ? card.rows.map((r) => newRow(r?.fields))
      : [newRow()];
    for (let i = 0; i < FIELD_COUNT; i++) {
      const input = $("name" + i);
      if (input) input.value = card.fields?.[i] ?? DEFAULT_NAMES[i];
    }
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
    if (s.includes('"') || s.includes("\n") || s.includes(delimiter)) {
      s = '"' + s.replace(/"/g, '""') + '"';
    }
    return s;
  }

  function exportCSV() {
    const names = getNames();
    const delimiter = $("delimiter")?.value || ",";
    const rows = state.rows.filter((r) => r.fields.some((v) => cleanText(stripHtml(v))));
    const active = names
      .map((name, index) => ({ name, index }))
      .filter((x) => x.name || rows.some((r) => cleanText(stripHtml(r.fields[x.index]))));

    if (!active.length || !rows.length) {
      notify("Add card content before exporting.");
      return;
    }

    const lines = [active.map((x) => csvEscape(x.name, delimiter)).join(delimiter)];
    rows.forEach((row) =>
      lines.push(active.map((x) => csvEscape(row.fields[x.index] || "", delimiter)).join(delimiter))
    );

    const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "anki-cards.csv";
    a.click();
    URL.revokeObjectURL(url);
    notify(`Exported ${rows.length} card${rows.length === 1 ? "" : "s"}.`);
  }

  for (let i = 0; i < FIELD_COUNT; i++) {
    $("name" + i)?.addEventListener("input", () => {
      renderRows();
      scheduleSave();
    });
  }

  $("tagInput")?.addEventListener("input", scheduleSave);
  $("saveBtn")?.addEventListener("click", () => {
    saveAll();
    notify("Saved in this browser.");
  });
  $("newBtn")?.addEventListener("click", startNew);
  $("addRowBtn")?.addEventListener("click", () => addRow(true));
  $("addRowBottom")?.addEventListener("click", () => addRow(true));
  $("exportBtn")?.addEventListener("click", exportCSV);
  $("allCardsBtn")?.addEventListener("click", () => {
    state.selectedTag = null;
    renderTagTree();
    const d = loadLibrary();
    if (d.cards.length) {
      loadCard(d.cards[d.cards.length - 1]);
      if ($("editorTitle")) $("editorTitle").textContent = "Most recent saved batch";
    } else {
      notify("No saved cards yet.");
    }
  });
  $("addTagBtn")?.addEventListener("click", () => {
    const tag = prompt("Enter a hierarchical tag (example: MGH::01_Cardiology::01_ACLS):");
    if (tag && $("tagInput")) {
      $("tagInput").value = $("tagInput").value ? `${$("tagInput").value}, ${tag}` : tag;
      scheduleSave();
    }
  });

  window.addEventListener("beforeunload", () => {
    if (state.dirty) saveAll();
  });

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
})();
