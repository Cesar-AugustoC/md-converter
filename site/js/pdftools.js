// Ferramentas que editam PDFs de verdade (sem passar por Markdown): juntar, dividir,
// reorganizar páginas, girar, comprimir, numerar, marca d'água e imagens -> PDF.

import { getPdfjs, getPdfLib } from "./loader.js";
import { canvasToBlob } from "./writers/image.js";

const PDF_TYPE = { type: "application/pdf" };

/* Abrir ------------------------------------------------------------------------------------------ */

function friendly(err) {
  const msg = String(err?.message || err);
  if (/encrypt|password/i.test(msg) || err?.name === "PasswordException") {
    return new Error("Este PDF está protegido por senha. Remova a proteção (abra e salve sem senha) e tente de novo.");
  }
  if (/Failed to parse|Invalid PDF|No PDF header/i.test(msg)) return new Error("Este arquivo não parece ser um PDF válido.");
  return err instanceof Error ? err : new Error(msg);
}

/** Abre com pdf-lib (para editar). */
export async function openPdfLib(buffer) {
  const { PDFDocument } = await getPdfLib();
  try {
    const doc = await PDFDocument.load(buffer, { updateMetadata: false });
    return doc;
  } catch (err) {
    throw friendly(err);
  }
}

/** Abre com pdf.js (para ver: miniaturas e imagens). O buffer é copiado, porque o pdf.js o consome. */
export async function openPdfjs(buffer) {
  const pdfjs = await getPdfjs();
  try {
    return await pdfjs.getDocument({ data: new Uint8Array(buffer.slice(0)), isEvalSupported: false }).promise;
  } catch (err) {
    throw friendly(err);
  }
}

/** Desenha a página num canvas com a largura pedida (em px). */
export async function renderPage(pdf, number, { width = 160, scale, rotation = 0 } = {}) {
  const page = await pdf.getPage(number);
  const base = page.getViewport({ scale: 1, rotation: (page.rotate + rotation) % 360 });
  const viewport = page.getViewport({ scale: scale ?? width / base.width, rotation: (page.rotate + rotation) % 360 });
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport }).promise;
  page.cleanup();
  return canvas;
}

const save = async (doc) => new Blob([await doc.save({ useObjectStreams: true })], PDF_TYPE);

/* Montar um PDF a partir de páginas escolhidas --------------------------------------------------- */

/**
 * pages: [{ source: índice em `buffers`, index: página (0..n-1), rotation: graus extras }]
 * Junta, reordena, remove e gira numa operação só.
 */
export async function assemble(buffers, pages, { onProgress = () => {} } = {}) {
  const { PDFDocument, degrees } = await getPdfLib();
  const out = await PDFDocument.create();
  const sources = [];
  for (let i = 0; i < buffers.length; i++) {
    if (!pages.some((p) => p.source === i)) { sources.push(null); continue; }
    onProgress(`abrindo o arquivo ${i + 1} de ${buffers.length}…`);
    sources.push(await openPdfLib(buffers[i]));
  }
  // copia por arquivo de uma vez (mais rápido), depois coloca na ordem pedida
  const copied = new Map();
  for (let i = 0; i < sources.length; i++) {
    if (!sources[i]) continue;
    const wanted = [...new Set(pages.filter((p) => p.source === i).map((p) => p.index))];
    const result = await out.copyPages(sources[i], wanted);
    wanted.forEach((index, k) => copied.set(`${i}:${index}`, result[k]));
  }
  const used = new Set();
  pages.forEach((p, k) => {
    onProgress(`montando a página ${k + 1} de ${pages.length}…`);
    let page = copied.get(`${p.source}:${p.index}`);
    // a mesma página pode aparecer duas vezes: a segunda precisa ser outra cópia
    if (used.has(page)) throw new Error("A mesma página não pode aparecer duas vezes.");
    used.add(page);
    if (p.rotation) page.setRotation(degrees((page.getRotation().angle + p.rotation) % 360));
    out.addPage(page);
  });
  return save(out);
}

/** Lê intervalos como "1-3, 5, 8-" (páginas começam em 1). Devolve listas de índices (base 0). */
export function parseRanges(text, total) {
  const ranges = [];
  for (const part of String(text).split(/[,;]+/)) {
    const s = part.trim();
    if (!s) continue;
    const m = s.match(/^(\d*)\s*[-–a]\s*(\d*)$/) || s.match(/^(\d+)$/);
    if (!m) throw new Error(`Não entendi o intervalo "${s}". Use algo como 1-3, 5, 8-10.`);
    let from = m[1] ? +m[1] : 1;
    let to = m.length > 2 ? (m[2] ? +m[2] : total) : from;
    if (from > to) [from, to] = [to, from];
    if (from < 1 || to > total) throw new Error(`O intervalo "${s}" passa do total de ${total} página(s).`);
    ranges.push(Array.from({ length: to - from + 1 }, (_, k) => from - 1 + k));
  }
  if (!ranges.length) throw new Error("Informe quais páginas você quer (ex.: 1-3, 5).");
  return ranges;
}

/* Comprimir -------------------------------------------------------------------------------------- */

/**
 * Último recurso: transforma cada página numa imagem JPG (o texto deixa de ser selecionável).
 * A compressão normal (só as imagens de dentro do PDF) fica em pdfcompress.js.
 */
const RASTER = { scale: 1.3, quality: 0.6 };

export async function rasterizePdf(buffer, { onProgress = () => {} } = {}) {
  const { PDFDocument } = await getPdfLib();
  const { scale, quality } = RASTER;
  const pdf = await openPdfjs(buffer);
  const out = await PDFDocument.create();
  try {
    for (let n = 1; n <= pdf.numPages; n++) {
      onProgress(`comprimindo a página ${n} de ${pdf.numPages}…`);
      const page = await pdf.getPage(n);
      const size = page.getViewport({ scale: 1 });
      const canvas = await renderPage(pdf, n, { scale });
      const jpg = await out.embedJpg(await (await canvasToBlob(canvas, "image/jpeg", quality)).arrayBuffer());
      const p = out.addPage([size.width, size.height]);
      p.drawImage(jpg, { x: 0, y: 0, width: size.width, height: size.height });
    }
  } finally {
    await pdf.destroy();
  }
  return save(out);
}

/* Texto sobre as páginas (numeração e marca d'água) ---------------------------------------------- */

/** Converte uma posição "como a página aparece" em coordenadas do PDF, levando em conta a rotação. */
function placer(page) {
  const rot = ((page.getRotation().angle % 360) + 360) % 360;
  const box = page.getCropBox();
  const { x: ox, y: oy, width: w, height: h } = box;
  const visual = rot === 90 || rot === 270 ? { width: h, height: w } : { width: w, height: h };
  const map = (vx, vy) => {
    if (rot === 90) return { x: ox + w - vy, y: oy + vx };
    if (rot === 180) return { x: ox + w - vx, y: oy + h - vy };
    if (rot === 270) return { x: ox + vy, y: oy + h - vx };
    return { x: ox + vx, y: oy + vy };
  };
  return { visual, map, rot };
}

const hexToRgb = (hex, rgb) => {
  const n = parseInt(hex.replace("#", ""), 16);
  return rgb(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255);
};

function checkEncodable(font, text) {
  try { font.encodeText(text); } catch {
    throw new Error("O texto tem caracteres que a fonte padrão do PDF não suporta (emojis, por exemplo). Use letras, números e acentos comuns.");
  }
}

/**
 * Números de página.
 * opts: { position: "bottom-center"|"bottom-right"|"bottom-left"|"top-center"|"top-right"|"top-left",
 *         format: "n"|"pagina-n-de-t"|"n-de-t", start: número inicial, size, skipFirst }
 */
export async function addPageNumbers(buffer, opts, { onProgress = () => {} } = {}) {
  const { StandardFonts, rgb, degrees } = await getPdfLib();
  const doc = await openPdfLib(buffer);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const pages = doc.getPages();
  const size = +opts.size || 11;
  const margin = 28;
  const skip = opts.skipFirst ? 1 : 0;
  const total = pages.length - skip + (+opts.start || 1) - 1;
  pages.forEach((page, i) => {
    if (i < skip) return;
    onProgress(`numerando a página ${i + 1} de ${pages.length}…`);
    const n = i - skip + (+opts.start || 1);
    const text = opts.format === "pagina-n-de-t" ? `Página ${n} de ${total}` : opts.format === "n-de-t" ? `${n} / ${total}` : String(n);
    const { visual, map, rot } = placer(page);
    const tw = font.widthOfTextAtSize(text, size);
    const [v, hpos] = opts.position.split("-");
    const vx = hpos === "left" ? margin : hpos === "right" ? visual.width - margin - tw : (visual.width - tw) / 2;
    const vy = v === "top" ? visual.height - margin - size : margin;
    page.drawText(text, { ...map(vx, vy), size, font, color: rgb(0.19, 0.16, 0.16), rotate: degrees(rot) });
  });
  return save(doc);
}

/**
 * Marca d'água de texto no centro da página.
 * opts: { text, size, opacity (0-1), color "#rrggbb", angle (graus), layer: "over"|"under" (só "over" é suportado pelo pdf-lib) }
 */
export async function addWatermark(buffer, opts, { onProgress = () => {} } = {}) {
  const { StandardFonts, rgb, degrees } = await getPdfLib();
  const text = String(opts.text || "").trim();
  if (!text) throw new Error("Escreva o texto da marca d'água.");
  const doc = await openPdfLib(buffer);
  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  checkEncodable(font, text);
  const pages = doc.getPages();
  pages.forEach((page, i) => {
    onProgress(`aplicando na página ${i + 1} de ${pages.length}…`);
    const { visual, map, rot } = placer(page);
    // tamanho automático: a diagonal ocupa ~70% da página
    let size = +opts.size || 0;
    const angle = +opts.angle || 0;
    const rad = (angle * Math.PI) / 180;
    if (!size) {
      const span = Math.abs(Math.cos(rad)) * visual.width + Math.abs(Math.sin(rad)) * visual.height;
      size = Math.max(12, Math.min(140, (0.7 * span) / (font.widthOfTextAtSize(text, 1) || 1)));
    }
    const tw = font.widthOfTextAtSize(text, size);
    const th = font.heightAtSize(size, { descender: false });
    // ponto de partida para o centro do texto ficar no centro da página
    const cx = visual.width / 2, cy = visual.height / 2;
    const vx = cx - (tw / 2) * Math.cos(rad) + (th / 2) * Math.sin(rad);
    const vy = cy - (tw / 2) * Math.sin(rad) - (th / 2) * Math.cos(rad);
    page.drawText(text, {
      ...map(vx, vy), size, font,
      color: hexToRgb(opts.color || "#7f011f", rgb),
      opacity: Math.max(0.05, Math.min(1, (+opts.opacity || 30) / 100)),
      rotate: degrees(angle + rot),
    });
  });
  return save(doc);
}

/* Assinar ---------------------------------------------------------------------------------------- */

/**
 * Cola imagens (assinaturas, textos, datas) nas páginas.
 * items: [{ page: índice, x, y, w: frações da página como ela aparece (origem no canto de cima à esquerda),
 *           aspect: altura/largura da imagem, png: Uint8Array }]
 */
export async function signPdf(buffer, items, { onProgress = () => {} } = {}) {
  const { degrees } = await getPdfLib();
  const doc = await openPdfLib(buffer);
  const pages = doc.getPages();
  const embedded = new Map();
  for (const [i, it] of items.entries()) {
    onProgress(`assinando: item ${i + 1} de ${items.length}…`);
    const page = pages[it.page];
    if (!page) continue;
    if (!embedded.has(it.png)) embedded.set(it.png, await doc.embedPng(it.png));
    const { visual, map, rot } = placer(page);
    const width = it.w * visual.width, height = width * it.aspect;
    const vx = it.x * visual.width, vy = visual.height - it.y * visual.height - height;
    page.drawImage(embedded.get(it.png), { ...map(vx, vy), width, height, rotate: degrees(rot) });
  }
  return save(doc);
}

/* Imagens -> PDF ---------------------------------------------------------------------------------- */

const PAGE_SIZES = { a4: [595.28, 841.89], carta: [612, 792] };

/**
 * canvases: imagens já abertas. opts: { size: "a4"|"carta"|"ajustar", orientation: "auto"|"retrato"|"paisagem", margin: px }
 */
export async function imagesToPdfDoc(canvases, opts = {}, { onProgress = () => {} } = {}) {
  const { PDFDocument } = await getPdfLib();
  const doc = await PDFDocument.create();
  const margin = +opts.margin || 0;
  for (let i = 0; i < canvases.length; i++) {
    onProgress(`adicionando a imagem ${i + 1} de ${canvases.length}…`);
    const canvas = canvases[i];
    const transparent = hasTransparency(canvas);
    const bytes = await (await canvasToBlob(canvas, transparent ? "image/png" : "image/jpeg", 0.9)).arrayBuffer();
    const img = transparent ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
    let pw, ph;
    if (opts.size === "ajustar" || !PAGE_SIZES[opts.size]) {
      // 1 px = 0,75 pt (96 dpi), com a margem em volta
      pw = img.width * 0.75 + 2 * margin; ph = img.height * 0.75 + 2 * margin;
    } else {
      [pw, ph] = PAGE_SIZES[opts.size];
      const landscape = opts.orientation === "paisagem" || (opts.orientation !== "retrato" && img.width > img.height);
      if (landscape) [pw, ph] = [ph, pw];
    }
    const box = { w: pw - 2 * margin, h: ph - 2 * margin };
    const k = Math.min(box.w / img.width, box.h / img.height, opts.size === "ajustar" ? 0.75 : Infinity);
    const w = img.width * k, h = img.height * k;
    doc.addPage([pw, ph]).drawImage(img, { x: (pw - w) / 2, y: (ph - h) / 2, width: w, height: h });
  }
  return save(doc);
}

function hasTransparency(canvas) {
  const ctx = canvas.getContext("2d");
  const w = Math.min(canvas.width, 300), h = Math.min(canvas.height, 300);
  const { data } = ctx.getImageData(0, 0, w, h);
  for (let i = 3; i < data.length; i += 4) if (data[i] < 255) return true;
  return false;
}

export async function pageCount(buffer) {
  const doc = await openPdfLib(buffer);
  return doc.getPageCount();
}
