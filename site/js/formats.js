// Catálogo: que tipos de arquivo o site lê e em que formatos cada um pode ser salvo.

import { docxToMarkdown, epubToMarkdown, odpToMarkdown, odtToMarkdown, pptxToMarkdown } from "./readers/office.js";
import { imageToMarkdown, loadImage } from "./readers/image.js";
import { pdfToImages, pdfToMarkdown } from "./readers/pdf.js";
import { parseCsv, readOds, readXlsx, sheetsToMarkdown } from "./readers/sheet.js";
import { CODE_LANGS, decodeText, textFileToMarkdown } from "./readers/text.js";
import { tidy } from "./markdown.js";
import { markdownTables, markdownToDocx, markdownToHtmlFile, markdownToPdf, markdownToText } from "./writers/document.js";
import { canvasToBlob, imagesToPdf } from "./writers/image.js";
import { sheetsToJson, sheetsToXlsx, sheetToCsv } from "./writers/sheet.js";
import { makeZip } from "./zip.js";

const DOC_READERS = {
  pdf: { label: "PDF", read: (buf, p) => pdfToMarkdown(buf, { onProgress: p }) },
  docx: { label: "Word", read: (buf) => docxToMarkdown(buf) },
  docm: { label: "Word", read: (buf) => docxToMarkdown(buf) },
  odt: { label: "OpenDocument", read: (buf) => odtToMarkdown(buf) },
  pptx: { label: "PowerPoint", read: (buf) => pptxToMarkdown(buf) },
  odp: { label: "Apresentação", read: (buf) => odpToMarkdown(buf) },
  epub: { label: "EPUB", read: (buf) => epubToMarkdown(buf) },
};
const TEXT_EXTS = ["txt", "text", "md", "markdown", "html", "htm", "xhtml", "json", "xml", "rtf", ...Object.keys(CODE_LANGS)];
const SHEET_EXTS = ["xlsx", "xlsm", "ods", "csv", "tsv"];
const IMAGE_EXTS = ["png", "jpg", "jpeg", "webp", "gif", "bmp", "svg", "avif", "ico", "jfif"];

// formatos que não dá para ler no navegador, com a dica do que fazer
const TIPS = {
  doc: "Arquivos .doc (Word antigo) não podem ser lidos no navegador. Abra no Word ou LibreOffice e use \"Salvar como\" .docx.",
  xls: "Arquivos .xls (Excel antigo) não podem ser lidos no navegador. Abra no Excel ou LibreOffice e salve como .xlsx.",
  ppt: "Arquivos .ppt (PowerPoint antigo) não podem ser lidos no navegador. Abra no PowerPoint ou LibreOffice e salve como .pptx.",
  heic: "Fotos .heic (iPhone) não abrem em todos os navegadores. Exporte como JPG no celular ou computador e tente de novo.",
  tif: "Imagens .tif/.tiff não abrem no navegador. Salve como PNG ou JPG.",
  tiff: "Imagens .tif/.tiff não abrem no navegador. Salve como PNG ou JPG.",
  zip: "Arquivos .zip não são convertidos: descompacte e envie os arquivos de dentro.",
  rar: "Arquivos compactados não são convertidos: descompacte e envie os arquivos de dentro.",
  "7z": "Arquivos compactados não são convertidos: descompacte e envie os arquivos de dentro.",
};

export const ACCEPT = [...Object.keys(DOC_READERS), ...TEXT_EXTS, ...SHEET_EXTS, ...IMAGE_EXTS].map((e) => "." + e).join(",");

/* Saídas ------------------------------------------------------------------------------------- */

export const OUTPUTS = {
  md: { label: "Markdown (.md)", ext: "md" },
  docx: { label: "Word (.docx)", ext: "docx" },
  pdf: { label: "PDF (.pdf)", ext: "pdf" },
  html: { label: "Página web (.html)", ext: "html" },
  txt: { label: "Texto simples (.txt)", ext: "txt" },
  xlsx: { label: "Excel (.xlsx)", ext: "xlsx" },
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

/** Lê o arquivo e prepara o item. Lança erro com mensagem amigável se não der. */
export async function readFile(file, onProgress = () => {}) {
  const ext = extOf(file.name);
  const item = { file, ext, name: baseName(file.name), notes: [], markdown: "" };

  if (TIPS[ext]) throw new Error(TIPS[ext]);
  if (DOC_READERS[ext]) {
    item.kind = "doc"; item.label = DOC_READERS[ext].label;
    const result = await DOC_READERS[ext].read(await file.arrayBuffer(), onProgress);
    item.markdown = tidy(result.markdown); item.notes = result.notes || [];
  } else if (SHEET_EXTS.includes(ext)) {
    item.kind = "sheet"; item.label = "Planilha";
    item.sheets = ext === "ods" ? await readOds(await file.arrayBuffer())
      : ext === "csv" || ext === "tsv" ? [{ name: item.name, rows: parseCsv(decodeText(await file.arrayBuffer()), ext === "tsv" ? "\t" : undefined) }]
      : await readXlsx(await file.arrayBuffer());
    item.markdown = tidy(sheetsToMarkdown(item.sheets));
    const total = item.sheets.reduce((s, sh) => s + Math.max(0, sh.rows.length - 1), 0);
    item.notes.push(`${item.sheets.length} aba(s), ${total} linha(s) de dados`);
  } else if (IMAGE_EXTS.includes(ext) || file.type.startsWith("image/")) {
    item.kind = "image"; item.label = "Imagem";
    Object.assign(item, await loadImage(file));
    item.notes.push(`${item.width} × ${item.height} px`);
  } else if (TEXT_EXTS.includes(ext) || await looksLikeText(file)) {
    item.kind = "doc"; item.label = TEXT_EXTS.includes(ext) ? ext.toUpperCase() : "Texto";
    item.markdown = tidy(await textFileToMarkdown(decodeText(await file.arrayBuffer()), TEXT_EXTS.includes(ext) ? ext : "txt"));
  } else {
    throw new Error(`Não sei ler arquivos .${ext}. Formatos aceitos: documentos (PDF, Word, PowerPoint, EPUB...), planilhas, imagens e arquivos de texto.`);
  }
  if (item.kind !== "image" && !item.markdown.trim()) item.notes.push("o arquivo não tem texto");
  return item;
}

/** Imagens só passam pelo OCR quando o texto é pedido (o leitor de texto é pesado). */
export async function ensureText(item, onProgress = () => {}) {
  if (item.kind === "image" && !item.ocrDone) {
    item.markdown = tidy(await imageToMarkdown(item.canvas, onProgress));
    item.ocrDone = true;
    item.notes = item.notes.filter((n) => !n.startsWith("texto lido"));
    item.notes.push(item.markdown.trim() ? "texto lido da imagem por OCR: confira o resultado" : "nenhum texto encontrado na imagem");
  }
}

export const needsText = (item, out) => item.kind === "image" && ["md", "docx", "txt", "html"].includes(out);

/** Formatos de saída possíveis para este item (o primeiro é o padrão). */
export async function outputsFor(item) {
  let list;
  if (item.kind === "image") list = ["png", "jpg", "webp", "pdf", "md", "docx", "txt"];
  else if (item.kind === "sheet") list = ["md", "xlsx", "csv", "json", "pdf", "docx", "html", "txt"];
  else {
    list = ["md", "docx", "pdf", "html", "txt"];
    if ((await markdownTables(item.markdown)).length) list.push("xlsx", "csv");
    if (item.ext === "pdf") list.push("png", "jpg");
  }
  const same = { jpeg: "jpg", jfif: "jpg", markdown: "md", htm: "html", text: "txt" }[item.ext] || item.ext;
  return list.filter((o) => o !== same || item.kind === "sheet" && o === "md").map((id) => ({ id, ...OUTPUTS[id] }));
}

/** Gera o arquivo final. Devolve { blob, filename }. */
export async function produce(item, out, onProgress = () => {}) {
  const name = item.name;
  const file = (blob, ext = OUTPUTS[out].ext) => ({ blob, filename: `${name}.${ext}` });
  if (needsText(item, out)) await ensureText(item, onProgress);

  if (item.kind === "image" && ["png", "jpg", "webp"].includes(out)) {
    return file(await canvasToBlob(item.canvas, out === "jpg" ? "image/jpeg" : `image/${out}`));
  }
  if (item.kind === "image" && out === "pdf") return file(await imagesToPdf([item.canvas], name));
  if (item.ext === "pdf" && (out === "png" || out === "jpg")) {
    const images = await pdfToImages(await item.file.arrayBuffer(), { type: out === "jpg" ? "image/jpeg" : "image/png", onProgress });
    if (images.length === 1) return file(images[0]);
    const files = await Promise.all(images.map(async (b, i) => ({ name: `${name}-pagina-${String(i + 1).padStart(2, "0")}.${out}`, data: new Uint8Array(await b.arrayBuffer()) })));
    return { blob: makeZip(files), filename: `${name}-paginas-${out}.zip` };
  }

  const sheets = item.kind === "sheet" ? item.sheets : null;
  switch (out) {
    case "md": return file(new Blob([item.markdown], { type: "text/markdown;charset=utf-8" }));
    case "html": return file(await markdownToHtmlFile(item.markdown, name));
    case "txt": return file(await markdownToText(item.markdown));
    case "docx": onProgress("gerando o Word…"); return file(await markdownToDocx(item.markdown, name));
    case "pdf": onProgress("gerando o PDF…"); return file(await markdownToPdf(item.markdown, name));
    case "xlsx": return file(await sheetsToXlsx(sheets || await markdownTables(item.markdown)));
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
