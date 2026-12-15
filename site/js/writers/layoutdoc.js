// Layout de PDF -> Word (.docx) que imita a página e continua editável.
//
// Cada página do PDF vira uma página do Word, do mesmo tamanho. O texto continua corrido (dá para
// editar e ele se reacomoda), mas cada parágrafo começa na mesma altura e no mesmo recuo do original,
// com a fonte, o tamanho, o negrito, o itálico, a cor e o espaçamento entre linhas do PDF.
//   - Coisas lado a lado (colunas, texto ao lado de imagem) ficam numa tabela sem bordas.
//   - Tabelas de verdade viram tabelas do Word, com bordas e o fundo de cada célula.
//   - Figuras (fotos, gráficos, diagramas) viram imagens no mesmo lugar.
//   - O que é só desenho (cor de fundo do slide, faixas, caixas atrás de títulos, linhas) vira uma
//     imagem de fundo atrás do texto, presa à página.
//   - Títulos (letras maiores) usam os estilos "Título 1/2/3", para o painel de navegação do Word.

import { getJSZip } from "../loader.js";
import { flowParagraphs, LIST_START } from "../readers/pdflayout.js";

const TW = 20;      // 1 pt em twips (unidade do Word)
const EMU = 12700;  // 1 pt em EMU (unidade das imagens)
const tw = (pt) => Math.round(pt * TW);

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, "");
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; };

/* Trechos de texto (runs) ------------------------------------------------------------------------- */

function rPr(r, fallbackColor) {
  const color = r.color || fallbackColor;
  const font = r.family ? `<w:rFonts w:ascii="${esc(r.family)}" w:hAnsi="${esc(r.family)}" w:cs="${esc(r.family)}" w:eastAsia="${esc(r.family)}"/>` : "";
  // subscrito/sobrescrito: o Word já diminui a letra, então o tamanho volta ao da linha
  const sz = Math.max(2, Math.round((r.size || 11) * (r.script ? 1.5 : 1) * 2));
  const va = r.script ? `<w:vertAlign w:val="${r.script === "sub" ? "subscript" : "superscript"}"/>` : "";
  return `<w:rPr>${font}${r.bold ? "<w:b/><w:bCs/>" : ""}${r.italic ? "<w:i/><w:iCs/>" : ""}${color && color !== "000000" ? `<w:color w:val="${color}"/>` : ""}<w:sz w:val="${sz}"/><w:szCs w:val="${sz}"/>${va}</w:rPr>`;
}

function runsXml(runs, fallbackColor) {
  const merged = [];
  for (const r of runs) {
    const prev = merged[merged.length - 1];
    if (prev && prev.family === r.family && prev.size === r.size && prev.bold === r.bold && prev.italic === r.italic && prev.script === r.script && (prev.color || fallbackColor) === (r.color || fallbackColor)) prev.text += r.text;
    else merged.push({ ...r });
  }
  return merged.filter((r) => r.text).map((r) => `<w:r>${rPr(r, fallbackColor)}<w:t xml:space="preserve">${esc(r.text)}</w:t></w:r>`).join("");
}

/* Parágrafos -------------------------------------------------------------------------------------- */

const TINY = '<w:rPr><w:sz w:val="2"/><w:szCs w:val="2"/></w:rPr>';

function para({ style, pageBreak, frame, shd, before = 0, line, auto = false, ind, jc, body = "", mark = "", sectPr = "" }) {
  const spacing = line
    ? `<w:spacing w:before="${tw(before)}" w:after="0" w:line="${auto ? 240 : Math.max(20, tw(line))}" w:lineRule="${auto ? "auto" : "exact"}"/>`
    : `<w:spacing w:before="${tw(before)}" w:after="0"/>`;
  let indXml = "";
  if (ind) {
    const parts = [];
    if (ind.left) parts.push(`w:left="${tw(ind.left)}"`);
    if (ind.right) parts.push(`w:right="${tw(ind.right)}"`);
    if (ind.first > 0.5) parts.push(`w:firstLine="${tw(ind.first)}"`);
    else if (ind.first < -0.5) parts.push(`w:hanging="${tw(-ind.first)}"`);
    if (parts.length) indXml = `<w:ind ${parts.join(" ")}/>`;
  }
  return `<w:p><w:pPr>${style ? `<w:pStyle w:val="${style}"/>` : ""}${pageBreak ? "<w:pageBreakBefore/>" : ""}${frame ? `<w:framePr w:w="${tw(frame.w)}" w:hSpace="0" w:wrap="around" w:vAnchor="page" w:hAnchor="page" w:x="${tw(frame.x)}" w:y="${tw(frame.y)}"/>` : ""}${shd ? `<w:shd w:val="clear" w:color="auto" w:fill="${shd}"/>` : ""}${spacing}${indXml}${jc && jc !== "left" ? `<w:jc w:val="${jc}"/>` : ""}${mark}${sectPr}</w:pPr>${body}</w:p>`;
}

/** Parágrafo quase invisível (1 pt): segura quebras de página, o fundo e espaços antes de tabelas. */
const spacer = (height, extra = {}) => para({ line: Math.max(1, height), mark: TINY, ...extra });

/* Imagens ----------------------------------------------------------------------------------------- */

function graphic(rid, w, h, id) {
  return `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${id}" name="Imagem ${id}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${w}" cy="${h}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic>`;
}

function inlineImage(ctx, blob, wPt, hPt) {
  const { rid, id } = ctx.addMedia(blob);
  const w = Math.round(wPt * EMU), h = Math.round(hPt * EMU);
  return `<w:r>${TINY}<w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${w}" cy="${h}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:docPr id="${id}" name="Imagem ${id}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/></wp:cNvGraphicFramePr>${graphic(rid, w, h, id)}</wp:inline></w:drawing></w:r>`;
}

/** Imagem presa à página, atrás do texto (o fundo do slide/página). */
function backgroundImage(ctx, blob, wPt, hPt) {
  const { rid, id } = ctx.addMedia(blob);
  const w = Math.round(wPt * EMU), h = Math.round(hPt * EMU);
  return `<w:r>${TINY}<w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="0" behindDoc="1" locked="1" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="page"><wp:posOffset>0</wp:posOffset></wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>0</wp:posOffset></wp:positionV><wp:extent cx="${w}" cy="${h}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapNone/><wp:docPr id="${id}" name="Fundo ${id}"/><wp:cNvGraphicFramePr/>${graphic(rid, w, h, id)}</wp:anchor></w:drawing></w:r>`;
}

/** Imagem presa à página na posição exata (não empurra o texto). */
function placedImage(ctx, blob, x, y, wPt, hPt) {
  const { rid, id } = ctx.addMedia(blob);
  const w = Math.round(wPt * EMU), h = Math.round(hPt * EMU);
  return `<w:r>${TINY}<w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="${251659264 + id}" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="page"><wp:posOffset>${Math.round(x * EMU)}</wp:posOffset></wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>${Math.round(y * EMU)}</wp:posOffset></wp:positionV><wp:extent cx="${w}" cy="${h}"/><wp:effectExtent l="0" t="0" r="0" b="0"/><wp:wrapNone/><wp:docPr id="${id}" name="Imagem ${id}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" noChangeAspect="1"/></wp:cNvGraphicFramePr>${graphic(rid, w, h, id)}</wp:anchor></w:drawing></w:r>`;
}

/** Rodapé/número de página: num quadro na posição exata, fora do fluxo (nunca empurra a página). */
function framedText(el, page, ctx) {
  const b = el.block;
  const first = b.lineBoxes[0];
  const L = first.size * 1.2;
  const w = Math.min(page.width - 4, (b.x1 - b.x0) * 1.15 + 12);
  const x = b.align === "center" ? (b.x0 + b.x1) / 2 - w / 2 : b.align === "right" ? b.x1 - w : b.x0;
  const frame = { x: clamp(x, 0, page.width - w), y: Math.max(0, first.baseline - L + first.size * 0.21), w };
  return flowParagraphs(b).map((g, i) => para({ frame, line: L, jc: b.align, before: 0,
    shd: ctx.hasBackground ? null : b.fill, body: runsXml(g.runs, b.color) })).join("");
}

/* Títulos ----------------------------------------------------------------------------------------- */

function headingRules(pages) {
  const bySize = new Map();
  for (const p of pages) for (const b of p.blocks) if (!b.table) for (const l of b.lines) for (const r of l) {
    const k = Math.round(r.size * 2) / 2;
    bySize.set(k, (bySize.get(k) || 0) + r.text.length);
  }
  const body = [...bySize.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || 11;
  const big = [...bySize.keys()].filter((s) => s >= body * 1.3).sort((a, b) => b - a);
  return (runs, nLines) => {
    const text = runs.map((r) => r.text).join("").trim();
    if (!text || text.length > 160 || nLines > 3 || LIST_START.test(text)) return null;
    const size = Math.max(...runs.map((r) => r.size));
    if (size >= body * 1.3) return `Heading${Math.min(2, big.indexOf(Math.round(size * 2) / 2) + 1) || 2}`;
    const bold = runs.every((r) => r.bold || !r.text.trim());
    if (bold && size >= body && text.length < 90 && nLines === 1 && !/[.:;,]$/.test(text)) return "Heading3";
    return null;
  };
}

/* Elementos da página ----------------------------------------------------------------------------- */

const isMono = (b) => b.lines.flat().some((r) => /mono|courier|consol|menlo|inconsolata|code/i.test(r.family));

/**
 * Pedaço de uma linha que ficou separado do bloco por causa de um recuo grande (código indentado,
 * por exemplo): volta para a linha do bloco, com espaços no lugar do recuo.
 */
function mergeStrays(blocks) {
  const out = [];
  for (const e of [...blocks].sort((a, b) => b.lines.length - a.lines.length)) {
    if (e.lines.length === 1 && !e.tableId) {
      const host = out.find((b) => !b.tableId && b !== e && e.x0 > b.x0 && e.x0 < b.x1 + 2 &&
        b.lineBoxes.some((l) => Math.abs(l.baseline - e.baseline) < e.size * 0.4 && l.x1 < e.x0 + 1));
      if (host && (isMono(host) || e.x1 <= host.x1 + 2)) {
        const k = host.lineBoxes.findIndex((l) => Math.abs(l.baseline - e.baseline) < e.size * 0.4 && l.x1 < e.x0 + 1);
        const box = host.lineBoxes[k];
        const n = isMono(host) ? Math.max(1, Math.round((e.x0 - box.x1) / (e.size * 0.6))) : 1;
        const last = host.lines[k][host.lines[k].length - 1];
        host.lines[k] = [...host.lines[k], { ...last, text: " ".repeat(n) }, ...e.lines[0]];
        host.lineBoxes[k] = { ...box, x1: e.x1 };
        host.x1 = Math.max(host.x1, e.x1);
        continue;
      }
    }
    out.push(e);
  }
  return out;
}

function elementsOf(page) {
  const els = [];
  const tables = new Map();
  for (const b of mergeStrays(page.blocks)) {
    if (b.tableId) { if (!tables.has(b.tableId)) tables.set(b.tableId, []); tables.get(b.tableId).push(b); continue; }
    els.push({ kind: "text", x0: b.x0, x1: b.x1, top: b.top, bottom: b.bottom, block: b });
  }
  for (const cells of tables.values()) els.push({ kind: "table", cells,
    x0: Math.min(...cells.map((c) => c.x0)), x1: Math.max(...cells.map((c) => c.x1)),
    top: Math.min(...cells.map((c) => c.top)), bottom: Math.max(...cells.map((c) => c.bottom)) });
  for (const im of page.images) els.push({ kind: "image", x0: im.x0, x1: im.x1, top: im.top, bottom: im.bottom, image: im });
  return els;
}

/** Espaço antes de um elemento (encolhido se a página não couber). */
const gapBefore = (ctx, top, y) => {
  const g = Math.max(0, top - y);
  ctx.gaps += g;
  return g * ctx.gapScale;
};

function textXml(el, frame, y, ctx) {
  const b = el.block;
  const groups = flowParagraphs(b);
  const baselines = b.lineBoxes.map((l) => l.baseline);
  const steps = baselines.slice(1).map((v, i) => v - baselines[i]).filter((d) => d > 0);
  const pitch = steps.length ? median(steps) : null;
  // texto justificado: as linhas (menos a última de cada parágrafo) terminam todas no mesmo lugar
  const rights = b.lineBoxes.map((l) => l.x1);
  const justified = b.align === "left" && b.lineBoxes.length >= 3 &&
    Math.max(...rights.slice(0, -1)) - Math.min(...rights.slice(0, -1)) < 3;
  let xml = "";
  for (const g of groups) {
    const boxes = b.lineBoxes.slice(g.from, g.to + 1);
    const first = boxes[0];
    const size = first.size;
    const L = pitch && pitch < size * 3 ? Math.max(pitch, size * 1.15) : size * 1.2;
    const top = first.baseline - L + size * 0.21;
    const before = gapBefore(ctx, top, y);
    y = y + before + boxes.length * L;

    const x0 = Math.min(...boxes.map((l) => l.x0)), x1 = Math.max(...boxes.map((l) => l.x1));
    const w = x1 - x0, single = boxes.length === 1;
    const room = frame.x1 - frame.x0;
    const overflow = single ? ctx.rightRoom : 0; // uma linha só pode invadir um pouco a margem, para não quebrar
    let ind, jc = b.align;
    if (b.align === "center") {
      const cx = (x0 + x1) / 2, half = w / 2 * 1.12 + 4;
      ind = Math.abs(cx - (frame.x0 + frame.x1) / 2) < room * 0.03 ? { left: 0, right: 0 }
        : { left: Math.max(0, cx - half - frame.x0), right: clamp(frame.x1 - (cx + half), -overflow, room) };
    } else if (b.align === "right") {
      ind = { left: Math.max(0, x0 - frame.x0 - w * 0.15 - 6), right: Math.max(0, frame.x1 - x1) };
    } else {
      const slack = single ? Math.max(10, w * 0.15) : Math.max(4, w * (justified ? 0.015 : 0.04));
      const second = boxes[1] || first;
      ind = { left: Math.max(0, second.x0 - frame.x0), first: first.x0 - second.x0,
        right: clamp(frame.x1 - (x1 + slack), -overflow, room) };
      if (ind.left + ind.first < 0) ind.first = -ind.left;
      if (justified && g.to < b.lines.length - 1) jc = "both";
    }
    const style = b.table ? null : ctx.heading(g.runs, boxes.length);
    xml += para({ style, shd: ctx.hasBackground ? null : b.fill, before, line: L, ind, jc, body: runsXml(g.runs, b.color) });
  }
  return { xml, y };
}

function imageXml(el, frame, y, ctx) {
  const room = frame.x1 - frame.x0;
  let w = el.x1 - el.x0, h = el.bottom - el.top;
  if (w > room) { h *= room / w; w = room; }
  const before = gapBefore(ctx, el.top, y);
  const left0 = ctx.limit - (y + before) - 2;
  if (h > left0 && left0 > 40) { w *= left0 / h; h = left0; }
  const left = clamp(el.x0 - frame.x0, 0, room - w);
  const xml = para({ before, line: 1, auto: true, ind: { left }, mark: TINY, body: inlineImage(ctx, el.image.blob, w, h) });
  return { xml, y: y + before + h + 1 };
}

const tblPr = ({ width, indent, borders }) => {
  const line = (side) => `<w:${side} w:val="${borders ? "single" : "nil"}" w:sz="4" w:space="0" w:color="A6A6A6"/>`;
  return `<w:tblPr><w:tblW w:w="${tw(width)}" w:type="dxa"/>${indent ? `<w:tblInd w:w="${tw(indent)}" w:type="dxa"/>` : ""}<w:tblBorders>${["top", "left", "bottom", "right", "insideH", "insideV"].map(line).join("")}</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="${borders ? 57 : 0}" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="${borders ? 57 : 0}" w:type="dxa"/></w:tblCellMar><w:tblLook w:val="0000"/></w:tblPr>`;
};

/** Tabela de verdade: uma célula por item, colunas e linhas como no PDF. */
function tableXml(el, frame, y, ctx) {
  const cells = [...el.cells].sort((a, b) => a.baseline - b.baseline || a.x0 - b.x0);
  const rows = [];
  for (const c of cells) {
    const row = rows.find((r) => Math.abs(r.baseline - c.baseline) < c.size * 0.5);
    if (row) row.cells.push(c); else rows.push({ baseline: c.baseline, top: c.top, cells: [c] });
  }
  rows.sort((a, b) => a.top - b.top);
  const starts = [];
  for (const x of cells.map((c) => c.x0).sort((a, b) => a - b)) if (!starts.length || x - starts[starts.length - 1] > 6) starts.push(x);
  const room = frame.x1 - frame.x0;
  const indent = clamp(starts[0] - frame.x0 - 3, 0, room - 40);
  let widths = starts.map((s, i) => (i + 1 < starts.length ? starts[i + 1] : Math.max(el.x1 + 6, s + 30)) - s);
  const total = widths.reduce((a, b) => a + b, 0);
  if (total > room - indent) widths = widths.map((w) => w * (room - indent) / total);
  const colOf = (x) => { let best = 0; starts.forEach((s, i) => { if (Math.abs(s - x) < Math.abs(starts[best] - x)) best = i; }); return best; };

  const before = gapBefore(ctx, el.top - 3, y);
  let xml = before >= 1 ? spacer(before) : "";
  let height = 0;
  const trs = rows.map((row, ri) => {
    const h = ri + 1 < rows.length ? rows[ri + 1].top - row.top : row.cells.reduce((m, c) => Math.max(m, c.bottom), 0) - row.top + 4;
    height += h;
    row.cells.sort((a, b) => a.x0 - b.x0);
    // cada item na sua coluna; dois itens na mesma coluna ficam na mesma célula
    const slots = [];
    for (const c of row.cells) {
      const prev = slots[slots.length - 1];
      const next = prev ? prev.start + prev.span : 0;
      const start = Math.max(next, colOf(c.x0));
      if (start >= starts.length) { prev.blocks.push(c); continue; }
      const end = clamp(starts.filter((x) => x < c.x1 - 4).length, start + 1, starts.length);
      if (start > next) slots.push({ start: next, span: start - next, blocks: [] });
      slots.push({ start, span: end - start, blocks: [c] });
    }
    const used = slots.length ? slots[slots.length - 1].start + slots[slots.length - 1].span : 0;
    if (used < starts.length) slots.push({ start: used, span: starts.length - used, blocks: [] });
    const tcs = slots.map(({ start, span, blocks }) => {
      const w = widths.slice(start, start + span).reduce((a, b) => a + b, 0);
      const paras = blocks.length ? blocks.flatMap((block) => flowParagraphs(block).map((g) => para({
        line: 1, auto: true, jc: block.align, body: runsXml(g.runs, block.color) }))).join("") : para({ mark: TINY });
      const fill = blocks[0]?.fill;
      return `<w:tc><w:tcPr><w:tcW w:w="${tw(w)}" w:type="dxa"/>${span > 1 ? `<w:gridSpan w:val="${span}"/>` : ""}${fill ? `<w:shd w:val="clear" w:color="auto" w:fill="${fill}"/>` : ""}<w:vAlign w:val="center"/></w:tcPr>${paras}</w:tc>`;
    }).join("");
    return `<w:tr><w:trPr><w:trHeight w:val="${tw(Math.max(8, h))}" w:hRule="atLeast"/></w:trPr>${tcs}</w:tr>`;
  });
  const width = widths.reduce((a, b) => a + b, 0);
  xml += `<w:tbl>${tblPr({ width, indent, borders: el.cells.some((c) => c.ruled) })}<w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${tw(w)}"/>`).join("")}</w:tblGrid>${trs.join("")}</w:tbl>`;
  xml += spacer(1);
  return { xml, y: y + before + height + 1 };
}

/** Coisas lado a lado: uma tabela sem bordas, uma célula por coluna. */
function columnsXml(cols, frame, y, ctx, depth) {
  const room = frame.x1 - frame.x0;
  const bandTop = Math.min(...cols.flatMap((c) => c.els.map((e) => e.top)));
  const before = gapBefore(ctx, bandTop - 8, y);
  let xml = before >= 1 ? spacer(before) : "";
  const y0 = y + before + (before >= 1 ? 0 : 0);
  const indent = clamp(cols[0].x0 - frame.x0, 0, room * 0.8);
  const bounds = cols.map((c, i) => ({ x0: Math.max(frame.x0 + indent, c.x0), x1: i + 1 < cols.length ? cols[i + 1].x0 : frame.x1 }));
  // a última coluna vai até a margem; as outras, até o começo da próxima
  let yEnd = y0;
  const tcs = cols.map((c, i) => {
    const inner = { x0: bounds[i].x0, x1: bounds[i].x1 - (i + 1 < cols.length ? 4 : 0) };
    const out = stackXml(c.els, inner, y0, ctx, depth + 1);
    yEnd = Math.max(yEnd, out.y);
    const body = out.xml.endsWith("</w:p>") ? out.xml : out.xml + para({ mark: TINY });
    return `<w:tc><w:tcPr><w:tcW w:w="${tw(bounds[i].x1 - bounds[i].x0)}" w:type="dxa"/></w:tcPr>${body}</w:tc>`;
  });
  const widths = bounds.map((b) => b.x1 - b.x0);
  xml += `<w:tbl>${tblPr({ width: widths.reduce((a, b) => a + b, 0), indent, borders: false })}<w:tblGrid>${widths.map((w) => `<w:gridCol w:w="${tw(w)}"/>`).join("")}</w:tblGrid><w:tr><w:trPr><w:cantSplit/></w:trPr>${tcs.join("")}</w:tr></w:tbl>`;
  xml += spacer(1);
  return { xml, y: yEnd + 1 };
}

/** Empilha os elementos de cima para baixo; o que está lado a lado vira colunas. */
function stackXml(els, frame, y, ctx, depth = 0) {
  const sorted = [...els].sort((a, b) => a.top - b.top || a.x0 - b.x0);
  const bands = [];
  for (const e of sorted) {
    const band = bands[bands.length - 1];
    if (band && e.top < band.bottom - 2) { band.els.push(e); band.bottom = Math.max(band.bottom, e.bottom); }
    else bands.push({ els: [e], bottom: e.bottom });
  }
  let xml = "";
  const emit = (e) => {
    const out = e.kind === "text" ? textXml(e, frame, y, ctx) : e.kind === "image" ? imageXml(e, frame, y, ctx) : tableXml(e, frame, y, ctx);
    xml += out.xml; y = out.y;
  };
  for (const band of bands) {
    if (band.els.length === 1) { emit(band.els[0]); continue; }
    const cols = [];
    for (const e of [...band.els].sort((a, b) => a.x0 - b.x0)) {
      const col = cols.find((c) => e.x0 < c.x1 - 1 && e.x1 > c.x0 + 1);
      if (col) { col.els.push(e); col.x0 = Math.min(col.x0, e.x0); col.x1 = Math.max(col.x1, e.x1); } else cols.push({ x0: e.x0, x1: e.x1, els: [e] });
    }
    // colunas que acabaram se sobrepondo depois de crescer viram uma só
    cols.sort((a, b) => a.x0 - b.x0);
    for (let i = 1; i < cols.length; i++) if (cols[i].x0 < cols[i - 1].x1 - 1) {
      cols[i - 1].els.push(...cols[i].els); cols[i - 1].x1 = Math.max(cols[i - 1].x1, cols[i].x1); cols.splice(i--, 1);
    }
    if (cols.length === 1 || depth >= 2) { for (const e of [...band.els].sort((a, b) => a.top - b.top)) emit(e); continue; }
    const out = columnsXml(cols, frame, y, ctx, depth);
    xml += out.xml; y = out.y;
  }
  return { xml, y };
}

/* Documento ---------------------------------------------------------------------------------------- */

function sections(pages) {
  const out = [];
  for (const [i, p] of pages.entries()) {
    const prev = out[out.length - 1];
    if (prev && Math.abs(prev.width - p.width) < 2 && Math.abs(prev.height - p.height) < 2) prev.pages.push({ ...p, number: i + 1 });
    else out.push({ width: p.width, height: p.height, pages: [{ ...p, number: i + 1 }] });
  }
  for (const s of out) {
    const all = s.pages.flatMap((p) => [...p.blocks, ...p.images]);
    if (!all.length) { s.margin = { left: 56, right: 56, top: 56, bottom: 56 }; continue; }
    s.margin = {
      left: clamp(Math.min(...all.map((e) => e.x0)) - 2, 10, 90),
      right: clamp(s.width - Math.max(...all.map((e) => e.x1)) - 2, 10, 90),
      top: clamp(Math.min(...all.map((e) => e.top)) - 12, 8, 72),
      bottom: clamp(Math.min(...s.pages.map((p) => p.height - Math.max(0, ...[...p.blocks.filter((b) => !(b.top > p.height * 0.9 && b.lines.length <= 2)), ...p.images]
        .map((e) => e.bottom)))) - 6, 8, 60),
    };
  }
  return out;
}

const sectPrXml = (s) => `<w:sectPr><w:pgSz w:w="${tw(s.width)}" w:h="${tw(s.height)}"${s.width > s.height ? ' w:orient="landscape"' : ""}/><w:pgMar w:top="${tw(s.margin.top)}" w:right="${tw(s.margin.right)}" w:bottom="${tw(s.margin.bottom)}" w:left="${tw(s.margin.left)}" w:header="0" w:footer="0" w:gutter="0"/><w:cols w:space="0"/></w:sectPr>`;

const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri" w:eastAsia="Calibri"/><w:sz w:val="22"/><w:szCs w:val="22"/><w:lang w:val="pt-BR"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:widowControl w:val="0"/><w:spacing w:after="0" w:line="240" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>${[1, 2, 3].map((n) => `<w:style w:type="paragraph" w:styleId="Heading${n}"><w:name w:val="heading ${n}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/><w:pPr><w:outlineLvl w:val="${n - 1}"/></w:pPr></w:style>`).join("")}<w:style w:type="table" w:default="1" w:styleId="TableNormal"><w:name w:val="Normal Table"/><w:tblPr><w:tblInd w:w="0" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="108" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="108" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style></w:styles>`;

/** pages: resultado de pdfToLayout(..., { background: true }). Devolve um Blob .docx. */
export async function layoutToDocx(pages, { title = "" } = {}) {
  const JSZip = await getJSZip();
  const zip = new JSZip();
  const media = [];
  let drawingId = 0;
  // imagens iguais (o fundo que se repete em todos os slides, por exemplo) são guardadas uma vez só
  const keys = new Map();
  const blobs = pages.flatMap((p) => [p.background?.blob, ...p.images.map((im) => im.blob)]).filter(Boolean);
  await Promise.all(blobs.map(async (b) => {
    const digest = await crypto.subtle.digest("SHA-256", await b.arrayBuffer());
    keys.set(b, [...new Uint8Array(digest)].map((x) => x.toString(16).padStart(2, "0")).join(""));
  }));
  const ctx = {
    heading: headingRules(pages),
    addMedia(blob) {
      const key = keys.get(blob);
      let k = media.findIndex((m) => m.key === key);
      if (k < 0) {
        const ext = blob.type === "image/jpeg" ? "jpeg" : "png";
        media.push({ blob, key, name: `image${media.length + 1}.${ext}` });
        k = media.length - 1;
      }
      return { rid: `rIdImg${k + 1}`, id: ++drawingId };
    },
  };

  let body = "";
  const secs = sections(pages);
  secs.forEach((s, si) => {
    const frame = { x0: s.margin.left, x1: s.width - s.margin.right };
    ctx.rightRoom = Math.max(0, s.margin.right - 6);
    const limit = s.height - s.margin.bottom;
    ctx.limit = limit;
    s.pages.forEach((p, pi) => {
      ctx.hasBackground = !!p.background?.blob;
      const all = elementsOf(p);
      // rodapés vão para quadros; imagens que não cabem bem no fluxo ficam presas à página
      const footers = all.filter((e) => e.kind === "text" && e.top > p.height * 0.9 && e.block.lines.length <= 2);
      let els = all.filter((e) => !footers.includes(e));
      const room = limit - s.margin.top;
      const alone = (e) => !els.some((o) => o !== e && o.top < e.bottom - 2 && o.bottom > e.top + 2);
      const placed = els.filter((e) => e.kind === "image" &&
        !(alone(e) && e.x0 >= frame.x0 - 4 && e.x1 <= frame.x1 + 4 && e.bottom - e.top <= room * 0.7));
      els = els.filter((e) => !placed.includes(e));
      // monta; se passar do fim da página, encolhe os espaços entre os elementos e monta de novo
      const snap = [media.length, drawingId];
      const build = (scale) => {
        media.length = snap[0]; drawingId = snap[1];
        ctx.gapScale = scale; ctx.gaps = 0;
        const pinned = (ctx.hasBackground ? backgroundImage(ctx, p.background.blob, p.width, p.height) : "") +
          placed.map((e) => placedImage(ctx, e.image.blob, e.x0, e.top, e.x1 - e.x0, e.bottom - e.top)).join("");
        const start = spacer(1, { pageBreak: pi > 0, body: pinned }) + footers.map((e) => framedText(e, p, ctx)).join("");
        const out = stackXml(els, frame, s.margin.top + 1, ctx);
        // o quadro do rodapé precisa de um parágrafo comum depois dele, na mesma página
        return { xml: start + (out.xml || spacer(1)), y: out.y };
      };
      let page = build(1);
      if (page.y > limit && ctx.gaps > 0) page = build(clamp(1 - (page.y - limit + 4) / ctx.gaps, 0.2, 1));
      body += page.xml;
    });
    if (si < secs.length - 1) body += spacer(1, { sectPr: sectPrXml(s) });
  });
  if (!body.includes("<w:t ") && !media.length) throw new Error("O PDF não tem texto nem imagens para levar para o Word.");

  const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';
  zip.file("word/document.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${NS}><w:body>${body}${sectPrXml(secs[secs.length - 1])}</w:body></w:document>`);
  zip.file("word/styles.xml", STYLES);
  zip.file("word/settings.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:defaultTabStop w:val="708"/><w:characterSpacingControl w:val="doNotCompress"/><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`);
  for (const m of media) zip.file(`word/media/${m.name}`, m.blob);
  zip.file("word/_rels/document.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdStyles" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/><Relationship Id="rIdSettings" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" Target="settings.xml"/>${media.map((m, i) => `<Relationship Id="rIdImg${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${m.name}"/>`).join("")}</Relationships>`);
  zip.file("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/><Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`);
  zip.file("_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`);
  zip.file("docProps/core.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${esc(title)}</dc:title><dc:creator>md-converter</dc:creator></cp:coreProperties>`);
  return zip.generateAsync({ type: "blob", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });
}
