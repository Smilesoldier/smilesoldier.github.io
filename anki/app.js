(() => {
  const STORAGE_KEY = "anki-batch-builder-v1";
  const $ = (id) => document.getElementById(id);
  const state = { rows: [], selectedTag: null, editingId: null, clozeCounter: 1, clozeOpen: null, dirty: false };
  let saveTimer, toastTimer;
  let activeEditor = null;

  const SLASH_COMMANDS = {
    "/b": { cmd: "bold", tag: "strong", label: "Bold" },
    "/i": { cmd: "italic", tag: "em", label: "Italic" },
    "/u": { cmd: "underline", tag: "u", label: "Underline" },
  };

  const escapeHtml = (s) => String(s).replace(/[&<>"']/g, c => ({'&':'&','<':'<','>':'>','"':'"',"'":'''}[c]));
  const cleanText = (s) => (s || "").trim();
  function notify(message) {
    const el = $("toast"); if (!el) return;
    el.textContent = message; el.classList.add("show");
    clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove("show"), 2200);
  }
  function setStatus(message, saved=false) {
    const el = $("saveStatus"); if (!el) return;
    el.textContent = message;
    el.style.color = saved ? "#39856a" : "#a07835";
  }
  function getNames() { return [0,1,2].map(i => cleanText($("name"+i).value)); }
  function newRow(fields=["","",""]) { return { id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()+Math.random()), fields }; }
  function makeEditor(value="", placeholder="Type, paste, or drop content…") {
    const el = document.createElement("div");
    el.className = "editable"; el.contentEditable = "true"; el.spellcheck = true;
    el.dataset.placeholder = placeholder; el.setAttribute("role","textbox"); el.setAttribute("aria-multiline","true");
    el.innerHTML = value || ""; return el;
  }

  function findSlashMatchInEditor(editor) {
    const sel = window.getSelection();
    if (!sel || !sel.rangeCount || !sel.isCollapsed) return null;
    const range = sel.getRangeAt(0);
    if (!editor.contains(range.startContainer)) return null;

    // Walk backwards inside the editor to get text immediately before the caret.
    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    const textNodes = [];
    let n;
    while ((n = walker.nextNode())) textNodes.push(n);

    const container = range.startContainer;
    const offset = range.startOffset;
    let combined = "";
    const segments = [];

    for (const node of textNodes) {
      if (node === container) {
        const part = node.textContent.slice(0, offset);
        segments.push({ node, start: 0, end: offset, text: part });
        combined += part;
        break;
      }
      segments.push({ node, start: 0, end: node.textContent.length, text: node.textContent });
      combined += node.textContent;
    }

    // Matches "/b", "/i", or "/u" at start or after whitespace, optionally followed by a trailing space/newline.
    const match = combined.match(/(?:^|[\s\u00a0])(\/[biu])([\s\u00a0\n]?)$/i);
    if (!match) return null;

    const token = match[1].toLowerCase();
    const spec = SLASH_COMMANDS[token];
    if (!spec) return null;

    const trailing = match[2] || "";
    const matchStartInCombined = combined.length - match[0].length + (match[0].startsWith(match[1]) ? 0 : 1);
    const matchEndInCombined = combined.length;

    let cursor = 0;
    const deleteRange = document.createRange();
    let started = false;

    for (const seg of segments) {
      const segEnd = cursor + seg.text.length;
      if (!started && matchStartInCombined >= cursor && matchStartInCombined <= segEnd) {
        deleteRange.setStart(seg.node, Math.max(0, matchStartInCombined - cursor));
        started = true;
      }
      if (started && matchEndInCombined >= cursor && matchEndInCombined <= segEnd) {
        deleteRange.setEnd(seg.node, Math.max(0, matchEndInCombined - cursor));
        break;
      }
      cursor = segEnd;
    }

    if (!started) return null;
    return { sel, deleteRange, spec, trailing };
  }

  function applySlashToggle(editor, row, fieldIndex) {
    const found = findSlashMatchInEditor(editor);
    if (!found) return false;

    const { sel, deleteRange, spec, trailing } = found;
    deleteRange.deleteContents();

    const caretRange = deleteRange.cloneRange();
    caretRange.collapse(true);
    sel.removeAllRanges();
    sel.addRange(caretRange);

    const beforeHtml = editor.innerHTML;
    document.execCommand(spec.cmd, false, null);

    // Fallback if execCommand did not toggle formatting at a collapsed caret.
    if (editor.innerHTML === beforeHtml) {
      const el = document.createElement(spec.tag);
      const zwsp = document.createTextNode("\u200b");
      el.appendChild(zwsp);
      caretRange.insertNode(el);
      const after = document.createRange();
      after.setStart(zwsp, 1);
      after.collapse(true);
      sel.removeAllRanges();
      sel.addRange(after);
    }

    if (trailing === " " || trailing === "\u00a0") {
      document.execCommand("insertText", false, " ");
    }

    row.fields[fieldIndex] = editor.innerHTML;
    scheduleSave();
    const active = document.queryCommandState(spec.cmd);
    notify(`${spec.label} ${active ? "on" : "off"}`);
    return true;
  }

  function renderRows() {
    const host = $("rows"); host.innerHTML = "";
    if (!state.rows.length) { host.innerHTML = '<div class="empty-state">No cards in this batch. Add a row to begin.</div>'; }
    state.rows.forEach((row, index) => {
      const line = document.createElement("div"); line.className = "card-row"; line.dataset.id = row.id;
      row.fields.forEach((html, fieldIndex) => {
        const wrap = document.createElement("div"); wrap.className = "field-wrap";
        const editor = makeEditor(html, `Card ${index+1} · ${getNames()[fieldIndex] || "Unnamed field"}`);
        editor.dataset.row = row.id; editor.dataset.field = fieldIndex;
        editor.addEventListener("focus", () => { activeEditor = editor; });
        editor.addEventListener("input", (e) => {
          row.fields[fieldIndex] = editor.innerHTML;
          if (e.inputType === "insertText" && /[\s\u00a0]$/.test(editor.textContent || "")) {
            applySlashToggle(editor, row, fieldIndex);
          } else if (e.inputType === "insertParagraph" || e.inputType === "insertLineBreak") {
            applySlashToggle(editor, row, fieldIndex);
          }
          scheduleSave();
        });
        editor.addEventListener("paste", handlePaste);
        editor.addEventListener("keydown", (e) => {
          if ((e.key === " " || e.key === "Enter") && !e.ctrlKey && !e.metaKey && !e.altKey) {
            if (applySlashToggle(editor, row, fieldIndex)) {
              e.preventDefault();
              return;
            }
          }
          handleEditorKeys(e);
        });
        wrap.appendChild(editor); line.appendChild(wrap);
      });
      const del = document.createElement("button"); del.className = "row-delete"; del.type = "button"; del.title = "Delete card"; del.setAttribute("aria-label","Delete card"); del.textContent = "×";
      del.addEventListener("click", () => { state.rows = state.rows.filter(r => r.id !== row.id); renderRows(); scheduleSave(); });
      line.appendChild(del); host.appendChild(line);
    });
    $("rowCount").textContent = `${state.rows.length} card${state.rows.length===1?"":"s"} in batch`;
    $("columnHeadings").innerHTML = getNames().map(n => `<div>${escapeHtml(n || "Unnamed field")}</div>`).join("") + "<div></div>";
  }
  function addRow(focus=true) {
    state.rows.push(newRow()); renderRows(); scheduleSave();
    if (focus) {
      const editors = $("rows").querySelectorAll(".editable");
      editors[editors.length-3]?.focus();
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
  window.addEventListener("scroll", maybeAppendRowOnScroll, {passive:true});
  function handlePaste(e) {
    const items = [...(e.clipboardData?.items || [])];
    const hasImage = items.some(item => item.type.startsWith("image/"));
    if (!hasImage) return;
    e.preventDefault();
    for (const item of items) {
      if (item.type.startsWith("image/")) {
        const file = item.getAsFile(); if (!file) continue;
        const reader = new FileReader();
        reader.onload = () => {
          const img = document.createElement("img"); img.src = reader.result; img.alt = file.name || "Pasted image";
          insertNodeAtCursor(img); updateActiveEditor();
        };
        reader.readAsDataURL(file);
      }
    }
    const text = e.clipboardData.getData("text/html") || e.clipboardData.getData("text/plain");
    if (text && !hasImage) document.execCommand("insertHTML", false, text);
  }
  document.addEventListener("focusin", e => { if (e.target.classList?.contains("editable")) activeEditor = e.target; });
  function insertNodeAtCursor(node) {
    const sel = window.getSelection();
    if (sel && sel.rangeCount) { const range = sel.getRangeAt(0); range.deleteContents(); range.insertNode(node); range.setStartAfter(node); range.collapse(true); sel.removeAllRanges(); sel.addRange(range); }
    else activeEditor?.appendChild(node);
  }
  function updateActiveEditor() {
    if (!activeEditor) return;
    const row = state.rows.find(r => r.id === activeEditor.dataset.row);
    if (row) row.fields[Number(activeEditor.dataset.field)] = activeEditor.innerHTML;
    scheduleSave();
  }
  function insertTextAtRange(sel, range, text) {
    range.deleteContents();
    const node = document.createTextNode(text);
    range.insertNode(node);
    const after = document.createRange();
    after.setStartAfter(node);
    after.collapse(true);
    sel.removeAllRanges();
    sel.addRange(after);
  }
  function insertText(text) {
    const editor = activeEditor;
    if (!editor) return;
    editor.focus();
    const sel = window.getSelection();
    if (sel && sel.rangeCount && editor.contains(sel.getRangeAt(0).commonAncestorContainer)) {
      insertTextAtRange(sel, sel.getRangeAt(0), text);
    } else {
      const node = document.createTextNode(text);
      editor.appendChild(node);
    }
    updateActiveEditor();
  }

  function getSelectionInEditor(editor) {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
    const range = sel.getRangeAt(0);
    if (!editor.contains(range.commonAncestorContainer)) return null;
    if (!sel.toString().length) return null;
    return { sel, range };
  }

  function handleEditorKeys(e) {
    const isClozeShortcut =
      e.ctrlKey && !e.metaKey && e.shiftKey &&
      (e.key?.toLowerCase() === "c" || e.code === "KeyC");
    if (!isClozeShortcut) return;

    e.preventDefault();
    const editor = e.currentTarget;
    activeEditor = editor;
    const row = state.rows.find(r => r.id === editor.dataset.row);
    const fieldIndex = Number(editor.dataset.field);
    const selection = getSelectionInEditor(editor);

    if (selection) {
      // Highlighted text is preserved by extracting the DOM fragment and wrapping it.
      const number = e.altKey ? Math.max(1, state.clozeCounter - 1) : state.clozeCounter++;
      const { sel, range } = selection;
      const fragment = range.extractContents();
      const openNode = document.createTextNode(`{{c${number}::`);
      const closeNode = document.createTextNode("}}");
      range.insertNode(closeNode);
      range.insertNode(fragment);
      range.insertNode(openNode);

      const after = document.createRange();
      after.setStartAfter(closeNode);
      after.collapse(true);
      sel.removeAllRanges();
      sel.addRange(after);

      state.clozeOpen = null;
      if (row) row.fields[fieldIndex] = editor.innerHTML;
      scheduleSave();
      return;
    }

    // No highlighted text: close if a cloze is currently open; otherwise open a new one.
    if (state.clozeOpen !== null) {
      insertText("}}");
      state.clozeOpen = null;
    } else {
      const number = e.altKey ? Math.max(1, state.clozeCounter - 1) : state.clozeCounter++;
      insertText(`{{c${number}::`);
      state.clozeOpen = number;
    }
  }

  function scheduleSave() { state.dirty = true; setStatus("Unsaved changes"); clearTimeout(saveTimer); saveTimer = setTimeout(saveAll, 700); }
  function snapshot() {
    return { version:1, fields:getNames(), tags:$("tagInput").value, rows:state.rows, savedAt:new Date().toISOString() };
  }
  function saveAll() {
    try {
      const data = loadLibrary(); const current = snapshot();
      if (state.editingId) {
        const i = data.cards.findIndex(c => c.id === state.editingId);
        if (i >= 0) data.cards[i] = {...data.cards[i], ...current, id:state.editingId};
        else data.cards.push({...current,id:state.editingId});
      } else if (state.rows.some(r => r.fields.some(v => cleanText(v)))) {
        state.editingId = crypto.randomUUID ? crypto.randomUUID() : String(Date.now());
        data.cards.push({...current,id:state.editingId});
      }
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
      state.dirty = false; setStatus("Saved locally", true); renderTagTree(data);
      $("cardCount").textContent = `${data.cards.length} saved`;
    } catch (err) { setStatus("Save failed"); notify("Could not save. Browser storage may be full."); console.error(err); }
  }
  function loadLibrary() {
    try { const parsed = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{"cards":[]}'); return {cards:Array.isArray(parsed.cards)?parsed.cards:[]}; }
    catch { return {cards:[]}; }
  }
  function parseTags(value) { return value.split(",").map(t=>t.trim()).filter(Boolean); }
  function renderTagTree(data=loadLibrary()) {
    const root = {};
    data.cards.forEach(card => parseTags(card.tags || "").forEach(path => {
      let node=root; path.split("::").map(s=>s.trim()).filter(Boolean).forEach(part => { node[part] ||= {_cards:[],_children:{}}; node[part]._cards.push(card); node=node[part]._children; });
    }));
    const build = (nodes, prefix="") => Object.entries(nodes).sort(([a],[b])=>a.localeCompare(b,undefined,{numeric:true})).map(([name,node]) => {
      const path=prefix?`${prefix}::${name}`:name, total=node._cards.length+countChildren(node._children);
      return `<div class="tag-node"><div class="tag-line ${state.selectedTag===path?"active":""}" data-tag="${escapeHtml(path)}"><span class="caret">${Object.keys(node._children).length?"▾":"•"}</span><span class="tag-label">${escapeHtml(name)}</span><span class="tag-count">${total}</span></div><div class="tag-children">${build(node._children,path)}</div></div>`;
    }).join("");
    $("tagTree").innerHTML = Object.keys(root).length ? build(root) : '<div class="empty-state">Tags you save will appear here.</div>';
    $("tagTree").querySelectorAll("[data-tag]").forEach(el=>el.addEventListener("click",()=>showTag(el.dataset.tag)));
    $("cardCount").textContent=`${data.cards.length} saved`;
  }
  function countChildren(nodes) { return Object.values(nodes).reduce((n,node)=>n+node._cards.length+countChildren(node._children),0); }
  function showTag(path) {
    state.selectedTag=path; const data=loadLibrary();
    const matches=data.cards.filter(c=>parseTags(c.tags||"").some(t=>t===path||t.startsWith(path+"::")));
    renderTagTree(data); $("editorTitle").textContent=path;
    if (!matches.length) { notify("No saved cards under this tag."); return; }
    const card=matches[matches.length-1]; loadCard(card); notify(`${matches.length} card${matches.length===1?"":"s"} found · loaded most recent`);
  }
  function loadCard(card) {
    state.editingId=card.id; state.rows=card.rows || [newRow()];
    [0,1,2].forEach(i=>$("name"+i).value=card.fields?.[i] ?? ["Front","Back","Extra"][i]);
    $("tagInput").value=card.tags||""; $("editorTitle").textContent="Saved card batch"; renderRows();
  }
  function startNew() {
    if (state.dirty) saveAll();
    state.editingId=null; state.rows=[newRow()]; state.clozeCounter=1; state.clozeOpen=null;
    $("editorTitle").textContent="New batch"; $("tagInput").value=""; renderRows(); scheduleSave();
  }
  function csvEscape(value, delimiter) {
    let s=String(value??"").replace(/\r\n/g,"\n");
    if (s.includes('"')||s.includes("\n")||s.includes(delimiter)) s='"'+s.replace(/"/g,'""')+'"';
    return s;
  }
  function exportCSV() {
    const names=getNames(), delimiter=$("delimiter").value;
    const rows=state.rows.filter(r=>r.fields.some(v=>cleanText(v)));
    const active=names.map((name,i)=>({name,index:i})).filter(x=>x.name || rows.some(r=>cleanText(r.fields[x.index])));
    if (!active.length || !rows.length) { notify("Add card content before exporting."); return; }
    const lines=[active.map(x=>csvEscape(x.name,delimiter)).join(delimiter)];
    rows.forEach(row=>lines.push(active.map(x=>csvEscape(row.fields[x.index]||"",delimiter)).join(delimiter)));
    const blob=new Blob(["\uFEFF"+lines.join("\r\n")],{type:"text/csv;charset=utf-8"});
    const url=URL.createObjectURL(blob), a=document.createElement("a"); a.href=url; a.download="anki-cards.csv"; a.click(); URL.revokeObjectURL(url);
    notify(`Exported ${rows.length} card${rows.length===1?"":"s"}.`);
  }
  [0,1,2].forEach(i=>$("name"+i).addEventListener("input",()=>{renderRows();scheduleSave();}));
  $("tagInput").addEventListener("input",scheduleSave);
  $("saveBtn").addEventListener("click",()=>{saveAll();notify("Saved in this browser.");});
  $("newBtn").addEventListener("click",startNew);
  $("addRowBtn").addEventListener("click",addRow); $("addRowBottom").addEventListener("click",addRow);
  $("exportBtn").addEventListener("click",exportCSV);
  $("allCardsBtn").addEventListener("click",()=>{state.selectedTag=null;renderTagTree();const d=loadLibrary();if(d.cards.length){loadCard(d.cards[d.cards.length-1]);$("editorTitle").textContent="Most recent saved batch";}else notify("No saved cards yet.");});
  $("addTagBtn").addEventListener("click",()=>{const tag=prompt("Enter a hierarchical tag (example: MGH::01_Cardiology::01_ACLS):");if(tag){$("tagInput").value=$("tagInput").value?$("tagInput").value+", "+tag:tag;scheduleSave();}});
  window.addEventListener("beforeunload",()=>{if(state.dirty)saveAll();});
  const saved=loadLibrary(); renderTagTree(saved); $("cardCount").textContent=`${saved.cards.length} saved`;
  state.rows=[newRow()]; renderRows();
  const latest=saved.cards[saved.cards.length-1];
  if(latest){loadCard(latest);$("editorTitle").textContent="Continue editing";setStatus("Saved locally",true);}
})();
