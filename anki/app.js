(() => {
  const STORAGE_KEY = "anki-batch-builder-v1";
  const $ = (id) => document.getElementById(id);
  const state = { rows: [], selectedTag: null, editingId: null, clozeCounter: 1, clozeOpen: null, dirty: false };
  let saveTimer, toastTimer;

  const escapeHtml = (s) => String(s).replace(/[&<>"']/g, c => ({'&':'&','<':'<','>':'>','"':'"',"'":'''}[c]));
  const cleanText = (s) => (s || "").trim();
  const stripHtml = (s) => String(s || "").replace(/<[^>]*>/g, " ").replace(/ /gi, " ");

  const SLASH_COMMANDS = {
    "/b": "bold",
    "/i": "italic",
    "/u": "underline",
  };

  function hasMarkdownSyntax(text) {
    return /(^|\n)\s{0,3}(#{1,6}\s|[-*+]\s|\d+\.\s|>\s|```)|(\*\*|__|~~|`|\$\$?.+?\$\$?|\[[^\]]+\]\([^)]+\))/m.test(text);
  }

  function sanitizeUrl(url) {
    const trimmed = String(url || "").trim();
    if (/^(https?:|mailto:|data:image\/)/i.test(trimmed)) return trimmed;
    return "#";
  }

  function domToPlainMarkdown(container) {
    const clone = container.cloneNode(true);
    clone.querySelectorAll("br").forEach((br) => br.replaceWith("\n"));
    clone.querySelectorAll("p, div, h1, h2, h3, h4, h5, h6, blockquote, pre, li").forEach((el, idx) => {
      if (el.tagName === "LI") {
        const prefix = el.parentElement?.tagName === "OL" ? "1. " : "- ";
        el.prepend(prefix);
        el.append("\n");
      } else if (idx > 0) {
        el.prepend("\n");
      }
    });
    clone.querySelectorAll("strong, b").forEach((el) => el.replaceWith(`**${el.textContent}**`));
    clone.querySelectorAll("em, i").forEach((el) => el.replaceWith(`*${el.textContent}*`));
    clone.querySelectorAll("del, s").forEach((el) => el.replaceWith(`~~${el.textContent}~~`));
    clone.querySelectorAll("code").forEach((el) => {
      if (el.parentElement?.tagName !== "PRE") el.replaceWith(`\`${el.textContent}\``);
    });
    return (clone.textContent || "").replace(/\u00a0/g, " ");
  }

  function markdownToHtml(input) {
    const raw = String(input || "").replace(/\r\n?/g, "\n").replace(/\u00a0/g, " ");
    if (!raw.trim()) return "";

    const clozes = [];
    let text = raw.replace(/\{\{c\d+::[\s\S]*?\}\}/g, (match) => {
      const token = `@@CLOZE_${clozes.length}@@`;
      clozes.push(match);
      return token;
    });

    const codeBlocks = [];
    text = text.replace(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g, (_, _lang, code) => {
      const token = `@@CODEBLOCK_${codeBlocks.length}@@`;
      codeBlocks.push(`<pre><code>${escapeHtml(code.replace(/\n$/, ""))}</code></pre>`);
      return token;
    });

    const inlineFormat = (line) => {
      const inlineCodes = [];
      let out = line.replace(/`([^`\n]+)`/g, (_, code) => {
        const token = `@@INLINECODE_${inlineCodes.length}@@`;
        inlineCodes.push(`<code>${escapeHtml(code)}</code>`);
        return token;
      });

      out = escapeHtml(out);
      out = out.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, href) => `<a href="${escapeHtml(sanitizeUrl(href))}" target="_blank" rel="noopener noreferrer">${label}</a>`);
      out = out.replace(/\*\*([\s\S]+?)\*\*/g, "<strong>$1</strong>");
      out = out.replace(/__([\s\S]+?)__/g, "<strong>$1</strong>");
      out = out.replace(/~~([\s\S]+?)~~/g, "<del>$1</del>");
      out = out.replace(/(^|[^\*])\*([^*\n]+)\*(?!\*)/g, "$1<em>$2</em>");
      out = out.replace(/(^|[^_])_([^_\n]+)_(?!_)/g, "$1<em>$2</em>");

      out = out.replace(/@@INLINECODE_(\d+)@@/g, (_, i) => inlineCodes[Number(i)] ?? "");
      return out;
    };

    const lines = text.split("\n");
    const blocks = [];
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];

      if (!line.trim()) {
        i++;
        continue;
      }

      const codeMatch = line.match(/^@@CODEBLOCK_(\d+)@@$/);
      if (codeMatch) {
        blocks.push(codeBlocks[Number(codeMatch[1])] ?? "");
        i++;
        continue;
      }

      const headingMatch = line.match(/^(#{1,6})\s+(.*)$/);
      if (headingMatch) {
        const level = headingMatch[1].length;
        blocks.push(`<h${level}>${inlineFormat(headingMatch[2])}</h${level}>`);
        i++;
        continue;
      }

      if (/^>\s?/.test(line)) {
        const quoteLines = [];
        while (i < lines.length && /^>\s?/.test(lines[i])) {
          quoteLines.push(lines[i].replace(/^>\s?/, ""));
          i++;
        }
        blocks.push(`<blockquote>${quoteLines.map(inlineFormat).join("<br>")}</blockquote>`);
        continue;
      }

      if (/^[-*+]\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^[-*+]\s+/.test(lines[i])) {
          items.push(`<li>${inlineFormat(lines[i].replace(/^[-*+]\s+/, ""))}</li>`);
          i++;
        }
        blocks.push(`<ul>${items.join("")}</ul>`);
        continue;
      }

      if (/^\d+\.\s+/.test(line)) {
        const items = [];
        while (i < lines.length && /^\d+\.\s+/.test(lines[i])) {
          items.push(`<li>${inlineFormat(lines[i].replace(/^\d+\.\s+/, ""))}</li>`);
          i++;
        }
        blocks.push(`<ol>${items.join("")}</ol>`);
        continue;
      }

      const paraLines = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !/^@@CODEBLOCK_\d+@@$/.test(lines[i]) &&
        !/^(#{1,6})\s+/.test(lines[i]) &&
        !/^>\s?/.test(lines[i]) &&
        !/^[-*+]\s+/.test(lines[i]) &&
        !/^\d+\.\s+/.test(lines[i])
      ) {
        paraLines.push(inlineFormat(lines[i]));
        i++;
      }
      blocks.push(`<p>${paraLines.join("<br>")}</p>`);
    }

    let html = blocks.join("");
    html = html.replace(/@@CLOZE_(\d+)@@/g, (_, i) => escapeHtml(clozes[Number(i)] ?? ""));
    return html;
  }

  function renderMarkdownIntoEditor(editor, row, fieldIndex, force = false) {
    const plain = domToPlainMarkdown(editor);
    if (!force && !hasMarkdownSyntax(plain)) return;
    const imgs = [...editor.querySelectorAll("img")].map((img) => img.outerHTML);
    let converted = markdownToHtml(plain);
    if (imgs.length) converted += imgs.join("");
    if (converted && converted !== editor.innerHTML) {
      editor.innerHTML = converted;
      row.fields[fieldIndex] = converted;
      scheduleSave();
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

    const cmdKey = match[1].toLowerCase();
    const command = SLASH_COMMANDS[cmdKey];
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
        editor.addEventListener("input", (e) => {
          if (e.inputType === "insertParagraph") {
            tryConsumeSlashCommand(editor, row, fieldIndex, "");
          }
          row.fields[fieldIndex] = editor.innerHTML;
          scheduleSave();
        });
        editor.addEventListener("focusout", () => {
          if (state.clozeOpen === null) renderMarkdownIntoEditor(editor, row, fieldIndex, false);
        });
        editor.addEventListener("paste", handlePaste);
        editor.addEventListener("keydown", (e) => {
          if (e.key === " " && !e.ctrlKey && !e.metaKey && !e.altKey) {
            if (tryConsumeSlashCommand(editor, row, fieldIndex, " ")) {
              e.preventDefault();
              return;
            }
          }
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "m") {
            e.preventDefault();
            const isRendered = /<(strong|em|del|code|pre|ul|ol|blockquote|h[1-6]|a)\b/i.test(editor.innerHTML);
            if (isRendered) {
              const raw = domToPlainMarkdown(editor);
              editor.textContent = raw;
              row.fields[fieldIndex] = editor.innerHTML;
              scheduleSave();
            } else {
              renderMarkdownIntoEditor(editor, row, fieldIndex, true);
            }
            return;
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
  let lastTouchY = null;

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
    const scrollable = scrollHeight > clientHeight + 1;
    return {
      scrollable,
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
  document.addEventListener("wheel", (e) => { if (e.deltaY > 0) tryAppendRow(e.target, true); }, { passive: true, capture: true });
  document.addEventListener("touchstart", (e) => { lastTouchY = e.touches?.[0]?.clientY ?? null; }, { passive: true, capture: true });
  document.addEventListener("touchmove", (e) => {
    const y = e.touches?.[0]?.clientY;
    if (lastTouchY !== null && typeof y === "number" && lastTouchY - y > 8) tryAppendRow(e.target, true);
    lastTouchY = y ?? null;
  }, { passive: true, capture: true });

  function handlePaste(e) {
    const items = [...(e.clipboardData?.items || [])];
    const hasImage = items.some(item => item.type.startsWith("image/"));
    if (hasImage) {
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
      return;
    }

    const plain = e.clipboardData?.getData("text/plain") || "";
    if (plain && hasMarkdownSyntax(plain)) {
      e.preventDefault();
      document.execCommand("insertHTML", false, markdownToHtml(plain));
      updateActiveEditor();
    }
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

  function getSelectedTextInEditor(editor) {
    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return null;
    const range = sel.getRangeAt(0);
    if (!editor.contains(range.commonAncestorContainer)) return null;
    const text = sel.toString();
    return text.trim().length > 0 ? { sel, range, text } : null;
  }

  function handleEditorKeys(e) {
    if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === "c") {
      e.preventDefault();
      const editor = e.currentTarget;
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
      } else if (state.rows.some(r => r.fields.some(v => cleanText(stripHtml(v))))) {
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
    const rows=state.rows.filter(r=>r.fields.some(v=>cleanText(stripHtml(v))));
    const active=names.map((name,i)=>({name,index:i})).filter(x=>x.name || rows.some(r=>cleanText(stripHtml(r.fields[x.index]))));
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
