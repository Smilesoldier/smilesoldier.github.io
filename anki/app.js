(() => {
  const STORAGE_KEY = "anki-batch-builder-v1";
  const $ = (id) => document.getElementById(id);
  const state = { rows: [], selectedTag: null, editingId: null, clozeCounter: 1, clozeOpen: null, dirty: false };
  let saveTimer, toastTimer;

  const escapeHtml = (s) => String(s).replace(/[&<>"']/g, c => ({'&':'&','<':'<','>':'>','"':'"',"'":'''}[c]));
  const cleanText = (s) => (s || "").trim();
  function notify(message) {
    const el = $("toast"); el.textContent = message; el.classList.add("show");
    clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove("show"), 2200);
  }
  function setStatus(message, saved=false) {
    $("saveStatus").textContent = message;
    $("saveStatus").style.color = saved ? "#39856a" : "#a07835";
  }
  function getNames() { return [0,1,2].map(i => cleanText($("name"+i).value)); }
  function newRow(fields=["","",""]) { return { id: crypto.randomUUID ? crypto.randomUUID() : String(Date.now()+Math.random()), fields }; }
  function makeEditor(value="", placeholder="Type, paste, or drop content…") {
    const el = document.createElement("div");
    el.className = "editable"; el.contentEditable = "true"; el.spellcheck = true;
    el.dataset.placeholder = placeholder; el.setAttribute("role","textbox"); el.setAttribute("aria-multiline","true");
    el.innerHTML = value || ""; return el;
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
        editor.addEventListener("input", () => { row.fields[fieldIndex] = editor.innerHTML; scheduleSave(); });
        editor.addEventListener("paste", handlePaste);
        editor.addEventListener("keydown", handleEditorKeys);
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
  // Infinite-feeling entry: reaching the bottom of the page adds one more
  // blank card row. The threshold is smaller than a row's usual height so
  // adding a row does not immediately trigger another one.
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
    if (!hasImage) return; // Keep the browser's rich-text paste behavior for text.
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
  let activeEditor = null;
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
  function insertText(text) { if (!activeEditor) return; document.execCommand("insertText", false, text); updateActiveEditor(); }
  function handleEditorKeys(e) {
    if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "c") {
      e.preventDefault();
      if (state.clozeOpen !== null) {
        // Both cloze shortcuts close an open cloze when pressed again.
        insertText("}}"); state.clozeOpen = null;
      } else if (e.altKey) {
        // Reuse the most recently allocated number; repeated use toggles
        // between opening and closing the same-number cloze.
        const number = Math.max(1, state.clozeCounter - 1);
        insertText(`{{c${number}::`);
        state.clozeOpen = number;
      } else {
        const number = state.clozeCounter++;
        insertText(`{{c${number}::`); state.clozeOpen = number;
      }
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
  // Restore the latest working batch, if one exists.
  const latest=saved.cards[saved.cards.length-1];
  if(latest){loadCard(latest);$("editorTitle").textContent="Continue editing";setStatus("Saved locally",true);}

// === BEGIN ANKI-STYLE CLOZE MIMIC (CONTAINED) ===
(() => {
  const host = $("rows");
  if (!host || host.dataset.ankiClozeMimic) return;
  host.dataset.ankiClozeMimic = "1";

  let lastRange = null;
  let lastEditor = null;

  function getFieldClozeNumbers(editor) {
    const text = editor?.textContent || "";
    const nums = [...text.matchAll(/\{\{c(\d+)::/g)].map((m) => Number(m[1]));
    return nums.length ? nums : [];
  }

  function nextClozeNumber(editor, reuseSame) {
    const nums = getFieldClozeNumbers(editor);
    const maxExisting = nums.length ? Math.max(...nums) : 0;
    const base = Math.max(maxExisting, (state.clozeCounter || 1) - 1);
    const chosen = reuseSame ? Math.max(1, base) : Math.max(1, maxExisting + 1);
    state.clozeCounter = chosen + 1;
    return chosen;
  }

  function resolveEditor(node) {
    if (!node) return null;
    const el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    const ed = el?.closest?.(".editable");
    return ed && host.contains(ed) ? ed : null;
  }

  function saveSelection() {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    const ed = resolveEditor(range.commonAncestorContainer) || resolveEditor(sel.anchorNode);
    if (!ed) return;
    lastEditor = ed;
    lastRange = range.cloneRange();
  }

  document.addEventListener("selectionchange", saveSelection, true);

  function applyAnkiCloze(reuseSame = false) {
    const sel = window.getSelection();
    const liveRange = sel && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
    const editor =
      (liveRange && (resolveEditor(liveRange.commonAncestorContainer) || resolveEditor(sel.anchorNode))) ||
      (lastEditor?.isConnected ? lastEditor : null) ||
      resolveEditor(document.activeElement);

    if (!editor) return false;
    const range =
      liveRange && editor.contains(liveRange.commonAncestorContainer)
        ? liveRange
        : lastRange && editor.contains(lastRange.commonAncestorContainer)
          ? lastRange
          : null;

    const num = nextClozeNumber(editor, reuseSame);
    const open = `{{c${num}::`;
    const close = "}}";

    // Collapsed caret: mimic Anki's open/close insertion without wiping anything.
    if (!range || range.collapsed) {
      const targetRange = range || document.createRange();
      if (!range) {
        targetRange.selectNodeContents(editor);
        targetRange.collapse(false);
      }
      const token = document.createTextNode(state.clozeOpen ? close : open);
      targetRange.insertNode(token);
      state.clozeOpen = state.clozeOpen ? null : num;

      const caret = document.createRange();
      caret.setStartAfter(token);
      caret.collapse(true);
      sel?.removeAllRanges?.();
      sel?.addRange?.(caret);
    } else {
      // Non-collapsed selection: wrap inner content via a DocumentFragment splice.
      const openNode = document.createTextNode(open);
      const closeNode = document.createTextNode(close);
      const extracted = range.extractContents();
      const frag = document.createDocumentFragment();
      frag.append(openNode, extracted, closeNode);
      range.insertNode(frag);
      state.clozeOpen = null;

      const caret = document.createRange();
      caret.setStartAfter(closeNode);
      caret.collapse(true);
      sel?.removeAllRanges?.();
      sel?.addRange?.(caret);
    }

    // Single sync back to state.rows (no renderRows() wipe).
    const row = state.rows.find((r) => r.id === editor.dataset.row);
    const fieldIdx = Number(editor.dataset.field);
    if (row && !Number.isNaN(fieldIdx)) {
      row.fields[fieldIdx] = editor.innerHTML;
      scheduleSave();
    }
    return true;
  }

  // Optional toolbar buttons if present in your HTML.
  $("clozeBtn")?.addEventListener("click", () => applyAnkiCloze(false));
  $("clozeSameBtn")?.addEventListener("click", () => applyAnkiCloze(true));

  // Shortcut routing: Alt+Shift+C (fallback) and Ctrl/Cmd+Shift+C.
  window.addEventListener(
    "keydown",
    (e) => {
      const isC = e.code === "KeyC" || e.key?.toLowerCase() === "c";
      if (!isC || !e.shiftKey) return;
      const isPrimary = (e.ctrlKey || e.metaKey) && !e.altKey;
      const isSamePrimary = (e.ctrlKey || e.metaKey) && e.altKey;
      const isFallback = e.altKey && !e.ctrlKey && !e.metaKey;
      if (!isPrimary && !isSamePrimary && !isFallback) return;

      const ed = resolveEditor(document.activeElement) || (lastEditor?.isConnected ? lastEditor : null);
      if (!ed) return;

      e.preventDefault();
      e.stopImmediatePropagation();
      applyAnkiCloze(isSamePrimary);
    },
    true
  );

  window.__ankiClozeMimic = applyAnkiCloze;
})();
// === END ANKI-STYLE CLOZE MIMIC (CONTAINED) ===
})();
