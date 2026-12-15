// Assinar PDF: criar a assinatura (desenhar, digitar ou enviar uma foto), colocar nas páginas,
// arrastar e mudar o tamanho. As peças viram imagens PNG que o pdftools.signPdf cola no PDF.

import { renderPage } from "./pdftools.js";
import { loadImage } from "./readers/image.js";

const el = (tag, props = {}, ...kids) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...kids.filter((k) => k != null));
  return node;
};
const btn = (text, title, onclick, cls = "") => {
  const b = el("button", { type: "button", textContent: text, className: cls });
  if (title) { b.title = title; b.setAttribute("aria-label", title); }
  b.addEventListener("click", (e) => { e.stopPropagation(); onclick(e); });
  return b;
};

const INKS = [["#1b2a6b", "Azul"], ["#1a1a1a", "Preto"], ["#7f011f", "Vinho"]];
const FONTS = [["Dancing Script", "dancing-script.woff2", 600], ["Great Vibes", "great-vibes.woff2", 400], ["Caveat", "caveat.woff2", 600]];
const RENDER_WIDTH = 1100; // px da página desenhada (a tela mostra menor; fica nítida em tela retina)

/** Estado da ferramenta, guardado em main.js para sobreviver a "voltar e ajustar". */
export function createSignState() {
  return { items: [], page: 0, mode: "draw", ink: INKS[0][0], typed: "", font: 0, clearBg: true, upload: null, text: "", sel: null, renders: new Map() };
}

let fontsReady = null;
function loadFonts() {
  fontsReady ??= Promise.all(FONTS.map(async ([family, file, weight]) => {
    const face = new FontFace(family, `url(${new URL(`../fonts/${file}`, import.meta.url)})`, { weight: String(weight) });
    document.fonts.add(await face.load());
  })).catch(() => {});
  return fontsReady;
}

/* Imagens ---------------------------------------------------------------------------------------- */

/** Corta as bordas transparentes. Devolve null se não sobrou nada desenhado. */
function trim(canvas, pad = 6) {
  const { width: w, height: h } = canvas;
  const data = canvas.getContext("2d").getImageData(0, 0, w, h).data;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (data[(y * w + x) * 4 + 3] > 8) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
  }
  if (x1 < 0) return null;
  x0 = Math.max(0, x0 - pad); y0 = Math.max(0, y0 - pad); x1 = Math.min(w - 1, x1 + pad); y1 = Math.min(h - 1, y1 + pad);
  const out = el("canvas", { width: x1 - x0 + 1, height: y1 - y0 + 1 });
  out.getContext("2d").drawImage(canvas, x0, y0, out.width, out.height, 0, 0, out.width, out.height);
  return out;
}

/** Texto numa imagem transparente. */
function textCanvas(text, font, color) {
  const size = 140;
  const probe = el("canvas").getContext("2d");
  probe.font = font.replace("{s}", size);
  const width = Math.ceil(probe.measureText(text).width + size);
  const c = el("canvas", { width, height: Math.ceil(size * 1.9) });
  const ctx = c.getContext("2d");
  ctx.font = font.replace("{s}", size); ctx.fillStyle = color; ctx.textBaseline = "middle";
  ctx.fillText(text, size / 2, c.height / 2);
  return trim(c, 10);
}

/** Foto de uma assinatura no papel: papel vira transparente e o traço fica na cor da tinta escolhida. */
function inkFromPhoto(source, color) {
  const scale = Math.min(1, 1600 / Math.max(source.width, source.height));
  const c = el("canvas", { width: Math.round(source.width * scale), height: Math.round(source.height * scale) });
  const ctx = c.getContext("2d");
  ctx.drawImage(source, 0, 0, c.width, c.height);
  const img = ctx.getImageData(0, 0, c.width, c.height), d = img.data;
  // limiar a partir do brilho do papel (a média dos pixels mais claros)
  const lum = new Float32Array(c.width * c.height);
  let paper = 0, n = 0;
  for (let i = 0; i < lum.length; i++) {
    lum[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
    if (d[i * 4 + 3] < 10) lum[i] = 255;
  }
  for (let i = 0; i < lum.length; i += 7) if (lum[i] > 120) { paper += lum[i]; n++; }
  paper = n ? paper / n : 230;
  const hi = paper - 25, lo = paper * 0.55;
  const n2 = parseInt(color.slice(1), 16), r = (n2 >> 16) & 255, g = (n2 >> 8) & 255, b = n2 & 255;
  for (let i = 0; i < lum.length; i++) {
    const a = lum[i] >= hi ? 0 : lum[i] <= lo ? 255 : Math.round((255 * (hi - lum[i])) / (hi - lo));
    d[i * 4] = r; d[i * 4 + 1] = g; d[i * 4 + 2] = b; d[i * 4 + 3] = a;
  }
  ctx.putImageData(img, 0, 0);
  return trim(c, 8);
}

function toPng(canvas) {
  return new Promise((resolve) => canvas.toBlob(async (blob) => resolve(new Uint8Array(await blob.arrayBuffer())), "image/png"));
}

/* Tela -------------------------------------------------------------------------------------------- */

/**
 * board/side: onde desenhar a página e as opções. file: { pdf, pageCount }. onChange(): avisa main.js
 * para atualizar a contagem e o botão.
 */
export function renderSign({ board, side, file, st, onChange }) {
  st.page = Math.min(st.page, file.pageCount - 1);
  const changed = () => { drawItems(); renderList(); onChange(); };

  /* página */
  const label = el("span", { className: "sign-pg" });
  const prev = btn("←", "Página anterior", () => go(-1));
  const next = btn("→", "Próxima página", () => go(1));
  const nav = el("div", { className: "sign-nav" }, prev, label, next);
  const layer = el("div", { className: "sign-layer" });
  const holder = el("div", { className: "sign-canvas" }, el("div", { className: "sign-wait", textContent: "carregando página…" }));
  const pageBox = el("div", { className: "sign-page" }, holder, layer);
  board.replaceChildren(el("div", { className: "sign-board" }, nav, pageBox));

  // tocar num lugar vazio da página coloca a assinatura pronta ali
  layer.addEventListener("click", (e) => {
    if (e.target !== layer) return;
    if (st.sel != null) { st.sel = null; drawItems(); renderList(); return; }
    const r = layer.getBoundingClientRect();
    placeCurrent({ x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height });
  });

  let token = 0;
  async function showPage() {
    const my = ++token;
    label.textContent = `página ${st.page + 1} de ${file.pageCount}`;
    prev.disabled = st.page === 0; next.disabled = st.page >= file.pageCount - 1;
    nav.hidden = file.pageCount < 2;
    let canvas = st.renders.get(st.page);
    if (!canvas) {
      holder.replaceChildren(el("div", { className: "sign-wait", textContent: "carregando página…" }));
      canvas = await renderPage(file.pdf, st.page + 1, { width: RENDER_WIDTH });
      st.renders.set(st.page, canvas);
    }
    if (my !== token) return;
    pageBox.style.aspectRatio = `${canvas.width} / ${canvas.height}`;
    holder.replaceChildren(canvas);
    drawItems();
  }
  const go = (d) => { st.page = Math.max(0, Math.min(file.pageCount - 1, st.page + d)); st.sel = null; showPage(); renderList(); };
  const ratio = (page) => { const c = st.renders.get(page); return c ? c.height / c.width : 1.414; };

  function drawItems() {
    layer.replaceChildren(...st.items.filter((it) => it.page === st.page).map((it) => {
      const h = (it.w * it.aspect) / ratio(it.page);
      const node = el("div", { className: "sign-item" + (st.items.indexOf(it) === st.sel ? " on" : ""), tabIndex: 0 },
        el("img", { src: it.url, alt: it.label, draggable: false }));
      Object.assign(node.style, { left: `${it.x * 100}%`, top: `${it.y * 100}%`, width: `${it.w * 100}%`, height: `${h * 100}%` });
      node.setAttribute("aria-label", `${it.label}: arraste para mover`);
      const del = btn("✕", "Tirar da página", () => remove(it), "sign-x");
      const grip = el("span", { className: "sign-grip", title: "Arraste para mudar o tamanho" });
      node.append(del, grip);
      drag(node, it, grip);
      node.addEventListener("keydown", (e) => keyMove(e, it));
      return node;
    }));
  }

  function drag(node, it, grip) {
    node.addEventListener("pointerdown", (e) => {
      if (e.target.closest(".sign-x")) return;
      e.preventDefault();
      const resizing = e.target === grip;
      const r = layer.getBoundingClientRect();
      const start = { px: e.clientX, py: e.clientY, x: it.x, y: it.y, w: it.w };
      st.sel = st.items.indexOf(it);
      node.classList.add("on");
      for (const other of layer.children) if (other !== node) other.classList.remove("on");
      node.setPointerCapture(e.pointerId);
      const moveTo = (ev) => {
        const dx = (ev.clientX - start.px) / r.width, dy = (ev.clientY - start.py) / r.height;
        if (resizing) it.w = Math.max(0.04, Math.min(1 - it.x, start.w + dx));
        else {
          const h = (it.w * it.aspect) / ratio(it.page);
          it.x = Math.max(0, Math.min(1 - it.w, start.x + dx));
          it.y = Math.max(0, Math.min(1 - h, start.y + dy));
        }
        const h = (it.w * it.aspect) / ratio(it.page);
        Object.assign(node.style, { left: `${it.x * 100}%`, top: `${it.y * 100}%`, width: `${it.w * 100}%`, height: `${h * 100}%` });
      };
      const up = () => { node.removeEventListener("pointermove", moveTo); node.removeEventListener("pointerup", up); node.removeEventListener("pointercancel", up); renderList(); };
      node.addEventListener("pointermove", moveTo);
      node.addEventListener("pointerup", up);
      node.addEventListener("pointercancel", up);
    });
  }

  function keyMove(e, it) {
    const step = e.shiftKey ? 0.05 : 0.01;
    const d = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
    if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); remove(it); return; }
    if (!d) return;
    e.preventDefault();
    const h = (it.w * it.aspect) / ratio(it.page);
    it.x = Math.max(0, Math.min(1 - it.w, it.x + d[0]));
    it.y = Math.max(0, Math.min(1 - h, it.y + d[1]));
    drawItems();
    layer.children[st.items.filter((x) => x.page === st.page).indexOf(it)]?.focus();
  }

  function remove(it) {
    st.items.splice(st.items.indexOf(it), 1);
    st.sel = null;
    changed();
  }

  /** Põe uma peça na página atual. at: centro desejado (frações), ou embaixo à direita. */
  function place(piece, at, width) {
    const r = ratio(st.page);
    const w = Math.min(0.9, width);
    const h = (w * piece.aspect) / r;
    const x = at ? at.x - w / 2 : 0.92 - w;
    let y = at ? at.y - h / 2 : 0.88 - h;
    // pelo botão, cada peça nova sobe para não cobrir a anterior
    if (!at) {
      const taken = st.items.filter((o) => o.page === st.page);
      const hit = (yy) => taken.some((o) => o.x < x + w && x < o.x + o.w && o.y < yy + h && yy < o.y + (o.w * o.aspect) / r);
      while (y > 0.05 && hit(y)) y -= 0.02;
    }
    st.items.push({ ...piece, page: st.page, w, x: Math.max(0, Math.min(1 - w, x)), y: Math.max(0, Math.min(1 - h, y)) });
    st.sel = st.items.length - 1;
    changed();
  }

  /* opções */
  const tabs = el("div", { className: "sign-tabs", role: "tablist" });
  const panel = el("div", { className: "sign-panel" });
  const inks = el("div", { className: "sign-inks" }, ...INKS.map(([c, name]) => {
    const b = btn("", `Tinta ${name.toLowerCase()}`, () => { st.ink = c; paintInks(); recolor(); });
    b.style.setProperty("--swatch", c);
    b.dataset.ink = c;
    return b;
  }));
  const paintInks = () => inks.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.ink === st.ink)));
  paintInks();

  const pad = el("canvas", { className: "sign-pad", width: 900, height: 300 });
  pad.setAttribute("aria-label", "Área para desenhar a assinatura");
  let strokes = st.strokes ||= [];
  setupPad(pad, strokes, () => st.ink);
  const recolor = () => { redraw(pad, strokes, st.ink); if (st.mode === "type") drawTypedPreview(); if (st.mode === "image") drawUploadPreview(); };

  const typed = el("input", { type: "text", value: st.typed, placeholder: "Seu nome", autocomplete: "name" });
  const fontRow = el("div", { className: "sign-fonts" });
  const typedPreview = el("div", { className: "sign-preview" });
  typed.addEventListener("input", () => { st.typed = typed.value; drawTypedPreview(); });
  function drawTypedPreview() {
    fontRow.replaceChildren(...FONTS.map(([family, , weight], i) => {
      const b = btn(st.typed.trim() || "Assinatura", `Letra ${family}`, () => { st.font = i; drawTypedPreview(); });
      b.style.fontFamily = `"${family}", cursive`; b.style.fontWeight = weight; b.style.color = st.ink;
      b.setAttribute("aria-pressed", String(st.font === i));
      return b;
    }));
  }

  const fileInput = el("input", { type: "file", accept: "image/*,.heic,.heif", hidden: true });
  const uploadPreview = el("div", { className: "sign-preview" });
  const clearBg = el("input", { type: "checkbox", checked: st.clearBg });
  clearBg.onchange = () => { st.clearBg = clearBg.checked; drawUploadPreview(); };
  fileInput.onchange = async () => {
    const f = fileInput.files[0]; fileInput.value = "";
    if (!f) return;
    try { st.upload = (await loadImage(f)).canvas; drawUploadPreview(); } catch (err) { uploadPreview.textContent = err.message; }
  };
  const uploadCanvas = () => {
    if (!st.upload) return null;
    if (st.clearBg) return inkFromPhoto(st.upload, st.ink);
    const c = el("canvas", { width: st.upload.width, height: st.upload.height });
    c.getContext("2d").drawImage(st.upload, 0, 0);
    return c;
  };
  function drawUploadPreview() {
    const c = uploadCanvas();
    uploadPreview.replaceChildren(c ? Object.assign(c, { className: "sign-thumb" }) : el("span", { textContent: "nenhuma imagem escolhida" }));
  }

  const MODES = [["draw", "Desenhar"], ["type", "Digitar"], ["image", "Imagem"]];
  function showMode() {
    tabs.replaceChildren(...MODES.map(([id, text]) => {
      const b = btn(text, null, () => { st.mode = id; showMode(); });
      b.setAttribute("role", "tab"); b.setAttribute("aria-selected", String(st.mode === id));
      return b;
    }));
    if (st.mode === "draw") {
      panel.replaceChildren(pad, el("div", { className: "row-btns" }, btn("limpar", "Apagar o desenho", () => { strokes.length = 0; redraw(pad, strokes, st.ink); })));
      redraw(pad, strokes, st.ink);
    } else if (st.mode === "type") {
      panel.replaceChildren(typed, fontRow);
      loadFonts().then(drawTypedPreview);
      drawTypedPreview();
    } else {
      panel.replaceChildren(
        el("div", { className: "row-btns" }, btn("escolher imagem", "Escolher a foto ou imagem da assinatura", () => fileInput.click())),
        fileInput, uploadPreview,
        el("label", { className: "check" }, clearBg, el("span", { textContent: "Tirar o fundo (foto da assinatura no papel)" })));
      drawUploadPreview();
    }
  }

  async function currentSignature() {
    let canvas = null;
    if (st.mode === "draw") canvas = trim(pad);
    else if (st.mode === "type") {
      if (!st.typed.trim()) return null;
      await loadFonts();
      const [family, , weight] = FONTS[st.font];
      canvas = textCanvas(st.typed.trim(), `${weight} {s}px "${family}", cursive`, st.ink);
    } else canvas = uploadCanvas();
    if (!canvas) return null;
    return { kind: "sig", label: "Assinatura", canvas };
  }

  const status = el("p", { className: "sign-status", role: "status" });
  async function placeCurrent(at) {
    const sig = await currentSignature();
    if (!sig) {
      status.textContent = st.mode === "draw" ? "Desenhe sua assinatura no quadro ao lado primeiro." : st.mode === "type" ? "Digite seu nome primeiro." : "Escolha a imagem da assinatura primeiro.";
      return;
    }
    status.textContent = "";
    place(await piece(sig), at, 0.3);
  }
  async function piece({ kind, label, canvas }) {
    return { kind, label, aspect: canvas.height / canvas.width, url: canvas.toDataURL("image/png"), png: await toPng(canvas) };
  }

  const today = new Date().toLocaleDateString("pt-BR");
  const textIn = el("input", { type: "text", value: st.text, placeholder: "ex.: nome completo, CPF, cidade" });
  textIn.oninput = () => (st.text = textIn.value);
  const addText = async (text, label) => {
    if (!text.trim()) { status.textContent = "Escreva o texto primeiro."; return; }
    status.textContent = "";
    const c = textCanvas(text.trim(), "500 {s}px Helvetica, Arial, sans-serif", st.ink);
    place(await piece({ kind: "text", label, canvas: c }), null, Math.min(0.6, 0.016 * text.trim().length + 0.04));
  };

  const list = el("div", { className: "sign-list" });
  function renderList() {
    const it = st.items[st.sel];
    if (!it) {
      const pages = new Set(st.items.map((x) => x.page)).size;
      list.replaceChildren(el("p", { className: "count", textContent: st.items.length ? `${st.items.length} item(ns) em ${pages} página(s)` : "Nada colocado ainda." }));
      return;
    }
    const others = st.items.filter((x) => x !== it && x.url === it.url);
    list.replaceChildren(
      el("p", { className: "count", textContent: `selecionado: ${it.label.toLowerCase()} na página ${it.page + 1}` }),
      el("div", { className: "row-btns" },
        btn("repetir em todas as páginas", "Pôr este item no mesmo lugar em todas as páginas", () => {
          for (let p = 0; p < file.pageCount; p++) {
            if (p === it.page || others.some((x) => x.page === p)) continue;
            st.items.push({ ...it, page: p });
          }
          changed();
        }),
        btn("tirar", "Tirar da página", () => remove(it))));
  }

  side.replaceChildren(
    el("div", { className: "opt" }, el("label", { textContent: "Sua assinatura" }), tabs, panel,
      el("div", { className: "sign-ink-row" }, el("span", { textContent: "tinta" }), inks)),
    el("div", { className: "row-btns" }, btn("+ colocar na página", "Colocar a assinatura na página que está aberta", () => placeCurrent(null), "primary")),
    status,
    el("div", { className: "opt" }, el("label", { textContent: "Texto ou data" }), textIn,
      el("div", { className: "row-btns sign-gap" },
        btn("+ texto", "Colocar o texto na página", () => addText(st.text, "Texto")),
        btn(`+ data (${today})`, "Colocar a data de hoje na página", () => addText(today, "Data")))),
    list);
  showMode();
  renderList();
  showPage();
}

/* Quadro de desenho -------------------------------------------------------------------------------- */

function setupPad(pad, strokes, ink) {
  let current = null;
  const point = (e) => {
    const r = pad.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * pad.width, ((e.clientY - r.top) / r.height) * pad.height];
  };
  pad.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    pad.setPointerCapture(e.pointerId);
    current = [point(e)];
    strokes.push(current);
    redraw(pad, strokes, ink());
  });
  pad.addEventListener("pointermove", (e) => {
    if (!current) return;
    const all = e.getCoalescedEvents?.() || [];
    for (const ev of all.length ? all : [e]) current.push(point(ev));
    redraw(pad, strokes, ink());
  });
  const end = () => (current = null);
  pad.addEventListener("pointerup", end);
  pad.addEventListener("pointercancel", end);
}

function redraw(pad, strokes, color) {
  const ctx = pad.getContext("2d");
  ctx.clearRect(0, 0, pad.width, pad.height);
  ctx.strokeStyle = color; ctx.fillStyle = color;
  ctx.lineWidth = 6; ctx.lineCap = "round"; ctx.lineJoin = "round";
  for (const s of strokes) {
    if (s.length === 1) { ctx.beginPath(); ctx.arc(s[0][0], s[0][1], 3, 0, Math.PI * 2); ctx.fill(); continue; }
    ctx.beginPath();
    ctx.moveTo(...s[0]);
    // curvas passando pelos pontos médios: traço liso, sem "serrilhado"
    for (let i = 1; i < s.length - 1; i++) ctx.quadraticCurveTo(s[i][0], s[i][1], (s[i][0] + s[i + 1][0]) / 2, (s[i][1] + s[i + 1][1]) / 2);
    ctx.lineTo(...s[s.length - 1]);
    ctx.stroke();
  }
}
