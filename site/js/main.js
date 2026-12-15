// Navegação do site (início com a grade de ferramentas, tela de cada ferramenta) e o fluxo
// de cada ferramenta: escolher arquivos -> ajustar -> processar -> baixar.

import "./converter.js";
import { openPdfjs, parseRanges, renderPage } from "./pdftools.js";
import { loadImage } from "./readers/image.js";
import { CATEGORIES, TOOLS, formatSize, nextTools, toolById } from "./tools.js";

const $ = (sel, el = document) => el.querySelector(sel);
const el = (tag, props = {}, ...kids) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids.filter((k) => k != null));
  return node;
};

/* Ícones ----------------------------------------------------------------------------------------- */

const SVG = {
  merge: '<path d="M8 3H5a2 2 0 0 0-2 2v3"/><path d="M16 3h3a2 2 0 0 1 2 2v3"/><path d="M12 21V11"/><path d="m8 7 4 4 4-4"/><path d="M3 12v0"/><rect x="6" y="15" width="12" height="6" rx="1"/>',
  split: '<path d="M16 3h5v5"/><path d="M8 3H3v5"/><path d="M12 22v-8.3a4 4 0 0 0-1.17-2.87L3 3"/><path d="m15 9 6-6"/>',
  trash: '<path d="M3 6h18"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M10 11v6"/><path d="M14 11v6"/>',
  extract: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6"/><path d="M8 15h7"/><path d="m12 12 3 3-3 3"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>',
  compress: '<path d="M4 14h6v6"/><path d="M20 10h-6V4"/><path d="m14 10 7-7"/><path d="m3 21 7-7"/>',
  scan: '<path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/><path d="M7 8h10"/><path d="M7 12h10"/><path d="M7 16h6"/>',
  rotate: '<path d="M21 12a9 9 0 1 1-3-6.7L21 8"/><path d="M21 3v5h-5"/>',
  number: '<path d="M4 9h16"/><path d="M4 15h16"/><path d="M10 3 8 21"/><path d="m16 3-2 18"/>',
  stamp: '<path d="M12 2.7 6.3 8.4a8 8 0 1 0 11.4 0z"/>',
  sign: '<path d="M3 17c3-1 4-9 6-9s1 8 3 8 2-4 4-4 1 3 5 3"/><path d="M3 21h18"/>',
  image: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21"/>',
  resize: '<path d="M15 3h6v6"/><path d="M9 21H3v-6"/><path d="m21 3-7 7"/><path d="m3 21 7-7"/>',
  convert: '<path d="m16 3 4 4-4 4"/><path d="M20 7H4"/><path d="m8 21-4-4 4-4"/><path d="M4 17h16"/>',
};
const LETTERS = { word: "W", sheet: "X", slides: "P", web: "</>", md: "M↓", text: "T" };

function iconNode(tool, cls = "icon") {
  const node = el("div", { className: cls });
  node.style.setProperty("--c", `var(--c-${tool.cat})`);
  if (SVG[tool.icon]) node.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${SVG[tool.icon]}</svg>`;
  else node.textContent = LETTERS[tool.icon] || "•";
  return node;
}

/* Início ----------------------------------------------------------------------------------------- */

let filter = "todas";
const norm = (t) => t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
function matches(t, q) {
  if (!q) return true;
  const hay = norm(`${t.title} ${t.desc} ${t.id} ${t.accept || ""} ${CATEGORIES.find((c) => c.id === t.cat)?.label || ""}`);
  return norm(q).split(/\s+/).filter(Boolean).every((w) => hay.includes(w));
}
function renderHome() {
  const q = $("#search").value.trim();
  const found = TOOLS.filter((t) => matches(t, q));
  const chips = $("#chips");
  chips.replaceChildren(...[{ id: "todas", label: "Todas" }, ...CATEGORIES].map((c) => {
    const n = c.id === "todas" ? found.length : found.filter((t) => t.cat === c.id).length;
    const b = el("button", { className: "chip", type: "button" }, c.label + " ", el("small", { textContent: String(n) }));
    b.setAttribute("aria-pressed", String(filter === c.id));
    b.onclick = () => { filter = c.id; renderHome(); };
    return b;
  }));
  const list = found.filter((t) => filter === "todas" || t.cat === filter);
  $("#tool-grid").replaceChildren(...list.map((t) =>
    el("a", { className: "tool-card", href: `#/${t.id}` }, iconNode(t), el("span", { className: "cmd", textContent: `$ ${t.id}` }),
      el("h3", { textContent: t.title }), el("p", { textContent: t.desc }))));
  $("#no-tools").hidden = list.length > 0;
}
$("#search").addEventListener("input", () => renderHome());
$("#search").addEventListener("keydown", (e) => {
  if (e.key === "Enter") { const first = $("#tool-grid a"); if (first) location.hash = first.getAttribute("href"); }
});

/* Registro (log) de terminal enquanto processa --------------------------------------------- */

const log = {
  start(title) {
    $("#busy-title").textContent = title;
    $("#busy-log").replaceChildren();
    this.lastKey = null;
  },
  line(msg) {
    if (!msg) return;
    const box = $("#busy-log");
    const key = msg.replace(/\d+%?/g, "#");
    const prev = box.lastElementChild;
    if (prev && key === this.lastKey) { prev.querySelector(".t").textContent = msg; return; } // só o número mudou: atualiza a linha
    if (prev) { prev.querySelector(".big-spinner")?.remove(); prev.prepend(el("span", { className: "ok", textContent: "✓ " })); }
    this.lastKey = key;
    box.append(el("div", {}, el("span", { className: "big-spinner" }), el("span", { className: "t", textContent: msg })));
    box.scrollTop = box.scrollHeight;
  },
};

/* Estado da ferramenta aberta ------------------------------------------------------------------- */

const state = { tool: null, files: [], pages: [], opts: {}, result: null, handoff: null, sign: null };

function resetTool() {
  for (const f of state.files) f.pdf?.destroy();
  if (state.result?.url) URL.revokeObjectURL(state.result.url);
  thumbCache.clear(); thumbQueue.length = 0;
  Object.assign(state, { files: [], pages: [], opts: {}, result: null, sign: null });
}

function stage(name) {
  for (const s of ["upload", "work", "busy", "done"]) $(`#stage-${s}`).hidden = s !== name;
  if (name !== "work" && name !== "upload") $("#toast").hidden = true;
  $("#tool-error").hidden = true;
}

function toast(msg) {
  const t = $("#toast");
  t.textContent = msg; t.hidden = !msg;
  clearTimeout(toast.timer);
  if (msg) toast.timer = setTimeout(() => (t.hidden = true), 8000);
}

function showError(err) {
  console.warn(err);
  const box = $("#tool-error");
  $("span", box).textContent = err?.message || String(err);
  box.hidden = false;
}

const kindLabel = (accept) => accept === ".pdf" ? "PDF" : /\.jpg/.test(accept) && !/\.pdf/.test(accept) ? "imagens" : null;

function openTool(tool) {
  resetTool();
  state.tool = tool;
  document.title = `${tool.title} · md-converter`;
  $("#tool-icon").replaceWith(Object.assign(iconNode(tool, "icon big"), { id: "tool-icon" }));
  $("#tool-title").textContent = tool.title;
  $("#tool-path").textContent = `~/ferramentas/${tool.id}`;
  $("#tool-desc").textContent = tool.desc;
  const kind = kindLabel(tool.accept);
  $("#pick-btn").textContent = tool.multiple
    ? `Selecionar ${kind === "PDF" ? "arquivos PDF" : kind || "arquivos"}`
    : `Selecionar ${kind === "PDF" ? "arquivo PDF" : "arquivo"}`;
  $("#pick-hint").textContent = `ou arraste ${tool.multiple ? "os arquivos" : "o arquivo"} para cá`;
  $("#pick-accepts").textContent = `aceita: ${acceptLabel(tool.accept).toLowerCase()}`;
  const picker = $("#tool-picker");
  picker.accept = tool.accept; picker.multiple = !!tool.multiple; picker.value = "";
  for (const o of tool.options || []) state.opts[o.id] = o.default;
  stage("upload");
  if (state.handoff) {
    const file = state.handoff; state.handoff = null;
    addFiles([file]);
  }
}

function acceptLabel(accept) {
  const exts = [...new Set(accept.split(",").map((e) => e.replace(".", "").toUpperCase()).filter((e) => !["JFIF", "JPEG", "HTM", "XHTML", "DOCM", "XLSM", "MARKDOWN"].includes(e)))];
  return exts.length > 7 ? exts.slice(0, 7).join(", ") + "…" : exts.join(", ");
}

/* Receber arquivos ------------------------------------------------------------------------------- */

const extOf = (name) => (name.includes(".") ? name.split(".").pop().toLowerCase() : "");

function accepts(tool, file) {
  const ext = "." + extOf(file.name);
  return tool.accept.split(",").includes(ext);
}

async function addFiles(list) {
  const tool = state.tool;
  if (!tool || tool.custom) return;
  let files = Array.from(list || []);
  if (!files.length) {
    toast("Nenhum arquivo recebido. Se você arrastou de um site, e-mail ou WhatsApp, salve o arquivo no computador antes.");
    return;
  }
  const wrong = files.filter((f) => !accepts(tool, f));
  files = files.filter((f) => accepts(tool, f));
  if (wrong.length) toast(`${wrong.map((f) => f.name).join(", ")}: esta ferramenta aceita ${acceptLabel(tool.accept)}.`);
  else toast("");
  if (!files.length) return;
  if (!tool.multiple) { resetFilesOnly(); files = files.slice(0, 1); }

  stage("busy");
  log.start("abrindo arquivos…");
  try {
    for (const file of files) {
      log.line(`abrindo ${file.name}`);
      state.files.push(await prepare(file));
    }
  } catch (err) {
    stage(state.files.length ? "work" : "upload");
    if (state.files.length) renderWork();
    showError(err);
    return;
  }
  rebuildPages();
  stage("work");
  renderWork();
}

function resetFilesOnly() {
  for (const f of state.files) f.pdf?.destroy();
  thumbCache.clear();
  state.files = []; state.pages = []; state.sign = null;
}

async function prepare(file) {
  const entry = { file, id: crypto.randomUUID?.() || String(Math.random()) };
  const ext = extOf(file.name);
  if (ext === "pdf") {
    entry.buffer = await file.arrayBuffer();
    try {
      entry.pdf = await openPdfjs(entry.buffer);
    } catch (err) {
      throw new Error(`${file.name}: ${err.message}`);
    }
    entry.pageCount = entry.pdf.numPages;
  } else if (/^(jpe?g|jfif|png|webp|gif|bmp|svg|avif|heic|heif|tiff?)$/.test(ext)) {
    try {
      Object.assign(entry, await loadImage(file));
    } catch (err) {
      throw new Error(`${file.name}: ${err.message}`);
    }
  }
  return entry;
}

/** Lista de páginas (para as ferramentas que mostram as páginas). Mantém o que já foi ajustado. */
function rebuildPages() {
  if (state.tool.workspace !== "pages") return;
  const known = new Set(state.pages.map((p) => p.fileId));
  state.files.forEach((f) => {
    if (known.has(f.id)) return;
    for (let index = 0; index < f.pageCount; index++) state.pages.push({ fileId: f.id, index, rotation: 0, selected: false, deleted: false });
  });
  state.pages = state.pages.filter((p) => state.files.some((f) => f.id === p.fileId));
}

/* Miniaturas (desenhadas só quando aparecem na tela) -------------------------------------------- */

const thumbQueue = [];
let thumbBusy = false;
const observer = new IntersectionObserver((items) => {
  for (const it of items) {
    if (!it.isIntersecting) continue;
    observer.unobserve(it.target);
    thumbQueue.push(it.target);
  }
  drainThumbs();
}, { rootMargin: "300px" });

async function drainThumbs() {
  if (thumbBusy) return;
  thumbBusy = true;
  while (thumbQueue.length) {
    const box = thumbQueue.shift();
    const job = box._job;
    if (!job || !box.isConnected) continue;
    try {
      job.canvas ??= await renderPage(job.pdf, job.page, { width: 220 });
      box.replaceChildren(job.canvas);
      applyRotation(box, job.rotation?.() || 0);
    } catch { box.replaceChildren(el("div", { className: "ext", textContent: "?" })); }
  }
  thumbBusy = false;
}

const thumbCache = new Map(); // "fileId:página" -> job (guarda o canvas)
function thumbFor(fileEntry, pageIndex, rotation) {
  const box = el("div", { className: "thumb" });
  const key = `${fileEntry.id}:${pageIndex}`;
  const job = thumbCache.get(key) || { pdf: fileEntry.pdf, page: pageIndex + 1 };
  thumbCache.set(key, job);
  job.rotation = rotation;
  box._job = job;
  if (job.canvas) { box.append(job.canvas); applyRotation(box, rotation?.() || 0); } else observer.observe(box);
  return box;
}

function applyRotation(box, deg) {
  // a miniatura cabe num quadrado, então girar não a faz sair da caixa
  const c = box.firstElementChild;
  if (c) c.style.transform = deg ? `rotate(${deg}deg)` : "";
}

/* Área de trabalho ------------------------------------------------------------------------------- */

function renderWork() {
  const tool = state.tool;
  $("#side-title").textContent = `--${tool.id}`;
  $("#run-btn").textContent = `${tool.action} →`;
  const hint = $("#board-hint");
  hint.textContent = tool.hint || ""; hint.hidden = !tool.hint;
  $("#tool-note").textContent = tool.note || ""; $("#tool-note").hidden = !tool.note;
  if (tool.workspace === "sign") return renderSignWork();
  renderTiles();
  renderOptions();
  updateCount();
}

/** Assinar PDF: a página grande, com as assinaturas por cima (ver sign.js). */
async function renderSignWork() {
  const { createSignState, renderSign } = await import("./sign.js");
  state.sign ??= createSignState();
  renderSign({ board: $("#tiles"), side: $("#options"), file: state.files[0], st: state.sign, onChange: updateCount });
  updateCount();
}

function renderTiles() {
  const tool = state.tool;
  const tiles = $("#tiles");
  const nodes = tool.workspace === "pages" ? pageTiles() : fileTiles();
  if (tool.multiple) {
    const add = el("button", { className: "tile add", type: "button", title: "Adicionar mais arquivos" }, el("div", {}, el("span", { textContent: "+" }), "Adicionar"));
    add.onclick = () => $("#tool-picker").click();
    nodes.push(add);
  }
  tiles.replaceChildren(...nodes);
}

function fileTiles() {
  const tool = state.tool;
  return state.files.map((f, i) => {
    let thumb;
    if (f.pdf) thumb = thumbFor(f, 0);
    else if (f.canvas) {
      thumb = el("div", { className: "thumb" });
      f.preview ??= el("img", { src: f.canvas.toDataURL("image/jpeg", 0.7), alt: "" });
      thumb.append(f.preview);
    } else thumb = el("div", { className: "thumb" }, el("div", { className: "ext", textContent: extOf(f.file.name).toUpperCase() || "?" }));
    const sub = [formatSize(f.file.size), f.pageCount ? `${f.pageCount} pág.` : f.width ? `${f.width}×${f.height}` : null].filter(Boolean).join(" · ");
    const btns = el("div", { className: "tile-btns" });
    if (tool.reorder && state.files.length > 1) {
      btns.append(button("←", "Mover para antes", () => move(state.files, i, i - 1)), button("→", "Mover para depois", () => move(state.files, i, i + 1)));
    }
    btns.append(button("✕", "Remover arquivo", () => {
      const [gone] = state.files.splice(i, 1); gone.pdf?.destroy();
      rebuildPages();
      if (!state.files.length) return stage("upload");
      renderWork();
    }));
    const tile = el("div", { className: "tile", title: f.file.name }, thumb, el("div", { className: "label", textContent: f.file.name }), el("div", { className: "sub", textContent: sub }), btns);
    if (tool.reorder) draggable(tile, state.files, i);
    return tile;
  });
}

function pageTiles() {
  const tool = state.tool;
  const multi = state.files.length > 1;
  const visible = state.pages.filter((p) => !p.deleted);
  return visible.map((p) => {
    const f = state.files.find((x) => x.id === p.fileId);
    const fileNo = state.files.indexOf(f) + 1;
    const thumb = thumbFor(f, p.index, () => p.rotation);
    const btns = el("div", { className: "tile-btns" });
    if (tool.pageControls) {
      btns.append(button("↻", "Girar esta página", (e) => { e.stopPropagation(); p.rotation = (p.rotation + 90) % 360; applyRotation(thumb, p.rotation); }));
      if (tool.pageControls === true) btns.append(button("✕", "Apagar esta página", (e) => { e.stopPropagation(); p.deleted = true; renderTiles(); updateCount(); }));
    }
    const label = multi ? `Arquivo ${fileNo} · pág. ${p.index + 1}` : `Página ${p.index + 1}`;
    const tile = el("div", { className: "tile page", tabIndex: 0 }, thumb, el("div", { className: "label", textContent: label }), btns);
    tile.setAttribute("role", tool.select ? "checkbox" : "group");
    tile.setAttribute("aria-label", label);
    const paint = () => {
      tile.classList.toggle("sel-remove", tool.select === "remove" && p.selected);
      tile.classList.toggle("sel-keep", tool.select === "keep" && p.selected);
      if (tool.select) tile.setAttribute("aria-checked", String(p.selected));
    };
    paint();
    if (tool.select) {
      const toggle = () => { p.selected = !p.selected; paint(); updateCount(); };
      tile.addEventListener("click", toggle);
      tile.addEventListener("keydown", (e) => { if (e.key === " " || e.key === "Enter") { e.preventDefault(); toggle(); } });
    }
    if (tool.reorderPages) draggable(tile, state.pages, state.pages.indexOf(p));
    return tile;
  });
}

function button(text, title, onclick) {
  const b = el("button", { type: "button", textContent: text, title });
  b.setAttribute("aria-label", title);
  b.addEventListener("click", (e) => { e.stopPropagation(); onclick(e); });
  return b;
}

function move(list, from, to) {
  if (to < 0 || to >= list.length) return;
  const [x] = list.splice(from, 1);
  list.splice(to, 0, x);
  renderTiles();
}

/* Arrastar para reordenar */
let dragFrom = null;
function draggable(tile, list, index) {
  tile.draggable = true;
  tile.addEventListener("dragstart", (e) => {
    dragFrom = { list, index };
    tile.classList.add("dragging");
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", "reordenar");
  });
  tile.addEventListener("dragend", () => { dragFrom = null; tile.classList.remove("dragging"); clearMarks(); });
  tile.addEventListener("dragover", (e) => {
    if (!dragFrom || dragFrom.list !== list) return;
    e.preventDefault();
    const after = e.offsetX > tile.offsetWidth / 2;
    clearMarks();
    tile.classList.add(after ? "drop-after" : "drop-before");
  });
  tile.addEventListener("drop", (e) => {
    if (!dragFrom || dragFrom.list !== list) return;
    e.preventDefault(); e.stopPropagation();
    const after = e.offsetX > tile.offsetWidth / 2;
    let to = index + (after ? 1 : 0);
    if (dragFrom.index < to) to--;
    const [x] = list.splice(dragFrom.index, 1);
    list.splice(to, 0, x);
    dragFrom = null;
    renderTiles();
  });
}
const clearMarks = () => document.querySelectorAll(".drop-before, .drop-after").forEach((t) => t.classList.remove("drop-before", "drop-after"));

function updateCount() {
  const tool = state.tool, c = $("#sel-count");
  const pages = state.files.reduce((n, f) => n + (f.pageCount || 0), 0);
  $("#board-count").textContent = `${state.files.length} arquivo(s)${pages ? ` · ${pages} pág.` : ""}`;
  let text = "";
  if (tool.workspace === "sign") {
    const n = state.sign?.items.length || 0;
    const btn = $("#run-btn");
    btn.disabled = !n;
    btn.title = n ? "" : "Coloque a assinatura em alguma página primeiro.";
    c.textContent = ""; c.hidden = true;
    return;
  }
  if (tool.workspace === "pages") {
    const visible = state.pages.filter((p) => !p.deleted);
    const sel = visible.filter((p) => p.selected).length;
    text = tool.select === "remove" ? `${sel} de ${visible.length} página(s) marcada(s) para remover`
      : tool.select === "keep" ? `${sel} de ${visible.length} página(s) escolhida(s)`
      : `${visible.length} página(s)`;
  } else if (state.files.length > 1) {
    text = `${state.files.length} arquivos`;
  }
  c.textContent = text; c.hidden = !text;
  const minFiles = tool.minFiles || 1;
  const btn = $("#run-btn");
  btn.disabled = state.files.length < minFiles;
  btn.title = btn.disabled ? `Escolha pelo menos ${minFiles} arquivos.` : "";
  if (btn.disabled && tool.minFiles) c.textContent = `Adicione pelo menos ${minFiles} arquivos`, c.hidden = false;
}

/* Opções ----------------------------------------------------------------------------------------- */

function renderOptions() {
  const tool = state.tool;
  const box = $("#options");
  const nodes = [];

  if (tool.select) {
    // atalho: digitar as páginas
    const input = el("input", { type: "text", placeholder: "ex.: 1-3, 5, 8-" });
    const apply = () => {
      if (!input.value.trim()) return;
      try {
        const visible = state.pages.filter((p) => !p.deleted);
        const chosen = new Set(parseRanges(input.value, visible.length).flat());
        visible.forEach((p, i) => (p.selected = chosen.has(i)));
        renderTiles(); updateCount(); toast("");
      } catch (err) { toast(err.message); }
    };
    input.addEventListener("change", apply);
    const lbl = el("label", { textContent: tool.select === "remove" ? "Ou digite as páginas a remover" : "Ou digite as páginas" });
    const all = el("div", { className: "row-btns" },
      Object.assign(el("button", { type: "button", textContent: "Marcar todas" }), { onclick: () => { state.pages.forEach((p) => (p.selected = true)); renderTiles(); updateCount(); } }),
      Object.assign(el("button", { type: "button", textContent: "Desmarcar" }), { onclick: () => { state.pages.forEach((p) => (p.selected = false)); input.value = ""; renderTiles(); updateCount(); } }));
    nodes.push(el("div", { className: "opt" }, lbl, input), all);
  }
  if (tool.bulkRotate) {
    const rot = (d) => () => { state.pages.forEach((p) => (p.rotation = (p.rotation + d + 360) % 360)); renderTiles(); };
    nodes.push(el("div", { className: "opt" }, el("label", { textContent: "Girar todas as páginas" }),
      el("div", { className: "row-btns" },
        Object.assign(el("button", { type: "button", textContent: "↺ Esquerda" }), { onclick: rot(-90) }),
        Object.assign(el("button", { type: "button", textContent: "↻ Direita" }), { onclick: rot(90) }))));
  }

  for (const o of tool.options || []) {
    const wrap = el("div", { className: "opt" });
    wrap.dataset.opt = o.id;
    const id = `opt-${o.id}`;
    const set = (v) => { state.opts[o.id] = v; refreshVisibility(); };
    if (o.type === "radio") {
      const fs = el("fieldset", {}, el("legend", { textContent: o.label }));
      for (const [value, text] of o.choices) {
        const input = el("input", { type: "radio", name: id, value, checked: state.opts[o.id] === value });
        input.onchange = () => set(value);
        fs.append(el("label", { className: "radio" }, input, el("span", { textContent: text })));
      }
      wrap.append(fs);
    } else if (o.type === "checkbox") {
      const input = el("input", { type: "checkbox", id, checked: !!state.opts[o.id] });
      input.onchange = () => set(input.checked);
      wrap.append(el("label", { className: "check" }, input, el("span", { textContent: o.label })));
    } else if (o.type === "select") {
      const sel = el("select", { id });
      for (const [value, text] of o.choices) sel.append(new Option(text, value, false, state.opts[o.id] === value));
      sel.onchange = () => set(sel.value);
      wrap.append(el("label", { htmlFor: id, textContent: o.label }), sel);
    } else if (o.type === "range") {
      const out = el("span", { textContent: ` ${state.opts[o.id]}${o.unit || ""}` });
      const input = el("input", { type: "range", id, min: o.min, max: o.max, value: state.opts[o.id] });
      input.oninput = () => { out.textContent = ` ${input.value}${o.unit || ""}`; set(+input.value); };
      wrap.append(el("label", { htmlFor: id }, o.label, out), input);
    } else {
      const input = el("input", { type: o.type, id, value: state.opts[o.id] ?? "", placeholder: o.placeholder || "" });
      if (o.min != null) input.min = o.min;
      if (o.max != null) input.max = o.max;
      input.oninput = () => set(o.type === "number" ? input.value : input.value);
      wrap.append(el("label", { htmlFor: id, textContent: o.label }), input);
    }
    nodes.push(wrap);
  }
  box.replaceChildren(...nodes);
  refreshVisibility();
}

function refreshVisibility() {
  for (const o of state.tool.options || []) {
    if (!o.showIf) continue;
    const ok = Object.entries(o.showIf).every(([k, v]) => (Array.isArray(v) ? v.includes(state.opts[k]) : state.opts[k] === v));
    const node = $(`[data-opt="${o.id}"]`);
    if (node) node.hidden = !ok;
  }
}

/* Processar -------------------------------------------------------------------------------------- */

async function run() {
  const tool = state.tool;
  stage("busy");
  log.start(`$ ${tool.id}`);
  log.line("preparando…");
  const sources = new Map(state.files.map((f, i) => [f.id, i]));
  const ctx = {
    files: state.files,
    pages: state.pages.map((p) => ({ ...p, source: sources.get(p.fileId) })),
    opts: { ...state.opts },
    sign: state.sign,
    progress: (msg) => log.line(msg),
  };
  try {
    const result = await tool.run(ctx);
    showResult(result);
  } catch (err) {
    stage("work");
    showError(err);
  }
}

function showResult(result) {
  const tool = state.tool;
  if (state.result?.url) URL.revokeObjectURL(state.result.url);
  const url = URL.createObjectURL(result.blob);
  state.result = { ...result, url };
  stage("done");
  const isZip = /\.zip$/.test(result.filename);
  $("#done-title").textContent = isZip ? "Pronto! Seus arquivos estão prontos." : "Pronto! Seu arquivo está pronto.";
  document.title = `✓ ${tool.title} · md-converter`;
  $("#done-info").textContent = [result.filename, formatSize(result.blob.size), result.info].filter(Boolean).join(" · ");
  const dl = $("#done-download");
  dl.href = url; dl.download = result.filename;
  dl.textContent = isZip ? "⬇ Baixar arquivos (.zip)" : `⬇ Baixar ${extOf(result.filename).toUpperCase()}`;
  dl.click(); // baixa sozinho; o botão fica para baixar de novo

  const prev = $("#done-preview");
  prev.hidden = !result.preview;
  if (result.preview) $("textarea", prev).value = result.preview;

  // passar o resultado para outra ferramenta, sem precisar baixar e enviar de novo
  const next = isZip ? [] : nextTools(tool, result.filename);
  $(".next", $("#stage-done")).hidden = !next.length;
  $("#next-list").replaceChildren(...next.map((t) => {
    const a = el("a", { href: `#/${t.id}` }, iconNode(t), t.title);
    a.onclick = () => { state.handoff = new File([result.blob], result.filename, { type: result.blob.type }); };
    return a;
  }));
}

/* Rotas ------------------------------------------------------------------------------------------ */

function route() {
  const id = location.hash.replace(/^#\/?/, "");
  const tool = toolById(id);
  $("#view-home").hidden = !!tool;
  $("#view-tool").hidden = !tool || !!tool.custom;
  $("#view-converter").hidden = tool?.custom !== "converter";
  document.querySelectorAll(".topnav a").forEach((a) => a.classList.toggle("on", a.getAttribute("href") === `#/${id}` && !!id));
  if (!tool) {
    resetTool();
    state.tool = null;
    document.title = "md-converter · ferramentas para PDF e documentos";
    renderHome();
  } else if (tool.custom) {
    resetTool();
    state.tool = tool;
    document.title = `${tool.title} · md-converter`;
    $("#conv-icon").replaceWith(Object.assign(iconNode(tool, "icon big"), { id: "conv-icon" }));
  } else {
    openTool(tool);
  }
  window.scrollTo(0, 0);
}

/* Eventos ---------------------------------------------------------------------------------------- */

$("#pick-btn").onclick = () => $("#tool-picker").click();
$("#tool-picker").addEventListener("change", (e) => { addFiles(e.target.files); e.target.value = ""; });
$("#run-btn").onclick = run;
$("#done-edit").onclick = () => { stage("work"); renderWork(); };
$("#done-again").onclick = () => openTool(state.tool);
$("#copy-preview").onclick = async (e) => {
  await navigator.clipboard.writeText($("#done-preview textarea").value);
  e.target.textContent = "Copiado!"; setTimeout(() => (e.target.textContent = "Copiar texto"), 1500);
};

// arrastar arquivos para qualquer lugar da tela da ferramenta
const toolOpen = () => !$("#view-tool").hidden && state.tool && ($("#stage-upload").hidden === false || $("#stage-work").hidden === false);
let dragDepth = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes("Files");
window.addEventListener("dragenter", (e) => { if (hasFiles(e) && toolOpen()) { dragDepth++; $("#drop-hint").hidden = false; } });
window.addEventListener("dragleave", () => { if (--dragDepth <= 0) { dragDepth = 0; $("#drop-hint").hidden = true; } });
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => {
  e.preventDefault();
  dragDepth = 0; $("#drop-hint").hidden = true;
  if (hasFiles(e) && toolOpen()) addFiles(e.dataTransfer.files);
});
document.addEventListener("paste", (e) => {
  if (!toolOpen() || e.target.closest?.("textarea, input")) return;
  if (e.clipboardData?.files.length) { e.preventDefault(); addFiles(e.clipboardData.files); }
});

window.addEventListener("hashchange", route);
route();
window.appReady = true;
