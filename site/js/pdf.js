// PDF -> Markdown no navegador (pdf.js).
// Mesmas heurísticas da versão Python (src/mdconverter/converters/pdf.py):
// títulos pelo tamanho da fonte, parágrafos pelo espaço entre linhas,
// marcadores de lista e hifenização de fim de linha.

import * as pdfjsLib from "../vendor/pdf.min.js";

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL("../vendor/pdf.worker.min.js", import.meta.url).href;

const BULLET_CHARS = "•◦▪▫●○■□–—·*\\-";
const BULLET_RE = new RegExp(`^[${BULLET_CHARS}]\\s+`);
const NUMBERED_RE = /^\(?\d{1,3}[.)]\s+/;
const MAX_LEVEL = 4;

/** Junta os pedaços de texto que estão na mesma altura da página em linhas. */
async function pageLines(page) {
  const viewport = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  // carrega as fontes para saber o nome real (ex.: "Helvetica-Bold")
  await page.getOperatorList();
  const fontName = (id) => {
    try { return page.commonObjs.get(id)?.name || ""; } catch { return ""; }
  };

  const items = content.items
    .filter((it) => it.str && it.str.trim())
    .map((it) => {
      const size = Math.hypot(it.transform[2], it.transform[3]) || it.height;
      const bottom = viewport.height - it.transform[5];
      return {
        str: it.str, x: it.transform[4], width: it.width, size,
        top: bottom - size, bottom, bold: /bold|black|heavy/i.test(fontName(it.fontName)),
      };
    })
    .sort((a, b) => Math.round(a.top) - Math.round(b.top) || a.x - b.x);

  const groups = [];
  for (const it of items) {
    const last = groups[groups.length - 1];
    if (last && Math.abs(it.top - last[0].top) <= 2) last.push(it);
    else groups.push([it]);
  }

  return groups.map((group) => {
    group.sort((a, b) => a.x - b.x);
    let text = "";
    let end = null;
    for (const it of group) {
      // só põe espaço quando há um vão visível entre os pedaços
      const gap = end === null ? 0 : it.x - end;
      if (text && gap > it.size * 0.15 && !text.endsWith(" ") && !it.str.startsWith(" ")) text += " ";
      text += it.str;
      end = it.x + it.width;
    }
    return {
      text: text.replace(/\s+/g, " ").trim(),
      size: Math.max(...group.map((i) => i.size)),
      top: Math.min(...group.map((i) => i.top)),
      bottom: Math.max(...group.map((i) => i.bottom)),
      bold: group.every((i) => i.bold),
    };
  });
}

/** Tamanho de fonte mais comum (ponderado pela quantidade de texto) = texto normal. */
function bodySize(lines) {
  const count = new Map();
  for (const l of lines) {
    const k = Math.round(l.size * 10) / 10;
    count.set(k, (count.get(k) || 0) + l.text.length);
  }
  let best = 0, max = -1;
  for (const [k, v] of count) if (v > max) { best = k; max = v; }
  return best;
}

function makeHeadings(lines) {
  const body = bodySize(lines);
  const isBig = (l) => body > 0 && l.text.length <= 120 && l.size / body >= 1.12;
  const sizes = [...new Set(lines.filter(isBig).map((l) => Math.round(l.size)))].sort((a, b) => b - a);
  const levels = new Map(sizes.map((s, i) => [s, Math.min(i + 1, MAX_LEVEL)]));
  const boldLevel = Math.min(sizes.length + 1, MAX_LEVEL);

  return (line) => {
    if (isBig(line)) return levels.get(Math.round(line.size));
    const t = line.text;
    if (line.bold && t.length < 80 && !/[.:,]$/.test(t) && !BULLET_RE.test(t)) return boldLevel;
    return 0;
  };
}

/** Junta as linhas de um parágrafo, desfazendo hifenização de fim de linha. */
function join(parts) {
  let text = "";
  for (const part of parts) {
    if (text.endsWith("-") && /^\p{Ll}/u.test(part)) text = text.slice(0, -1) + part;
    else text = text ? `${text} ${part}` : part;
  }
  return text;
}

function pageToBlocks(lines, headingLevel) {
  const blocks = [];
  let paragraph = [];
  let prev = null;
  const flush = () => { if (paragraph.length) { blocks.push(join(paragraph)); paragraph = []; } };

  for (const line of lines) {
    const text = line.text;
    if (!text) continue;
    const level = headingLevel(line);
    const last = blocks[blocks.length - 1];

    if (level) {
      flush();
      const prefix = "#".repeat(level) + " ";
      // título quebrado em duas linhas seguidas com o mesmo tamanho
      if (last?.startsWith(prefix) && prev && headingLevel(prev) === level && line.top - prev.bottom < line.size) {
        blocks[blocks.length - 1] += " " + text;
      } else {
        blocks.push(prefix + text);
      }
    } else if (BULLET_RE.test(text)) {
      flush();
      blocks.push("- " + text.replace(BULLET_RE, ""));
    } else if (NUMBERED_RE.test(text)) {
      flush();
      blocks.push(text);
    } else {
      const gap = prev ? line.top - prev.bottom : 0;
      const newParagraph = !prev || gap > line.size * 0.8 || headingLevel(prev) > 0;
      if (!newParagraph && !paragraph.length && last?.startsWith("- ")) {
        blocks[blocks.length - 1] = join([last, text]); // continuação de item de lista
      } else {
        if (newParagraph) flush();
        paragraph.push(text);
      }
    }
    prev = line;
  }
  flush();
  return blocks;
}

export async function pdfToMarkdown(arrayBuffer) {
  const pdf = await pdfjsLib.getDocument({ data: arrayBuffer, isEvalSupported: false }).promise;
  const pages = [];
  for (let n = 1; n <= pdf.numPages; n++) pages.push(await pageLines(await pdf.getPage(n)));
  await pdf.destroy();

  const headingLevel = makeHeadings(pages.flat());
  const blocks = pages.flatMap((lines) => pageToBlocks(lines, headingLevel));

  // itens de lista seguidos ficam juntos; o resto é separado por linha em branco
  const out = [];
  for (const block of blocks) {
    if (out.length && block.startsWith("- ") && out[out.length - 1].startsWith("- ")) out.push(block);
    else { if (out.length) out.push(""); out.push(block); }
  }
  return out.join("\n");
}
