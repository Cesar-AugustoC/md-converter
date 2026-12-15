// PDF -> Markdown.
//
// Um PDF só guarda letras soltas em posições da página. Este leitor reconstrói a estrutura:
//   - fontes: negrito, itálico e fonte de código (monoespaçada) viram **, * e `código`;
//   - títulos: fontes maiores que o texto normal viram #, ## ... (a maior = #);
//   - colunas: texto em duas colunas é lido coluna por coluna, não linha por linha;
//   - tabelas: linhas com blocos de texto alinhados verticalmente viram tabela Markdown;
//   - listas (com níveis pelo recuo), blocos de código, citações e links;
//   - cabeçalho, rodapé e número de página que se repetem são removidos;
//   - parágrafos são remontados (inclusive entre páginas) e a hifenização é desfeita;
//   - páginas escaneadas (só imagem) são lidas com OCR.

import { getPdfjs, getOcrWorker } from "../loader.js";
import { codeBlock, markdownTable } from "../markdown.js";

const BULLET_RE = /^[•◦▪▫●○■□►▸‣⁃–—·*\-\uf0b7\uf0a7\uf076\uf0d8\uf0fc\uf06c\uf0a8](?=\s|$)/;
const NUMBER_RE = /^(\(?\d{1,3}[.)]|\(?[a-zA-Z][.)]|\(?[ivxIVX]{1,4}[.)])(?=\s)/;
const PAGE_NUMBER_RE = /^((p[áa]g(ina)?|page)\.?\s*)?\d{1,4}(\s*(de|of|\/)\s*\d{1,4})?$/i;
const SENTENCE_END_RE = /[.!?:;"”»)]$/;
const MAX_HEADING = 4;

/* ----------------------------------------------------------------------------------------- */
/* 1. Ler os pedaços de texto de cada página, com fonte, tamanho, posição e link              */
/* ----------------------------------------------------------------------------------------- */

function fontStyle(name = "", family = "") {
  const n = `${name} ${family}`.toLowerCase();
  return {
    bold: /bold|black|heavy|semibold|demibold|extrabold|\bdemi\b|,b\b|-b\b/.test(n),
    italic: /italic|oblique|\bit\b|-it\b|,i\b/.test(n),
    mono: /mono|courier|consol|menlo|inconsolata|code|typewriter|fixed|lucida console/.test(n),
  };
}

/** Nome da família para planilhas/Word: "BUHODG+Calibri-Bold" -> "Calibri", "TimesNewRomanPSMT" -> "Times New Roman". */
export function cleanFamily(name = "") {
  let n = name.replace(/^[A-Z]{6}\+/, "").split(/[-,]/)[0].replace(/(PS)?MT$|PS$/, "");
  const known = { TimesNewRoman: "Times New Roman", CourierNew: "Courier New", ArialNarrow: "Arial Narrow", SegoeUI: "Segoe UI",
    TrebuchetMS: "Trebuchet MS", ComicSansMS: "Comic Sans MS", CenturyGothic: "Century Gothic", BookAntiqua: "Book Antiqua" };
  n = known[n] || n.replace(/([a-z])([A-Z])/g, "$1 $2");
  return /^(g_d|T\d|F\d|sans-serif|serif|monospace)/i.test(n) || !n ? "" : n;
}

export async function readPage(page, OPS) {
  const viewport = page.getViewport({ scale: 1 });
  const H = viewport.height;
  const [content, ops, annotations] = await Promise.all([
    page.getTextContent(),
    page.getOperatorList(), // carrega as fontes, para sabermos o nome real (ex.: "Arial-BoldMT")
    page.getAnnotations().catch(() => []),
  ]);

  const links = annotations
    .filter((a) => a.subtype === "Link" && a.url && a.rect)
    .map((a) => {
      const [x1, y1, x2, y2] = viewport.convertToViewportRectangle(a.rect);
      return { url: a.url, x1: Math.min(x1, x2), x2: Math.max(x1, x2), y1: Math.min(y1, y2), y2: Math.max(y1, y2) };
    });

  const fontCache = new Map();
  const styleOf = (fontName) => {
    if (!fontCache.has(fontName)) {
      let real = "";
      try { real = page.commonObjs.get(fontName)?.name || ""; } catch { /* fonte ainda não carregada */ }
      fontCache.set(fontName, { ...fontStyle(real, content.styles[fontName]?.fontFamily), family: cleanFamily(real) });
    }
    return fontCache.get(fontName);
  };

  const items = [];
  for (const it of content.items) {
    if (!it.str || !it.transform) continue;
    const [a, b, c, d, e, f] = viewport.transform;
    // posição na página (de cima para baixo), já com a rotação da página aplicada
    const tx = [
      a * it.transform[0] + c * it.transform[1], b * it.transform[0] + d * it.transform[1],
      a * it.transform[2] + c * it.transform[3], b * it.transform[2] + d * it.transform[3],
      a * it.transform[4] + c * it.transform[5] + e, b * it.transform[4] + d * it.transform[5] + f,
    ];
    if (Math.abs(tx[1]) > Math.abs(tx[0]) * 0.2) continue; // texto vertical/girado (marcas laterais)
    const size = Math.hypot(tx[2], tx[3]) || it.height || 10;
    const width = it.width * (viewport.scale || 1);
    const item = { str: it.str, x: tx[4], baseline: tx[5], size, width, ...styleOf(it.fontName) };
    const cx = item.x + width / 2, cy = item.baseline - size / 3;
    item.link = links.find((l) => cx >= l.x1 && cx <= l.x2 && cy >= l.y1 - 2 && cy <= l.y2 + 2)?.url || null;
    items.push(item);
  }

  const imageOps = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject,
    OPS.paintImageXObjectRepeat, OPS.paintInlineImageXObjectGroup, OPS.paintImageMaskXObjectGroup].filter((v) => v != null));
  const hasImages = ops.fnArray.some((fn) => imageOps.has(fn));
  return { width: viewport.width, height: H, items, hasImages, ops, viewport };
}

/* ----------------------------------------------------------------------------------------- */
/* 2. Montar linhas e "segmentos" (blocos de texto separados por um vão grande na linha)      */
/* ----------------------------------------------------------------------------------------- */

const sameStyle = (a, b) => a.bold === b.bold && a.italic === b.italic && a.mono === b.mono && a.link === b.link;

function pushRun(runs, text, style) {
  const last = runs[runs.length - 1];
  if (last && sameStyle(last, style)) last.text += text;
  else runs.push({ text, bold: style.bold, italic: style.italic, mono: style.mono, link: style.link });
}

function makeSegment(items) {
  const runs = [];
  let end = null;
  for (const it of items) {
    const gap = end === null ? 0 : it.x - end;
    const prevText = runs.length ? runs[runs.length - 1].text : "";
    if (runs.length && gap > it.size * 0.18 && !/\s$/.test(prevText) && !/^\s/.test(it.str)) {
      pushRun(runs, " ", runs[runs.length - 1]); // espaço com o estilo do texto anterior
    }
    pushRun(runs, it.str, it);
    end = it.x + it.width;
  }
  for (const r of runs) r.text = r.text.replace(/\s+/g, " ");
  const text = runs.map((r) => r.text).join("").trim();
  return {
    runs, text, items,
    x0: items[0].x, x1: Math.max(...items.map((i) => i.x + i.width)),
    size: Math.max(...items.map((i) => i.size)),
  };
}

export function buildLines(page) {
  const items = page.items.filter((i) => i.str.trim() || i.str === " ")
    .sort((a, b) => a.baseline - b.baseline || a.x - b.x);
  const rows = [];
  for (const it of items) {
    const row = rows.find((r) => Math.abs(r.baseline - it.baseline) < Math.min(r.size, it.size) * 0.45);
    if (row) { row.items.push(it); row.size = Math.max(row.size, it.size); }
    else rows.push({ baseline: it.baseline, size: it.size, items: [it] });
  }

  const lines = [];
  for (const row of rows) {
    const its = row.items.filter((i) => i.str.trim()).sort((a, b) => a.x - b.x);
    if (!its.length) continue;
    // divide a linha onde há um vão grande (colunas de tabela ou de página)
    const groups = [[its[0]]];
    for (let k = 1; k < its.length; k++) {
      const prev = groups[groups.length - 1];
      const end = Math.max(...prev.map((i) => i.x + i.width));
      // o vão é medido pelo tamanho das letras vizinhas (não pela maior da linha: um título grande
      // na mesma altura não pode juntar duas colunas de letra pequena), e uma coluna começa depois
      // de 1,5 letra de vão (entre palavras o vão é ~0,3)
      // (em letra de código o espaço é largo: "1  require(...)" é número de linha, não coluna)
      const last = prev[prev.length - 1];
      const near = Math.max(last.size, its[k].size);
      const factor = last.mono || its[k].mono ? 1.8 : 1.5;
      if (its[k].x - end > Math.max(near * factor, 9)) groups.push([its[k]]);
      else prev.push(its[k]);
    }
    let segments = groups.map(makeSegment).filter((s) => s.text);
    // "•" ou "1." separados do texto do item não são uma coluna: junta com o próximo
    for (let k = 0; k < segments.length - 1; k++) {
      if (BULLET_RE.test(segments[k].text) && segments[k].text.length <= 2 || /^\(?\w{1,3}[.)]$/.test(segments[k].text)) {
        const a = segments[k], b = segments[k + 1];
        segments.splice(k, 2, { ...b, runs: [...a.runs, { ...a.runs[0], text: " " }, ...b.runs], items: [...a.items, ...b.items], text: `${a.text} ${b.text}`, x0: a.x0 });
      }
    }
    if (!segments.length) continue;
    lines.push(lineFrom(segments, row.baseline));
  }
  return lines.sort((a, b) => a.baseline - b.baseline);
}

function lineFrom(segments, baseline) {
  const size = Math.max(...segments.map((s) => s.size));
  return {
    segments, baseline, size,
    top: baseline - size, bottom: baseline + size * 0.25,
    x0: Math.min(...segments.map((s) => s.x0)), x1: Math.max(...segments.map((s) => s.x1)),
    text: segments.map((s) => s.text).join(" "),
  };
}

/* ----------------------------------------------------------------------------------------- */
/* 3. Remover cabeçalho, rodapé e números de página                                           */
/* ----------------------------------------------------------------------------------------- */

function removeHeadersFooters(pages) {
  const key = (t) => t.toLowerCase().replace(/\d+/g, "#").replace(/\s+/g, " ").trim();
  const inMargin = (line, page) => line.top < page.height * 0.1 || line.bottom > page.height * 0.9;
  const counts = new Map();
  for (const page of pages) {
    const seen = new Set(page.lines.filter((l) => inMargin(l, page)).map((l) => key(l.text)));
    for (const k of seen) counts.set(k, (counts.get(k) || 0) + 1);
  }
  const minRepeat = Math.max(2, Math.ceil(pages.length * 0.5));
  let removed = 0;
  for (const page of pages) {
    page.lines = page.lines.filter((l) => {
      if (!inMargin(l, page)) return true;
      const drop = PAGE_NUMBER_RE.test(l.text.trim()) || (pages.length >= 3 && counts.get(key(l.text)) >= minRepeat);
      if (drop) removed++;
      return !drop;
    });
  }
  return removed;
}

/* ----------------------------------------------------------------------------------------- */
/* 4. Colunas: em páginas com duas colunas de texto, lê a da esquerda e depois a da direita   */
/* ----------------------------------------------------------------------------------------- */

function findGutter(lines) {
  if (lines.length < 12) return null;
  const left = Math.min(...lines.map((l) => l.x0)), right = Math.max(...lines.map((l) => l.x1));
  const width = right - left;
  if (width < 200) return null;
  const STEP = 2, bins = new Array(Math.ceil(width / STEP) + 1).fill(0);
  for (const l of lines) for (const s of l.segments) {
    for (let b = Math.floor((s.x0 - left) / STEP); b <= Math.floor((s.x1 - left) / STEP); b++) bins[b]++;
  }
  const limit = Math.max(1, lines.length * 0.04);
  let best = null;
  for (let b = Math.floor(bins.length * 0.3); b < bins.length * 0.7; b++) {
    if (bins[b] > limit) continue;
    let e = b;
    while (e + 1 < bins.length && bins[e + 1] <= limit) e++;
    if (!best || e - b > best.e - best.b) best = { b, e };
    b = e;
  }
  if (!best || (best.e - best.b + 1) * STEP < 10) return null;
  const gutter = { x0: left + best.b * STEP, x1: left + (best.e + 1) * STEP };
  // os dois lados precisam ter texto corrido (linhas longas), senão é só uma tabela
  const long = (s) => s.x1 - s.x0 > width * 0.25;
  const leftCount = lines.filter((l) => l.segments.some((s) => s.x1 <= gutter.x0 + 1 && long(s))).length;
  const rightCount = lines.filter((l) => l.segments.some((s) => s.x0 >= gutter.x1 - 1 && long(s))).length;
  if (leftCount < 5 || rightCount < 5 || leftCount < lines.length * 0.25 || rightCount < lines.length * 0.25) return null;
  return gutter;
}

function orderByColumns(lines) {
  const gutter = findGutter(lines);
  if (!gutter) return [lines];
  const flows = [];
  let leftCol = [], rightCol = [];
  const flush = () => {
    if (leftCol.length) flows.push(leftCol);
    if (rightCol.length) flows.push(rightCol);
    leftCol = []; rightCol = [];
  };
  for (const line of lines) {
    const crosses = line.segments.some((s) => s.x0 < gutter.x0 - 1 && s.x1 > gutter.x1 + 1);
    if (crosses) { flush(); flows.push([line]); continue; } // título ou figura que ocupa a largura toda
    const l = line.segments.filter((s) => s.x1 <= (gutter.x0 + gutter.x1) / 2);
    const r = line.segments.filter((s) => s.x1 > (gutter.x0 + gutter.x1) / 2);
    if (l.length) leftCol.push(lineFrom(l, line.baseline));
    if (r.length) rightCol.push(lineFrom(r, line.baseline));
  }
  flush();
  // junta fluxos vizinhos de uma linha só (títulos) com o que vem depois, para manter a ordem
  return flows;
}

/* ----------------------------------------------------------------------------------------- */
/* 5. Tabelas                                                                                  */
/* ----------------------------------------------------------------------------------------- */

function detectTable(lines, start) {
  const first = lines[start];
  if (first.segments.length < 2) return null;
  const anchors = first.segments.map((s) => ({ x0: s.x0, x1: s.x1 }));
  const tol = first.size * 1.5;
  const matchCol = (s) => anchors.findIndex((a) => Math.abs(s.x0 - a.x0) <= tol || (s.x0 < a.x1 && s.x1 > a.x0));
  const rows = [first];
  let j = start + 1;
  for (; j < lines.length; j++) {
    const line = lines[j], prev = lines[j - 1];
    if (line.top - prev.bottom > Math.max(line.size, prev.size) * 2.2) break;
    if (line.segments.length >= 2) {
      const matched = line.segments.filter((s) => matchCol(s) >= 0).length;
      if (matched < line.segments.length - 1 || matched < 1) break;
      for (const s of line.segments) {
        const k = matchCol(s);
        if (k >= 0) { anchors[k].x0 = Math.min(anchors[k].x0, s.x0); anchors[k].x1 = Math.max(anchors[k].x1, s.x1); }
        else if (anchors.length < 12) anchors.push({ x0: s.x0, x1: s.x1 });
      }
      rows.push(line);
    } else if (line.x0 > anchors[0].x1 + 2 && matchCol(line.segments[0]) > 0) {
      rows.push(line); // continuação de uma célula que quebrou de linha
    } else break;
  }
  const realRows = rows.filter((r) => r.segments.length >= 2).length;
  if (realRows < 2 || anchors.length < 2) return null;

  anchors.sort((a, b) => a.x0 - b.x0);
  const colOf = (s) => {
    let k = anchors.findIndex((a) => s.x0 < a.x1 && s.x1 > a.x0);
    if (k < 0) k = anchors.reduce((best, a, i) => (Math.abs(a.x0 - s.x0) < Math.abs(anchors[best].x0 - s.x0) ? i : best), 0);
    return k;
  };
  const table = [];
  for (const line of rows) {
    const isContinuation = line.segments.length === 1 && table.length;
    const cells = isContinuation ? table[table.length - 1] : anchors.map(() => []);
    for (const s of line.segments) {
      const cell = cells[colOf(s)];
      if (cell.length) cell.push({ text: " ", bold: false, italic: false, mono: false, link: null });
      cell.push(...s.runs);
    }
    if (!isContinuation) table.push(cells);
  }
  return { end: j, rows: table };
}

/* ----------------------------------------------------------------------------------------- */
/* 6. Formatação de texto (negrito, itálico, código, links)                                   */
/* ----------------------------------------------------------------------------------------- */

function formatRuns(runs, { plainBold = false, escapeStart = false } = {}) {
  // espaços soltos herdam o estilo do vizinho, para não gerar "**a** **b**"
  const merged = [];
  for (const r of runs) {
    if (!r.text) continue;
    const last = merged[merged.length - 1];
    if (last && (sameStyle(last, r) || (!r.text.trim() && !r.link))) last.text += r.text;
    else merged.push({ ...r });
  }
  let out = "";
  for (const r of merged) {
    const lead = r.text.match(/^\s*/)[0], trail = r.text.match(/\s*$/)[0];
    let core = r.text.trim();
    if (!core) { out += r.text; continue; }
    if (r.mono) {
      const ticks = core.includes("`") ? "``" : "`";
      core = `${ticks}${core}${ticks}`;
    } else {
      core = core.replace(/([*_`\\])/g, "\\$1");
      // no começo de um parágrafo, "1." ou "-" virariam lista: escapa
      if (escapeStart && !out) core = core.replace(/^([#>+-]|\d+)(\.?)(?=\s)/, (m, a, dot) => (dot ? `${a}\\.` : `\\${a}`));
      const bold = r.bold && !plainBold, italic = r.italic;
      const mark = bold && italic ? "***" : bold ? "**" : italic ? "*" : "";
      core = mark + core + mark;
    }
    if (r.link) core = `[${core}](${r.link.replace(/\)/g, "%29")})`;
    out += lead + core + trail;
  }
  return out.replace(/\s+/g, " ").trim();
}

/** Junta as linhas de um parágrafo, desfazendo a hifenização de fim de linha. */
function joinRuns(lines) {
  const runs = [];
  for (const line of lines) {
    const lineRuns = line.segments.flatMap((s, i) => (i ? [{ ...s.runs[0], text: " " }, ...s.runs] : s.runs)).map((r) => ({ ...r }));
    if (runs.length) {
      const last = runs[runs.length - 1];
      const firstText = lineRuns[0]?.text.trimStart() || "";
      if (/\p{L}-$/u.test(last.text.trimEnd()) && /^\p{Ll}/u.test(firstText)) {
        last.text = last.text.trimEnd().slice(0, -1);
        lineRuns[0].text = firstText;
      } else {
        runs.push({ ...last, text: " ", link: null });
      }
    }
    runs.push(...lineRuns);
  }
  return runs;
}

/* ----------------------------------------------------------------------------------------- */
/* 7. Classificar linhas e montar os blocos                                                    */
/* ----------------------------------------------------------------------------------------- */

function documentStats(pages) {
  const all = pages.flatMap((p) => p.lines);
  const bySize = new Map();
  for (const l of all) {
    const k = Math.round(l.size * 2) / 2;
    bySize.set(k, (bySize.get(k) || 0) + l.text.length);
  }
  const body = [...bySize.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || 10;

  // espaço normal entre linhas do texto (mediana)
  const gaps = [];
  for (const p of pages) for (let i = 1; i < p.lines.length; i++) {
    const a = p.lines[i - 1], b = p.lines[i];
    const d = b.baseline - a.baseline;
    if (Math.abs(a.size - body) < 1 && Math.abs(b.size - body) < 1 && d > 0 && d < body * 3) gaps.push(d);
  }
  gaps.sort((a, b) => a - b);
  const leading = gaps.length ? gaps[Math.floor(gaps.length / 2)] : body * 1.2;

  const isBig = (l) => l.text.length <= 150 && l.size / body >= 1.15;
  const sizes = [...new Set(all.filter(isBig).map((l) => Math.round(l.size)))].sort((a, b) => b - a);
  const levels = new Map(sizes.map((s, i) => [s, Math.min(i + 1, MAX_HEADING)]));
  const boldLevel = Math.min(sizes.length + 1, MAX_HEADING);
  return { body, leading, isBig, levels, boldLevel };
}

function classify(line, prev, stats, margin) {
  const text = line.text;
  const runs = line.segments.flatMap((s) => s.runs).filter((r) => r.text.trim());
  const allBold = runs.length > 0 && runs.every((r) => r.bold);
  const allMono = runs.length > 0 && runs.every((r) => r.mono);
  const allItalic = runs.length > 0 && runs.every((r) => r.italic);

  if (allMono && !stats.isBig(line)) return { type: "code" };
  if (stats.isBig(line)) return { type: "heading", level: stats.levels.get(Math.round(line.size)) };
  if (BULLET_RE.test(text)) return { type: "list", ordered: false };
  if (NUMBER_RE.test(text)) {
    // "1. Introdução" em negrito e curto é título numerado, não item de lista
    if (allBold && text.length < 90 && !SENTENCE_END_RE.test(text)) return { type: "heading", level: stats.boldLevel };
    return { type: "list", ordered: true };
  }
  const gapBefore = prev ? line.top - prev.bottom : Infinity;
  if (allBold && text.length < 90 && !/[.,;:]$/.test(text) && (gapBefore > stats.leading * 0.35 || !prev)) {
    return { type: "heading", level: stats.boldLevel };
  }
  if (allItalic && line.x0 > margin + stats.body * 1.8 && text.length > 20) return { type: "quote" };
  return { type: "text" };
}

function flowToBlocks(lines, stats, pageRight) {
  const blocks = [];
  // margem esquerda do texto normal (posição mais comum de início de linha)
  const starts = new Map();
  for (const l of lines) starts.set(Math.round(l.x0 / 2) * 2, (starts.get(Math.round(l.x0 / 2) * 2) || 0) + 1);
  const margin = [...starts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? 0;
  const right = Math.max(...lines.map((l) => l.x1), 0) || pageRight;

  let prev = null, prevKind = null;
  for (let i = 0; i < lines.length; i++) {
    const table = detectTable(lines, i);
    if (table) {
      blocks.push({ type: "table", rows: table.rows });
      i = table.end - 1; prev = lines[i]; prevKind = { type: "table" };
      continue;
    }
    const line = lines[i];
    const kind = classify(line, prev, stats, margin);
    const last = blocks[blocks.length - 1];
    const baselineGap = prev ? line.baseline - prev.baseline : Infinity;
    const closeToPrev = prev && baselineGap > 0 && baselineGap <= stats.leading * 1.35 * (line.size / stats.body);

    if (kind.type === "heading") {
      // título que quebrou em duas linhas
      if (last?.type === "heading" && last.level === kind.level && prevKind?.type === "heading" && closeToPrev) last.lines.push(line);
      else blocks.push({ type: "heading", level: kind.level, lines: [line] });
    } else if (kind.type === "code") {
      if (last?.type === "code" && prevKind?.type === "code" && baselineGap < stats.leading * 2.5) last.lines.push(line);
      else blocks.push({ type: "code", lines: [line] });
    } else if (kind.type === "list") {
      const level = Math.max(0, Math.min(4, Math.round((line.x0 - margin) / (stats.body * 1.6))));
      blocks.push({ type: "list", ordered: kind.ordered, level, lines: [line], x0: line.x0 });
    } else {
      const isCont = (type) => last?.type === type && closeToPrev;
      if (last?.type === "list" && closeToPrev && line.x0 > last.x0 + stats.body * 0.4) {
        last.lines.push(line); // continuação do item de lista (alinhada ao texto do item)
      } else if (kind.type === "quote" && isCont("quote")) {
        last.lines.push(line);
      } else if (kind.type === "text" && isCont("paragraph") && !startsNewParagraph(line, prev, margin, right, stats)) {
        last.lines.push(line);
      } else {
        blocks.push({ type: kind.type === "quote" ? "quote" : "paragraph", lines: [line] });
      }
    }
    prev = line; prevKind = kind;
  }
  return blocks;
}

function startsNewParagraph(line, prev, margin, right, stats) {
  if (Math.abs(line.size - prev.size) > stats.body * 0.15) return true;
  const indent = line.x0 - margin, prevIndent = prev.x0 - margin;
  if (indent > stats.body * 0.8 && prevIndent < stats.body * 0.4) return true; // recuo de primeira linha
  // linha anterior terminou bem antes da margem direita e com fim de frase
  if (prev.x1 < right - stats.body * 5 && SENTENCE_END_RE.test(prev.text)) return true;
  return false;
}

/* ----------------------------------------------------------------------------------------- */
/* 8. Blocos -> Markdown                                                                       */
/* ----------------------------------------------------------------------------------------- */

function codeText(lines, body) {
  const minX = Math.min(...lines.map((l) => l.x0));
  const charW = body * 0.6;
  return lines.map((l) => " ".repeat(Math.max(0, Math.round((l.x0 - minX) / charW))) + l.text).join("\n");
}

function blockToMarkdown(block, stats) {
  switch (block.type) {
    case "heading": {
      const runs = joinRuns(block.lines);
      return "#".repeat(block.level) + " " + formatRuns(runs, { plainBold: true });
    }
    case "code":
      return codeBlock(codeText(block.lines, stats.body));
    case "table":
      return markdownTable(block.rows.map((row, i) => row.map((cell) => formatRuns(cell, { plainBold: i === 0 }))));
    case "list": {
      const text = formatRuns(joinRuns(block.lines));
      const indent = "  ".repeat(block.level);
      if (block.ordered) {
        const m = text.match(/^\\?\(?([\w]{1,4})[.)]\s*/);
        const label = m && /^\d+$/.test(m[1]) ? `${m[1]}.` : m ? `${m[1]})` : "1.";
        return `${indent}${/^\d/.test(label) ? label : "-"} ${/^\d/.test(label) ? text.slice(m?.[0].length || 0) : text}`;
      }
      return `${indent}- ${text.replace(/^\\?[•◦▪▫●○■□►▸‣⁃–—·*\-\uf0b7\uf0a7\uf076\uf0d8\uf0fc\uf06c\uf0a8]\s*/, "")}`;
    }
    case "quote":
      return "> " + formatRuns(joinRuns(block.lines));
    default: {
      const runs = joinRuns(block.lines);
      // parágrafo inteiro em negrito não precisa de ** em tudo... mas mantém a ênfase
      return formatRuns(runs, { escapeStart: true });
    }
  }
}

function blocksToMarkdown(blocks, stats) {
  const out = [];
  let prevType = null;
  for (const block of blocks) {
    const md = blockToMarkdown(block, stats);
    if (!md.trim()) continue;
    const tight = block.type === "list" && prevType === "list";
    if (out.length) out.push(tight ? "\n" : "\n\n");
    out.push(md);
    prevType = block.type;
  }
  return out.join("");
}

/* ----------------------------------------------------------------------------------------- */
/* 9. OCR para páginas escaneadas                                                              */
/* ----------------------------------------------------------------------------------------- */

async function ocrPage(page, onProgress) {
  const worker = await getOcrWorker(onProgress);
  const viewport = page.getViewport({ scale: 2.5 });
  const canvas = document.createElement("canvas");
  canvas.width = viewport.width; canvas.height = viewport.height;
  await page.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
  const { data } = await worker.recognize(canvas);
  return ocrTextToMarkdown(data.text);
}

export function ocrTextToMarkdown(text) {
  // Linhas longas seguidas formam um parágrafo; linhas curtas (formulários, listas, endereços)
  // ficam separadas, como no original.
  const blocks = text.split(/\n\s*\n/).map((p) => p.split("\n").map((l) => l.trim()).filter(Boolean)).filter((p) => p.length);
  const out = [];
  for (const lines of blocks) {
    const max = Math.max(...lines.map((l) => l.length));
    let current = "";
    lines.forEach((line, i) => {
      const prev = lines[i - 1];
      const joinable = prev && prev.length >= max * 0.7 && max > 40 && !/[.!?:]$/.test(prev);
      if (joinable) current = /\p{L}-$/u.test(current) && /^\p{Ll}/u.test(line) ? current.slice(0, -1) + line : `${current} ${line}`;
      else { if (current) out.push(current); current = line; }
    });
    if (current) out.push(current);
  }
  return out.map((p) => p.replace(/^[•◦▪●■]\s*/, "- ")).join("\n\n");
}

/* ----------------------------------------------------------------------------------------- */

export async function pdfToMarkdown(arrayBuffer, { onProgress = () => {}, ocr = true } = {}) {
  const pdfjs = await getPdfjs();
  const pdf = await pdfjs.getDocument({ data: arrayBuffer, isEvalSupported: false }).promise;
  const notes = [];
  try {
    const pages = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      onProgress(`lendo página ${n} de ${pdf.numPages}`);
      const page = await pdf.getPage(n);
      const data = await readPage(page, pdfjs.OPS);
      data.number = n;
      data.lines = buildLines(data);
      data.page = page;
      pages.push(data);
    }

    const removed = removeHeadersFooters(pages);
    if (removed) notes.push(`${removed} linha(s) de cabeçalho, rodapé ou número de página removida(s)`);
    const stats = documentStats(pages);

    const scanned = [];
    const pieces = [];
    for (const page of pages) {
      const chars = page.lines.reduce((s, l) => s + l.text.length, 0);
      if (chars < 15 && page.hasImages) {
        if (!ocr) continue;
        scanned.push(page.number);
        onProgress(`lendo texto da imagem da página ${page.number} (OCR)…`);
        const text = await ocrPage(page.page, (m) => {
          if (m.status === "recognizing text") onProgress(`OCR da página ${page.number}: ${Math.round(m.progress * 100)}%`);
          else if (m.status) onProgress(`preparando OCR (só na primeira vez)…`);
        });
        if (text.trim()) pieces.push({ md: text, blocks: null });
        continue;
      }
      const flows = orderByColumns(page.lines);
      const blocks = flows.flatMap((flow) => flowToBlocks(flow, stats, page.width));
      pieces.push({ blocks });
    }
    if (scanned.length) notes.push(`texto lido por OCR (imagem) na(s) página(s) ${scanned.join(", ")}: confira o resultado`);

    // parágrafo que continua na página seguinte: junta os dois
    const allBlocks = [];
    const mdParts = [];
    for (const piece of pieces) {
      if (!piece.blocks) {
        if (allBlocks.length) mdParts.push(blocksToMarkdown(allBlocks.splice(0), stats));
        mdParts.push(piece.md);
        continue;
      }
      const [first, ...rest] = piece.blocks;
      const last = allBlocks[allBlocks.length - 1];
      if (first && last?.type === "paragraph" && first.type === "paragraph" &&
          !SENTENCE_END_RE.test(last.lines[last.lines.length - 1].text) && /^\p{Ll}/u.test(first.lines[0].text)) {
        last.lines.push(...first.lines);
        allBlocks.push(...rest);
      } else {
        allBlocks.push(...piece.blocks);
      }
    }
    if (allBlocks.length) mdParts.push(blocksToMarkdown(allBlocks, stats));
    const markdown = mdParts.join("\n\n");
    if (!markdown.trim()) notes.push("nenhum texto encontrado no PDF");
    return { markdown, notes };
  } finally {
    await pdf.destroy();
  }
}

/** Renderiza as páginas do PDF como imagens (para converter PDF -> PNG/JPG). */
export async function pdfToImages(arrayBuffer, { scale = 2, type = "image/png", quality = 0.92, onProgress = () => {} } = {}) {
  const pdfjs = await getPdfjs();
  const pdf = await pdfjs.getDocument({ data: arrayBuffer, isEvalSupported: false }).promise;
  try {
    const images = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      onProgress(`gerando imagem da página ${n} de ${pdf.numPages}`);
      const page = await pdf.getPage(n);
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.width = viewport.width; canvas.height = viewport.height;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport }).promise;
      images.push(await new Promise((res) => canvas.toBlob(res, type, quality)));
    }
    return images;
  } finally {
    await pdf.destroy();
  }
}
