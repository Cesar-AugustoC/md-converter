// Catálogo: que tipos de arquivo o site lê e em que formatos cada um pode ser salvo.

import { docxToMarkdown, epubToMarkdown, odpToMarkdown, odtToMarkdown, pptxToMarkdown } from "./readers/office.js";
import { imageToMarkdown, imagePages, loadImage } from "./readers/image.js";
import { pdfToImages, pdfToMarkdown } from "./readers/pdf.js";
import { parseCsv, readOds, readXlsx, sheetsToMarkdown } from "./readers/sheet.js";
import { CODE_LANGS, decodeText, textFileToMarkdown } from "./readers/text.js";
import { createMedia, tidy } from "./markdown.js";
import { markdownTables, markdownToDocx, markdownToHtmlFile, markdownToPdf, markdownToText } from "./writers/document.js";
import { canEncode, canvasToBlob, imagesToPdf } from "./writers/image.js";
import { sheetsToJson, sheetsToXlsx, sheetToCsv } from "./writers/sheet.js";
import { makeZip } from "./zip.js";

const DOC_READERS = {
  pdf: { label: "PDF", read: (buf, p, media) => pdfToMarkdown(buf, { onProgress: p, media }) },
  docx: { label: "Word", read: (buf, p, media) => docxToMarkdown(buf, { media }) },
  docm: { label: "Word", read: (buf, p, media) => docxToMarkdown(buf, { media }) },
  odt: { label: "OpenDocument", read: (buf, p, media) => odtToMarkdown(buf, { media }) },
  pptx: { label: "PowerPoint", read: (buf, p, media) => pptxToMarkdown(buf, { media }) },
  odp: { label: "Apresentação", read: (buf, p, media) => odpToMarkdown(buf, { media }) },
  epub: { label: "EPUB", read: (buf, p, media) => epubToMarkdown(buf, { media }) },
};
const TEXT_EXTS = ["txt", "text", "md", "markdown", "html", "htm", "xhtml", "json", "xml", "rtf", ...Object.keys(CODE_LANGS)];
const SHEET_EXTS = ["xlsx", "xlsm", "ods", "csv", "tsv"];
const IMAGE_EXTS = ["png", "jpg", "jpeg", "webp", "gif", "bmp", "svg", "avif", "ico", "jfif", "heic", "heif", "tif", "tiff"];

// formatos antigos do Office: o LibreOffice (office.js) passa para o formato novo antes de ler
const LEGACY = {
  doc: { to: "docx", label: "Word", tip: "Abra no Word ou LibreOffice e use \"Salvar como\" .docx." },
  xls: { to: "xlsx", label: "Planilha", tip: "Abra no Excel ou LibreOffice e salve como .xlsx." },
  ppt: { to: "pptx", label: "PowerPoint", tip: "Abra no PowerPoint ou LibreOffice e salve como .pptx." },
};
// arquivos que o LibreOffice abre: viram PDF ou outro formato do Office com o layout original
const OFFICE_FAMILY = {
  docx: "text", docm: "text", odt: "text", rtf: "text", doc: "text",
  xlsx: "sheet", xlsm: "sheet", ods: "sheet", xls: "sheet",
  pptx: "slides", odp: "slides", ppt: "slides",
};
const OFFICE_OUTPUTS = { text: ["docx", "odt"], sheet: ["xlsx", "ods"], slides: ["pptx", "odp"] };

// formatos que não dá para ler no navegador, com a dica do que fazer
const TIPS = {
  zip: "Arquivos .zip não são convertidos: descompacte e envie os arquivos de dentro.",
  rar: "Arquivos compactados não são convertidos: descompacte e envie os arquivos de dentro.",
  "7z": "Arquivos compactados não são convertidos: descompacte e envie os arquivos de dentro.",
};

export const ACCEPT = [...Object.keys(DOC_READERS), ...Object.keys(LEGACY), ...TEXT_EXTS, ...SHEET_EXTS, ...IMAGE_EXTS].map((e) => "." + e).join(",");

/* Saídas ------------------------------------------------------------------------------------- */

export const OUTPUTS = {
  md: { label: "Markdown (.md)", ext: "md" },
  docx: { label: "Word (.docx)", ext: "docx" },
  docxtexto: { label: "Word (.docx) · só o texto, mais fácil de editar", ext: "docx" },
  pdf: { label: "PDF (.pdf)", ext: "pdf" },
  pdfsimples: { label: "PDF (.pdf) · só o conteúdo, num modelo limpo", ext: "pdf" },
  html: { label: "Página web (.html)", ext: "html" },
  txt: { label: "Texto simples (.txt)", ext: "txt" },
  xlsx: { label: "Excel (.xlsx)", ext: "xlsx" },
  xlsxtabelas: { label: "Excel (.xlsx) · só as tabelas, uma aba para cada", ext: "xlsx" },
  pptx: { label: "PowerPoint (.pptx)", ext: "pptx" },
  odt: { label: "OpenDocument texto (.odt)", ext: "odt" },
  ods: { label: "OpenDocument planilha (.ods)", ext: "ods" },
  odp: { label: "OpenDocument apresentação (.odp)", ext: "odp" },
  csv: { label: "CSV (.csv)", ext: "csv" },
  json: { label: "JSON (.json)", ext: "json" },
  png: { label: "Imagem PNG", ext: "png" },
  jpg: { label: "Imagem JPG", ext: "jpg" },
  webp: { label: "Imagem WebP", ext: "webp" },
};

const extOf = (name) => (name.includes(".") ? name.split(".").pop().toLowerCase() : name.toLowerCase());
const baseName = (name) => name.replace(/\.[^.]+$/, "") || "arquivo";

/** Arquivo sem extensão conhecida: se parecer texto, trata como texto. */
async function looksLikeText(file) {
  const bytes = new Uint8Array(await file.slice(0, 4096).arrayBuffer());
  if (!bytes.length) return true;
  let odd = 0;
  for (const b of bytes) { if (b === 0) return false; if (b < 9 || (b > 13 && b < 32)) odd++; }
  return odd / bytes.length < 0.02;
}

/**
 * Lê o arquivo e prepara o item. Lança erro com mensagem amigável se não der.
 * images: guarda as imagens do documento (item.images) para irem junto com o .md.
 */
export async function readFile(file, onProgress = () => {}, { images = false } = {}) {
  const ext = extOf(file.name);
  const item = { file, ext, name: baseName(file.name), notes: [], markdown: "" };
  const media = images ? createMedia() : null;

  if (TIPS[ext]) throw new Error(TIPS[ext]);
  let source = file, readExt = ext;
  if (LEGACY[ext]) {
    const { officeConvert, officeEngineSupported, officeEngineProblem } = await import("./office.js");
    if (!officeEngineSupported()) throw new Error(`Arquivos .${ext} só abrem com o LibreOffice, e ${officeEngineProblem()}. ${LEGACY[ext].tip}`);
    const blob = await officeConvert(file, LEGACY[ext].to, { onProgress });
    source = new File([blob], `${item.name}.${LEGACY[ext].to}`, { type: blob.type });
    readExt = LEGACY[ext].to;
    item.notes.push(`.${ext} aberto com o LibreOffice`);
  }
  if (DOC_READERS[readExt]) {
    item.kind = "doc"; item.label = DOC_READERS[readExt].label;
    const result = await DOC_READERS[readExt].read(await source.arrayBuffer(), onProgress, media);
    item.markdown = tidy(result.markdown); item.notes.push(...(result.notes || []));
  } else if (SHEET_EXTS.includes(readExt)) {
    item.kind = "sheet"; item.label = "Planilha";
    item.sheets = readExt === "ods" ? await readOds(await source.arrayBuffer())
      : readExt === "csv" || readExt === "tsv" ? [{ name: item.name, rows: parseCsv(decodeText(await source.arrayBuffer()), readExt === "tsv" ? "\t" : undefined) }]
      : await readXlsx(await source.arrayBuffer());
    item.markdown = tidy(sheetsToMarkdown(item.sheets));
    const total = item.sheets.reduce((s, sh) => s + Math.max(0, sh.rows.length - 1), 0);
    item.notes.push(`${item.sheets.length} aba(s), ${total} linha(s) de dados`);
  } else if (IMAGE_EXTS.includes(ext) || file.type.startsWith("image/")) {
    item.kind = "image"; item.label = "Imagem";
    Object.assign(item, await loadImage(file));
    item.notes.push(`${item.width} × ${item.height} px` + (item.pages ? ` · ${item.pages.length} páginas` : ""));
  } else if (TEXT_EXTS.includes(ext) || await looksLikeText(file)) {
    item.kind = "doc"; item.label = TEXT_EXTS.includes(ext) ? ext.toUpperCase() : "Texto";
    item.markdown = tidy(await textFileToMarkdown(decodeText(await file.arrayBuffer()), TEXT_EXTS.includes(ext) ? ext : "txt", { media }));
  } else {
    throw new Error(`Não sei ler arquivos .${ext}. Formatos aceitos: documentos (PDF, Word, PowerPoint, EPUB...), planilhas, imagens e arquivos de texto.`);
  }
  if (item.kind !== "image" && !item.markdown.trim()) item.notes.push("o arquivo não tem texto");
  if (media?.list.length) {
    item.images = media.list;
    item.notes.push(`${media.list.length} imagem(ns) na pasta "imagens"`);
  }
  return item;
}

/** Imagens só passam pelo OCR quando o texto é pedido (o leitor de texto é pesado). */
export async function ensureText(item, onProgress = () => {}) {
  if (item.kind === "image" && !item.ocrDone) {
    const pages = imagePages(item), parts = [];
    for (let i = 0; i < pages.length; i++) {
      const tag = pages.length > 1 ? `página ${i + 1} de ${pages.length}: ` : "";
      parts.push(await imageToMarkdown(pages[i], (msg) => onProgress(tag + msg)));
    }
    item.markdown = tidy(parts.join("\n\n---\n\n"));
    item.ocrDone = true;
    item.notes = item.notes.filter((n) => !n.startsWith("texto lido"));
    item.notes.push(item.markdown.trim() ? "texto lido da imagem por OCR: confira o resultado" : "nenhum texto encontrado na imagem");
  }
}

export const needsText = (item, out) => item.kind === "image" && ["md", "docx", "txt", "html"].includes(out);

/** O LibreOffice pode rodar neste navegador? (sem baixar nada: só verifica) */
async function officeReady() {
  const { officeEngineSupported } = await import("./office.js");
  return officeEngineSupported();
}

/** Formatos de saída possíveis para este item (o primeiro é o padrão). */
export async function outputsFor(item) {
  const family = OFFICE_FAMILY[item.ext];
  const office = family && await officeReady();
  let list;
  if (item.kind === "image") list = ["png", "jpg", "webp", "pdf", "md", "docx", "txt"].filter((o) => o !== "webp" || canEncode("image/webp"));
  else if (item.ext === "pdf") {
    list = ["md", "docx", "docxtexto", "pptx", "xlsx", "html", "txt"];
    if ((await markdownTables(item.markdown)).length) list.splice(list.indexOf("xlsx") + 1, 0, "xlsxtabelas"), list.push("csv");
    list.push("png", "jpg");
  } else if (item.kind === "sheet") list = ["md", "xlsx", "csv", "json", "pdf", "docx", "html", "txt"];
  else {
    list = ["md", "docx", "pdf", "html", "txt"];
    if ((await markdownTables(item.markdown)).length) list.push("xlsx", "csv");
  }
  if (office) {
    // com o LibreOffice: PDF igual ao original (e a versão simples como alternativa) e troca de formato do Office
    list.splice(list.indexOf("pdf") + 1, 0, "pdfsimples");
    for (const o of OFFICE_OUTPUTS[family]) if (!list.includes(o)) list.push(o);
  }
  const same = { jpeg: "jpg", jfif: "jpg", markdown: "md", htm: "html", text: "txt", docm: "docx", xlsm: "xlsx" }[item.ext] || item.ext;
  const engine = (id) => office && (id === "pdf" || OFFICE_OUTPUTS[family].includes(id));
  return list.filter((o) => o !== same || item.kind === "sheet" && o === "md").map((id) => ({
    id, ...OUTPUTS[id],
    ...(engine(id) && { label: `${OUTPUTS[id].label} · igual ao original (LibreOffice)` }),
    ...(item.ext === "pdf" && ["docx", "xlsx", "pptx"].includes(id) && { label: `${OUTPUTS[id].label} · igual ao PDF` }),
  }));
}

/* Motores "fiéis", usados aqui e nas ferramentas -------------------------------------------- */

/** PDF -> Word com o layout do PDF; PDF escaneado é lido com OCR. Devolve { blob, filename, scanned }. */
export async function pdfToWordLayout(file, onProgress = () => {}) {
  const name = baseName(file.name);
  const { pdfToLayout } = await import("./readers/pdflayout.js");
  const pages = await pdfToLayout(await file.arrayBuffer(), { onProgress, background: true });
  const chars = pages.reduce((n, p) => n + p.blocks.reduce((m, b) => m + b.text.length, 0), 0);
  if (chars < 20 * pages.length) {
    // escaneado (só imagens): não há texto para posicionar; lê com OCR e monta o texto
    onProgress("o PDF parece escaneado: lendo o texto com OCR…");
    const item = await readFile(file, onProgress);
    await ensureText(item, onProgress);
    return { ...(await produce(item, "docxtexto", onProgress)), scanned: true };
  }
  onProgress("montando o documento…");
  const { layoutToDocx } = await import("./writers/layoutdoc.js");
  return { blob: await layoutToDocx(pages, { title: name }), filename: `${name}.docx` };
}

/** PDF -> PowerPoint: cada página vira um slide, com o texto em caixas editáveis. */
export async function pdfToPptxLayout(file, onProgress = () => {}) {
  const name = baseName(file.name);
  const { pdfToLayout } = await import("./readers/pdflayout.js");
  const { layoutToPptx } = await import("./writers/layoutpptx.js");
  const pages = await pdfToLayout(await file.arrayBuffer(), { onProgress, background: "slides" });
  // página sem texto (escaneada): entra como uma imagem só da página inteira, e não em pedaços
  const textless = pages.map((p) => p.blocks.reduce((m, b) => m + b.text.length, 0) < 20);
  if (textless.some(Boolean)) {
    const { pdfToImages } = await import("./readers/pdf.js");
    const shots = await pdfToImages(await file.arrayBuffer(), { type: "image/jpeg", quality: 0.85, onProgress });
    pages.forEach((p, i) => {
      if (!textless[i]) return;
      p.images = [{ x0: 0, x1: p.width, top: 0, bottom: p.height, blob: shots[i] }];
      p.blocks = []; p.background = null;
    });
  }
  onProgress("montando os slides…");
  const chars = pages.reduce((n, p) => n + p.blocks.reduce((m, b) => m + b.text.length, 0), 0);
  return { blob: await layoutToPptx(pages, { title: name }), filename: `${name}.pptx`, scanned: chars < 20 * pages.length };
}

/** PDF -> Excel com textos, tabelas e imagens nas mesmas posições. */
export async function pdfToExcelLayout(file, onProgress = () => {}) {
  const name = baseName(file.name);
  const { pdfToLayout } = await import("./readers/pdflayout.js");
  const { layoutToXlsx } = await import("./writers/layoutsheet.js");
  const pages = await pdfToLayout(await file.arrayBuffer(), { onProgress });
  onProgress("montando a planilha…");
  return { blob: await layoutToXlsx(pages, { title: name }), filename: `${name}.xlsx` };
}

/** Gera o arquivo final. Devolve { blob, filename }. */
export async function produce(item, out, onProgress = () => {}) {
  const name = item.name;
  const file = (blob, ext = OUTPUTS[out].ext) => ({ blob, filename: `${name}.${ext}` });
  if (needsText(item, out)) await ensureText(item, onProgress);

  if (item.kind === "image" && ["png", "jpg", "webp"].includes(out)) {
    const type = out === "jpg" ? "image/jpeg" : `image/${out}`, pages = imagePages(item);
    if (pages.length === 1) return file(await canvasToBlob(pages[0], type));
    const files = [];
    for (let i = 0; i < pages.length; i++) files.push({ name: `${name}-pagina-${String(i + 1).padStart(2, "0")}.${out}`, data: new Uint8Array(await (await canvasToBlob(pages[i], type)).arrayBuffer()) });
    return { blob: makeZip(files), filename: `${name}-paginas-${out}.zip` };
  }
  if (item.kind === "image" && out === "pdf") return file(await imagesToPdf(imagePages(item), name));
  if (item.ext === "pdf" && (out === "png" || out === "jpg")) {
    const images = await pdfToImages(await item.file.arrayBuffer(), { type: out === "jpg" ? "image/jpeg" : "image/png", onProgress });
    if (images.length === 1) return file(images[0]);
    const files = await Promise.all(images.map(async (b, i) => ({ name: `${name}-pagina-${String(i + 1).padStart(2, "0")}.${out}`, data: new Uint8Array(await b.arrayBuffer()) })));
    return { blob: makeZip(files), filename: `${name}-paginas-${out}.zip` };
  }

  if (item.ext === "pdf" && out === "docx") return pdfToWordLayout(item.file, onProgress);
  if (item.ext === "pdf" && out === "xlsx") return pdfToExcelLayout(item.file, onProgress);
  if (item.ext === "pdf" && out === "pptx") return pdfToPptxLayout(item.file, onProgress);
  const family = OFFICE_FAMILY[item.ext];
  if (family && (out === "pdf" || ["docx", "xlsx", "pptx", "odt", "ods", "odp"].includes(out) && OFFICE_OUTPUTS[family].includes(out))) {
    const { officeConvert, officeEngineSupported } = await import("./office.js");
    if (officeEngineSupported()) {
      try {
        return file(await officeConvert(item.file, out, { onProgress }));
      } catch (err) {
        // sem o LibreOffice ainda dá para montar o PDF/Word/Excel a partir do conteúdo
        if (/senha/.test(err.message) || !["pdf", "docx", "xlsx"].includes(out) || out === "docx" && item.kind === "sheet") throw err;
        item.notes.push(`o LibreOffice falhou, então o ${OUTPUTS[out].label.split(" ")[0]} foi montado só com o conteúdo`);
      }
    }
  }

  const sheets = item.kind === "sheet" ? item.sheets : null;
  switch (out) {
    case "md": {
      const md = new Blob([item.markdown], { type: "text/markdown;charset=utf-8" });
      if (!item.images?.length) return file(md);
      // .md e a pasta "imagens" juntos num .zip (os links do .md apontam para a pasta)
      const entries = [{ name: `${name}.md`, data: new Uint8Array(await md.arrayBuffer()) }, ...item.images];
      return { blob: makeZip(entries), filename: `${name}.zip`, entries };
    }
    case "html": return file(await markdownToHtmlFile(item.markdown, name));
    case "txt": return file(await markdownToText(item.markdown));
    case "docx": case "docxtexto": onProgress("gerando o Word…"); return file(await markdownToDocx(item.markdown, name));
    case "pdf": case "pdfsimples": onProgress("gerando o PDF…"); return file(await markdownToPdf(item.markdown, name));
    case "xlsx": case "xlsxtabelas": return file(await sheetsToXlsx(sheets || await markdownTables(item.markdown)));
    case "json": return file(sheetsToJson(sheets));
    case "csv": {
      const all = sheets || await markdownTables(item.markdown);
      if (all.length === 1) return file(sheetToCsv(all[0].rows));
      const files = await Promise.all(all.map(async (s) => ({ name: `${name} - ${s.name}.csv`, data: new Uint8Array(await sheetToCsv(s.rows).arrayBuffer()) })));
      return { blob: makeZip(files), filename: `${name}-csv.zip` };
    }
    default: throw new Error("Formato de saída desconhecido.");
  }
}
