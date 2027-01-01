
(() => {
  "use strict";

  const STORAGE_KEY = "anki-batch-builder-v1";
  const $ = (id) => document.getElementById(id);

  const state = {
    rows: [],
    selectedTag: null,
    editingId: null,
    dirty: false
  };

  let saveTimer = null;
  let toastTimer = null;
  let activeEditor = null;
  let lastAutoAddAt = 0;

  // HTML escaping
  const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[c]);

  const cleanText = (s) => String(s ?? "").trim();

  function notify(message) {
    const el = $("toast");
    el.textContent = message;
    el.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove("show"), 2200);
  }

  function setStatus(message, saved = false) {
    $("saveStatus").textContent = message;
    $("saveStatus").style.color = saved ? "#39856a" : "#a07835";
  }

  function getNames() {
    return [0, 1, 2].map(i => cleanText($("name" + i).value));
  }

  function newRow(fields = ["", "", ""]) {
    return {
      id: crypto.randomUUID
        ? crypto.randomUUID()
        : String(Date.now() + Math.random()),
      fields
    };
  }

  // Create editable text fields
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

  // Render all card rows
  function renderRows() {
    const host = $("rows");
    host.innerHTML = "";

    if (!state.rows.length) {
      host.innerHTML =
        '<div class="empty-state">No cards in this batch. Add a row to begin.</div>';
    }

    state.rows.forEach((row, index) => {
      const line = document.createElement("div");
      line.className = "card-row";
      line.dataset.id = row.id;

      if (!Array.isArray(row.fields) || row.fields.length !== 3) {
        row.fields = ["", "", ""];
      }

      row.fields.forEach((html, fieldIndex) => {
        const wrap = document.createElement("div");
        wrap.className = "field-wrap";

        const editor = makeEditor(
          html,
          `Card ${index + 1} · ${getNames()[fieldIndex] || "Unnamed field"}`
        );

        editor.dataset.row = row.id;
        editor.dataset.field = fieldIndex;

        editor.addEventListener("input", () => {
          row.fields[fieldIndex] = editor.innerHTML;
          scheduleSave();
        });

        editor.addEventListener("paste", handlePaste);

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
        state.rows = state.rows.filter(r => r.id !== row.id);

        if (!state.rows.length) {
          state.rows = [newRow()];
        }

        renderRows();
        scheduleSave();
      });

      line.appendChild(del);
      host.appendChild(line);
    });

    $("rowCount").textContent =
      `${state.rows.length} card${state.rows.length === 1 ? "" : "s"} in batch`;

    $("columnHeadings").innerHTML =
      getNames().map(n =>
        `<div>${escapeHtml(n || "Unnamed field")}</div>`
      ).join("") + "<div></div>";
  }

  function addRow(focus = true) {
    state.rows.push(newRow());
    renderRows();
    scheduleSave();

    if (focus) {
      const editors = $("rows").querySelectorAll(".editable");
      editors[editors.length - 3]?.focus();
    }
  }

  // Automatically append a row when reaching the bottom
  function maybeAppendRowOnScroll() {
    const distance =
      document.documentElement.scrollHeight -
      (window.scrollY + window.innerHeight);

    if (distance > 72 || state.rows.length === 0) return;

    const now = Date.now();

    if (now - lastAutoAddAt < 250) return;

    lastAutoAddAt = now;
    addRow(false);
  }

  // Track active editor
  document.addEventListener("focusin", e => {
    if (e.target.classList?.contains("editable")) {
      activeEditor = e.target;
    }
  });

  // Image pasting
  function handlePaste(e) {
    const items = [...(e.clipboardData?.items || [])];

    const images = items.filter(item =>
      item.type.startsWith("image/")
    );

    if (!images.length) return;

    e.preventDefault();

    images.forEach(item => {
      const file = item.getAsFile();
      if (!file) return;

      const reader = new FileReader();

      reader.onload = () => {
        const img = document.createElement("img");

        img.src = reader.result;
        img.alt = file.name || "Pasted image";

        insertNodeAtCursor(img);
        updateActiveEditor();
      };

      reader.readAsDataURL(file);
    });
  }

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
    } else if (activeEditor) {
      activeEditor.appendChild(node);
    }
  }

  function updateActiveEditor() {
    if (!activeEditor) return;

    const row = state.rows.find(
      r => r.id === activeEditor.dataset.row
    );

    const field = Number(activeEditor.dataset.field);

    if (row) {
      row.fields[field] = activeEditor.innerHTML;
      scheduleSave();
    }
  }

  // Find the editor containing a DOM node
  function getEditor(node) {
    if (!node) return null;

    const el = node.nodeType === Node.ELEMENT_NODE
      ? node
      : node.parentElement;

    const editor = el?.closest?.(".editable");

    return editor && $("rows").contains(editor)
      ? editor
      : null;
  }

  // Determine the next cloze number
  function nextClozeNum(editor, reuseSame = false) {
    const nums = [
      ...(editor.textContent || "").matchAll(/\{\{c(\d+)::/g)
    ].map(m => Number(m[1]));

    const maxNum = nums.length ? Math.max(...nums) : 0;

    return reuseSame
      ? Math.max(1, maxNum || 1)
      : maxNum + 1;
  }

  // Wrap selected text in a cloze and place caret INSIDE it.
  function retypeSelectionWithCloze(reuseSame = false) {
    const sel = window.getSelection();

    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
      return false;
    }

    const range = sel.getRangeAt(0);

    const startEditor = getEditor(range.startContainer);
    const endEditor = getEditor(range.endContainer);

    if (!startEditor || startEditor !== endEditor) {
      return false;
    }

    const num = nextClozeNum(startEditor, reuseSame);

    // Extract selected content, preserving formatting.
    const selected = range.extractContents();

    const opening = document.createTextNode(`{{c${num}::`);
    const closing = document.createTextNode("}}");

    const fragment = document.createDocumentFragment();

    fragment.appendChild(opening);
    fragment.appendChild(selected);
    fragment.appendChild(closing);

    range.insertNode(fragment);

    // Place caret immediately after "{{cN::".
    const caret = document.createRange();
    caret.setStart(opening, opening.length);
    caret.collapse(true);

    sel.removeAllRanges();
    sel.addRange(caret);

    startEditor.focus();

    saveEditor(startEditor);

    return true;
  }

  // Save the HTML for one editor
  function saveEditor(editor) {
    const row = state.rows.find(
      r => r.id === editor.dataset.row
    );

    const fieldIdx = Number(editor.dataset.field);

    if (row && !Number.isNaN(fieldIdx)) {
      row.fields[fieldIdx] = editor.innerHTML;
      scheduleSave();
    }
  }

  // Calculate caret position in editor text.
  function getCaretTextOffset(editor, range) {
    const beforeCaret = document.createRange();

    beforeCaret.selectNodeContents(editor);
    beforeCaret.setEnd(range.startContainer, range.startOffset);

    return beforeCaret.toString().length;
  }

  // Place caret at a character offset in editor text.
  function setCaretTextOffset(editor, targetOffset) {
    const walker = document.createTreeWalker(
      editor,
      NodeFilter.SHOW_TEXT
    );

    let currentOffset = 0;
    let node;

    while ((node = walker.nextNode())) {
      const nextOffset = currentOffset + node.textContent.length;

      if (targetOffset <= nextOffset) {
        const range = document.createRange();

        range.setStart(
          node,
          Math.max(0, targetOffset - currentOffset)
        );

        range.collapse(true);

        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);

        editor.focus();
        return true;
      }

      currentOffset = nextOffset;
    }

    const range = document.createRange();

    range.selectNodeContents(editor);
    range.collapse(false);

    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);

    editor.focus();
    return true;
  }

  // Tab inside a cloze moves the caret after its closing "}}".
  function moveCaretOutsideCloze(editor) {
    const sel = window.getSelection();

    if (!sel || sel.rangeCount === 0 || !sel.isCollapsed) {
      return false;
    }

    const range = sel.getRangeAt(0);

    if (getEditor(range.startContainer) !== editor) {
      return false;
    }

    const text = editor.textContent || "";
    const caretOffset = getCaretTextOffset(editor, range);
    const beforeCaret = text.slice(0, caretOffset);

    // Find the most recent cloze opening before the caret.
    const openIndex = beforeCaret.lastIndexOf("{{c");

    if (openIndex === -1) return false;

    // Check whether a closing marker already occurred.
    const previousClose = beforeCaret.lastIndexOf("}}");

    if (previousClose > openIndex) return false;

    // Find the closing marker after the caret.
    const closeIndex = text.indexOf("}}", caretOffset);

    if (closeIndex === -1) return false;

    // Place caret immediately after the closing braces.
    return setCaretTextOffset(editor, closeIndex + 2);
  }

  // Keyboard handler for cloze creation and Tab navigation.
  document.addEventListener("keydown", e => {
    const isClozeShortcut =
      (e.ctrlKey || e.metaKey) &&
      e.shiftKey &&
      !e.altKey &&
      (e.code === "KeyC" || e.key?.toLowerCase() === "c");

    const isReuseShortcut =
      (e.ctrlKey || e.metaKey) &&
      e.altKey &&
      e.shiftKey &&
      (e.code === "KeyC" || e.key?.toLowerCase() === "c");

    const isAltFallback =
      e.altKey &&
      !e.ctrlKey &&
      !e.metaKey &&
      e.shiftKey &&
      (e.code === "KeyC" || e.key?.toLowerCase() === "c");

    // Ctrl/Cmd + Shift + C: create next numbered cloze.
    if (isClozeShortcut || isReuseShortcut || isAltFallback) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();

      const sel = window.getSelection();

      if (!sel || sel.rangeCount === 0 || sel.isCollapsed) {
        return;
      }

      const range = sel.getRangeAt(0);
      const startEditor = getEditor(range.startContainer);
      const endEditor = getEditor(range.endContainer);

      if (!startEditor || startEditor !== endEditor) {
        return;
      }

      retypeSelectionWithCloze(isReuseShortcut);
      return;
    }

    // Tab: if inside a cloze, jump outside its closing braces.
    if (
      e.key === "Tab" &&
      !e.shiftKey &&
      !e.ctrlKey &&
      !e.altKey &&
      !e.metaKey
    ) {
      const sel = window.getSelection();

      if (!sel || sel.rangeCount === 0) return;

      const editor = getEditor(sel.getRangeAt(0).startContainer);

      if (!editor) return;

      if (moveCaretOutsideCloze(editor)) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation();
      }
    }
  }, true);

  // Saving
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
      tags: $("tagInput").value,
      rows: state.rows,
      savedAt: new Date().toISOString()
    };
  }

  function loadLibrary() {
    try {
      const parsed = JSON.parse(
        localStorage.getItem(STORAGE_KEY) || '{"cards":[]}'
      );

      return {
        cards: Array.isArray(parsed.cards) ? parsed.cards : []
      };

    } catch {
      return { cards: [] };
    }
  }

  function saveAll() {
    try {
      const data = loadLibrary();
      const current = snapshot();

      if (state.editingId) {
        const index = data.cards.findIndex(
          c => c.id === state.editingId
        );

        if (index >= 0) {
          data.cards[index] = {
            ...data.cards[index],
            ...current,
            id: state.editingId
          };
        } else {
          data.cards.push({
            ...current,
            id: state.editingId
          });
        }

      } else if (
        state.rows.some(r =>
          r.fields.some(v => cleanText(v))
        )
      ) {
        state.editingId =
          crypto.randomUUID
            ? crypto.randomUUID()
            : String(Date.now());

        data.cards.push({
          ...current,
          id: state.editingId
        });
      }

      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));

      state.dirty = false;

      setStatus("Saved locally", true);
      renderTagTree(data);

      $("cardCount").textContent =
        `${data.cards.length} saved`;

    } catch (err) {
      setStatus("Save failed");
      notify("Could not save. Browser storage may be full.");
      console.error(err);
    }
  }

  // Tags
  function parseTags(value) {
    return value.split(",")
      .map(t => t.trim())
      .filter(Boolean);
  }

  function countChildren(nodes) {
    return Object.values(nodes).reduce(
      (n, node) =>
        n + node._cards.length + countChildren(node._children),
      0
    );
  }

  function renderTagTree(data = loadLibrary()) {
    const root = {};

    data.cards.forEach(card => {
      parseTags(card.tags || "").forEach(path => {
        let node = root;

        path.split("::")
          .map(s => s.trim())
          .filter(Boolean)
          .forEach(part => {
            node[part] ||= {
              _cards: [],
              _children: {}
            };

            node[part]._cards.push(card);
            node = node[part]._children;
          });
      });
    });

    const build = (nodes, prefix = "") =>
      Object.entries(nodes)
        .sort(([a], [b]) =>
          a.localeCompare(b, undefined, { numeric: true })
        )
        .map(([name, node]) => {
          const path = prefix
            ? `${prefix}::${name}`
            : name;

          const total =
            node._cards.length + countChildren(node._children);

          return `
            <div class="tag-node">
              <div class="tag-line ${
                state.selectedTag === path ? "active" : ""
              }" data-tag="${escapeHtml(path)}">
                <span class="caret">${
                  Object.keys(node._children).length ? "▾" : "•"
                }</span>
                <span class="tag-label">${escapeHtml(name)}</span>
                <span class="tag-count">${total}</span>
              </div>
              <div class="tag-children">
                ${build(node._children, path)}
              </div>
            </div>
          `;
        })
        .join("");

    $("tagTree").innerHTML = Object.keys(root).length
      ? build(root)
      : '<div class="empty-state">Tags you save will appear here.</div>';

    $("tagTree").querySelectorAll("[data-tag]").forEach(el => {
      el.addEventListener("click", () => showTag(el.dataset.tag));
    });

    $("cardCount").textContent = `${data.cards.length} saved`;
  }

  function showTag(path) {
    state.selectedTag = path;

    const data = loadLibrary();

    const matches = data.cards.filter(c =>
      parseTags(c.tags || "").some(
        t => t === path || t.startsWith(path + "::")
      )
    );

    renderTagTree(data);

    $("editorTitle").textContent = path;

    if (!matches.length) {
      notify("No saved cards under this tag.");
      return;
    }

    loadCard(matches[matches.length - 1]);

    notify(
      `${matches.length} card${
        matches.length === 1 ? "" : "s"
      } found · loaded most recent`
    );
  }

  function loadCard(card) {
    state.editingId = card.id;

    state.rows =
      Array.isArray(card.rows) && card.rows.length
        ? card.rows
        : [newRow()];

    [0, 1, 2].forEach(i => {
      $("name" + i).value =
        card.fields?.[i] ??
        ["Front", "Back", "Extra"][i];
    });

    $("tagInput").value = card.tags || "";

    $("editorTitle").textContent = "Saved card batch";

    renderRows();
  }

  function startNew() {
    if (state.dirty) saveAll();

    state.editingId = null;
    state.rows = [newRow()];

    $("editorTitle").textContent = "New batch";
    $("tagInput").value = "";

    renderRows();
    scheduleSave();
  }

  // CSV export
  function csvEscape(value, delimiter) {
    let s = String(value ?? "").replace(/\r\n/g, "\n");

    if (
      s.includes('"') ||
      s.includes("\n") ||
      s.includes(delimiter)
    ) {
      s = '"' + s.replace(/"/g, '""') + '"';
    }

    return s;
  }

  function exportCSV() {
    const names = getNames();
    const delimiter = $("delimiter").value;

    const rows = state.rows.filter(r =>
      r.fields.some(v => cleanText(v))
    );

    const active = names
      .map((name, i) => ({ name, index: i }))
      .filter(x =>
        x.name || rows.some(r => cleanText(r.fields[x.index]))
      );

    if (!active.length || !rows.length) {
      notify("Add card content before exporting.");
      return;
    }

    const lines = [
      active.map(x => csvEscape(x.name, delimiter)).join(delimiter)
    ];

    rows.forEach(row => {
      lines.push(
        active.map(x =>
          csvEscape(row.fields[x.index] || "", delimiter)
        ).join(delimiter)
      );
    });

    const blob = new Blob(
      ["\uFEFF" + lines.join("\r\n")],
      { type: "text/csv;charset=utf-8" }
    );

    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");

    a.href = url;
    a.download = "anki-cards.csv";
    a.click();

    setTimeout(() => URL.revokeObjectURL(url), 1000);

    notify(
      `Exported ${rows.length} card${
        rows.length === 1 ? "" : "s"
      }.`
    );
  }

  // Wire up interface controls.
  [0, 1, 2].forEach(i => {
    $("name" + i).addEventListener("input", () => {
      renderRows();
      scheduleSave();
    });
  });

  $("tagInput").addEventListener("input", scheduleSave);

  $("saveBtn").addEventListener("click", () => {
    saveAll();
    notify("Saved in this browser.");
  });

  $("newBtn").addEventListener("click", startNew);

  $("addRowBtn").addEventListener("click", () => addRow(true));
  $("addRowBottom").addEventListener("click", () => addRow(true));

  $("exportBtn").addEventListener("click", exportCSV);

  $("allCardsBtn").addEventListener("click", () => {
    state.selectedTag = null;

    renderTagTree();

    const d = loadLibrary();

    if (d.cards.length) {
      loadCard(d.cards[d.cards.length - 1]);
      $("editorTitle").textContent = "Most recent saved batch";
    } else {
      notify("No saved cards yet.");
    }
  });

  $("addTagBtn").addEventListener("click", () => {
    const tag = prompt(
      "Enter a hierarchical tag (example: MGH::01_Cardiology::01_ACLS):"
    );

    if (tag) {
      $("tagInput").value = $("tagInput").value
        ? $("tagInput").value + ", " + tag
        : tag;

      scheduleSave();
    }
  });

  window.addEventListener("scroll", maybeAppendRowOnScroll, {
    passive: true
  });

  window.addEventListener("beforeunload", () => {
    if (state.dirty) saveAll();
  });

  // Initialize application once.
  const saved = loadLibrary();

  renderTagTree(saved);

  $("cardCount").textContent =
    `${saved.cards.length} saved`;

  state.rows = [newRow()];

  renderRows();

  const latest = saved.cards[saved.cards.length - 1];

  if (latest) {
    loadCard(latest);
    $("editorTitle").textContent = "Continue editing";
    setStatus("Saved locally", true);
  }

})();
