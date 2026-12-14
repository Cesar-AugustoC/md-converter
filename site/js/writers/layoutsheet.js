// Layout de PDF -> Excel (.xlsx) que imita a página: cada bloco de texto vira uma célula (mesclada
// quando ocupa mais de uma coluna/linha) na mesma posição, com a fonte, o tamanho, o negrito, a cor
// e o fundo originais; tabelas viram uma célula por item (números como números); imagens ficam
// por cima da planilha, no mesmo lugar.

import { getJSZip } from "../loader.js";
import { isNumericText } from "../readers/pdflayout.js";
import { asNumber } from "./sheet.js";

const MAX_COLS = 26;          // acima disso, a página vai para uma aba nova
const PAGE_GAP = 18;          // linha vazia entre uma página e outra (pt)
const MAX_ROW = 400;          // o Excel não aceita linhas com mais de 409 pt
const EMU = 12700;            // 1 pt em EMU (unidade das imagens no Excel)

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");
const colName = (i) => { let s = ""; i++; while (i) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };

/** Agrupa posições próximas. Devolve as posições representativas, em ordem. */
function cluster(values, tol) {
  const v = [...values].sort((a, b) => a - b);
  const groups = [];
  for (const x of v) {
    const g = groups[groups.length - 1];
    if (g && x - g.max <= tol) { g.sum += x; g.n++; g.max = x; } else groups.push({ sum: x, n: 1, max: x, min: x });
  }
  return groups.map((g) => g.min);
}
const nearest = (edges, x) => {
  let best = 0;
  for (let i = 1; i < edges.length; i++) if (Math.abs(edges[i] - x) < Math.abs(edges[best] - x)) best = i;
  return best;
};

// a célula vai até o fim do bloco com uma folga: se tivesse a largura exata do texto, o Excel
// quebraria a linha antes (ou cortaria o texto), porque mede as letras um pouco diferente do PDF
const spans = () => true;
const rightEdge = (e) => (e.blob || e.table ? e.x1 : e.x1 + Math.max(8, (e.x1 - e.x0) * 0.1));

/** Primeira divisão depois de x (para o fim de um bloco: nunca cortar antes do texto acabar). */
const ceilIndex = (edges, x) => {
  for (let i = 0; i < edges.length; i++) if (edges[i] >= x - 2) return i;
  return edges.length - 1;
};

function columnEdges(pages) {
  const xs = pages.flatMap((p) => [...p.blocks, ...p.images].flatMap((e) => [e.x0, rightEdge(e)]));
  if (!xs.length) return [0, 100];
  for (const tol of [4, 7, 11, 16, 24, 36]) {
    const edges = cluster(xs, tol);
    if (edges.length - 1 <= MAX_COLS || tol === 36) return edges;
  }
  return cluster(xs, 36);
}

/** Divide as páginas em abas: páginas seguidas ficam juntas enquanto a grade de colunas couber. */
function groupPages(pages) {
  const sheets = [];
  let cur = [];
  for (const [i, p] of pages.entries()) {
    const page = { ...p, number: i + 1 };
    if (!p.blocks.length && !p.images.length) continue;
    if (cur.length && columnEdges([...cur, page]).length - 1 > MAX_COLS) { sheets.push(cur); cur = []; }
    cur.push(page);
  }
  if (cur.length) sheets.push(cur);
  return sheets;
}

/* Estilos ------------------------------------------------------------------------------------------ */

function styleBook() {
  const fonts = ['<font><sz val="11"/><name val="Calibri"/><family val="2"/></font>'];
  const fills = ['<fill><patternFill patternType="none"/></fill>', '<fill><patternFill patternType="gray125"/></fill>'];
  const borders = ['<border><left/><right/><top/><bottom/><diagonal/></border>',
    '<border><left style="thin"><color rgb="FFBFB6A3"/></left><right style="thin"><color rgb="FFBFB6A3"/></right><top style="thin"><color rgb="FFBFB6A3"/></top><bottom style="thin"><color rgb="FFBFB6A3"/></bottom><diagonal/></border>'];
  const xfs = ['<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>'];
  const index = (list, xml) => { let i = list.indexOf(xml); if (i < 0) { list.push(xml); i = list.length - 1; } return i; };
  const fontXml = (f) => `<font>${f.bold ? "<b/>" : ""}${f.italic ? "<i/>" : ""}<sz val="${f.size}"/>${f.color && f.color !== "000000" ? `<color rgb="FF${f.color}"/>` : ""}<name val="${esc(f.family || "Calibri")}"/></font>`;
  return {
    font: (f) => index(fonts, fontXml(f)),
    // a ordem dos elementos é exigida pelo Excel: rFont, b, i, color, sz
    rPr: (f) => `<rPr><rFont val="${esc(f.family || "Calibri")}"/>${f.bold ? "<b/>" : ""}${f.italic ? "<i/>" : ""}${f.color && f.color !== "000000" ? `<color rgb="FF${f.color}"/>` : ""}<sz val="${f.size}"/></rPr>`,
    xf({ font, fill, h = "left", v = "top", wrap = true, border = false }) {
      const fontId = font ? index(fonts, fontXml(font)) : 0;
      const fillId = fill ? index(fills, `<fill><patternFill patternType="solid"><fgColor rgb="FF${fill}"/><bgColor indexed="64"/></patternFill></fill>`) : 0;
      return index(xfs, `<xf numFmtId="0" fontId="${fontId}" fillId="${fillId}" borderId="${border ? 1 : 0}" xfId="0" applyFont="1"${fill ? ' applyFill="1"' : ""}${border ? ' applyBorder="1"' : ""} applyAlignment="1"><alignment horizontal="${h}" vertical="${v}"${wrap ? ' wrapText="1"' : ""}/></xf>`);
    },
    xml: () => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="${fonts.length}">${fonts.join("")}</fonts><fills count="${fills.length}">${fills.join("")}</fills><borders count="${borders.length}">${borders.join("")}</borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${xfs.length}">${xfs.join("")}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
  };
}

/** Fonte "principal" do bloco: a dos caracteres em maioria. */
function mainFont(block) {
  const count = new Map();
  for (const line of block.lines) for (const r of line) {
    const key = JSON.stringify([r.family, r.size, r.bold, r.italic]);
    count.set(key, (count.get(key) || 0) + r.text.length);
  }
  const [family, size, bold, italic] = JSON.parse([...count.entries()].sort((a, b) => b[1] - a[1])[0][0]);
  return { family, size, bold, italic, color: block.color };
}

/**
 * Junta as linhas de um parágrafo numa só (o Excel quebra de novo na largura da célula).
 * Mantém a quebra antes de itens de lista e depois de linhas curtas (quebra intencional).
 */
const LIST_START = /^([•◦▪▫●○■□►▸‣⁃–—·*\-\uf0b7\uf0a7]|\(?\d{1,3}[.)]|\(?[a-z][.)])\s/;
function flowLines(block) {
  if (block.table || block.lines.length < 2) return block.lines;
  const width = (i) => block.lineBoxes[i].x1 - block.lineBoxes[i].x0;
  const full = Math.max(...block.lineBoxes.map((b) => b.x1 - b.x0));
  const out = [block.lines[0].map((r) => ({ ...r }))];
  for (let i = 1; i < block.lines.length; i++) {
    const line = block.lines[i];
    const first = line.map((r) => r.text).join("");
    const prevShort = width(i - 1) < full * 0.7;
    if (LIST_START.test(first) || prevShort) { out.push(line.map((r) => ({ ...r }))); continue; }
    const cur = out[out.length - 1];
    const last = cur[cur.length - 1];
    if (/[A-Za-zÀ-ÿ]-$/.test(last.text) && /^\p{Ll}/u.test(first)) last.text = last.text.slice(0, -1); // hifenização
    else last.text += " ";
    cur.push(...line.map((r) => ({ ...r })));
  }
  return out;
}

/* Uma aba ------------------------------------------------------------------------------------------ */

function buildSheet(pages, styles, imageStart) {
  const xEdges = columnEdges(pages);
  const left = xEdges[0];

  // empilha as páginas: cada uma começa logo abaixo da anterior
  const yValues = [];
  const placed = [];
  let offset = 0;
  for (const p of pages) {
    const els = [...p.blocks, ...p.images];
    const top = Math.min(...els.map((e) => e.top)), bottom = Math.max(...els.map((e) => e.bottom));
    const shift = offset - top;
    for (const e of els) {
      placed.push({ e, top: e.top + shift, bottom: e.bottom + shift, image: !!e.blob });
      yValues.push(e.top + shift, e.bottom + shift);
    }
    offset += bottom - top + PAGE_GAP;
  }
  let yEdges = cluster(yValues, 2.5);
  // linhas altas demais são divididas (limite do Excel)
  const split = [];
  for (let i = 0; i < yEdges.length; i++) {
    split.push(yEdges[i]);
    if (i + 1 < yEdges.length) for (let y = yEdges[i] + MAX_ROW; y < yEdges[i + 1] - 3; y += MAX_ROW) split.push(y);
  }
  yEdges = split;
  // garante que o fim da última página tenha uma linha
  const heights = yEdges.slice(0, -1).map((y, i) => Math.max(1, yEdges[i + 1] - y));
  const widths = xEdges.slice(0, -1).map((x, i) => Math.max(1, xEdges[i + 1] - x));

  // a célula de início de cada bloco fica reservada: nenhuma mesclagem pode passar por cima dela
  const anchors = new Set(placed.filter((p) => !p.image).map(({ e, top }) =>
    `${Math.min(nearest(yEdges, top), yEdges.length - 2)},${Math.min(nearest(xEdges, e.x0), xEdges.length - 2)}`));
  const cells = new Map(); // "r,c" -> xml
  const taken = new Set();
  const merges = [];
  const drawings = [];
  for (const { e, top, bottom, image } of placed) {
    const c0 = nearest(xEdges, e.x0);
    const r0 = nearest(yEdges, top);
    if (image) {
      drawings.push({ col: Math.min(c0, widths.length - 1), row: Math.min(r0, heights.length - 1),
        dx: Math.max(0, e.x0 - xEdges[c0]), dy: Math.max(0, top - yEdges[r0]),
        w: e.x1 - e.x0, h: e.bottom - e.top, blob: e.blob, id: imageStart + drawings.length });
      continue;
    }
    const c1 = !spans(e) ? c0 : Math.max(c0, ceilIndex(xEdges, rightEdge(e)) - 1), r1 = Math.max(r0, ceilIndex(yEdges, bottom - 2) - 1);
    const cr0 = Math.min(r0, heights.length - 1), cc0 = Math.min(c0, widths.length - 1);
    const key = `${cr0},${cc0}`;
    if (taken.has(key)) {
      // dois blocos caíram na mesma célula: junta o texto
      const prev = cells.get(key);
      if (prev) prev.block.lines.push(...e.lines);
      continue;
    }
    let rr1 = Math.min(r1, heights.length - 1), cc1 = Math.min(c1, widths.length - 1);
    // não pode mesclar por cima de outra célula já usada
    const free = (ra, rb, ca, cb) => {
      for (let r = ra; r <= rb; r++) for (let c = ca; c <= cb; c++) {
        const k = `${r},${c}`;
        if (taken.has(k) || (k !== key && anchors.has(k))) return false;
      }
      return true;
    };
    while (!free(cr0, rr1, cc0, cc1) && (rr1 > cr0 || cc1 > cc0)) { if (rr1 > cr0) rr1--; else cc1--; }
    for (let r = cr0; r <= rr1; r++) for (let c = cc0; c <= cc1; c++) taken.add(`${r},${c}`);
    if (rr1 > cr0 || cc1 > cc0) merges.push(`${colName(cc0)}${cr0 + 1}:${colName(cc1)}${rr1 + 1}`);
    cells.set(key, { block: e, r: cr0, c: cc0, r1: rr1 });
  }

  // altura mínima: o Excel precisa de ~1,25× o tamanho da letra por linha de texto
  for (const cell of cells.values()) {
    const span = cell.r1 ?? cell.r;
    const need = cell.block.lines.reduce((s, l) => s + Math.max(...l.map((x) => x.size)) * 1.22, 0) + 2;
    let have = 0;
    for (let r = cell.r; r <= span; r++) have += heights[r];
    if (have < need) heights[span] = Math.min(409, heights[span] + need - have);
  }

  // células em XML
  const rows = new Map();
  for (const { block, r, c } of cells.values()) {
    const font = mainFont(block);
    const single = block.lines.length === 1;
    const flow = flowLines(block);
    const text = flow.map((l) => l.map((x) => x.text).join("")).join("\n");
    const s = styles.xf({ font, fill: block.fill, h: block.align, v: block.table || single ? "center" : "top", border: block.table, wrap: !single });
    const ref = `${colName(c)}${r + 1}`;
    let xml;
    if (single && isNumericText(text) && asNumber(text) != null && !/%$/.test(text.trim())) {
      xml = `<c r="${ref}" s="${s}"><v>${asNumber(text)}</v></c>`;
    } else {
      const runs = flow.flatMap((l, i) => (i ? [{ ...l[0], text: "\n" }, ...l] : l));
      const mixed = runs.some((x) => x.bold !== font.bold || x.italic !== font.italic || x.size !== font.size || x.family !== font.family);
      const body = mixed
        ? runs.map((x) => `<r>${styles.rPr({ ...x, color: block.color })}<t xml:space="preserve">${esc(x.text)}</t></r>`).join("")
        : `<t xml:space="preserve">${esc(text)}</t>`;
      xml = `<c r="${ref}" s="${s}" t="inlineStr"><is>${body}</is></c>`;
    }
    if (!rows.has(r)) rows.set(r, []);
    rows.get(r).push({ c, xml });
  }
  // fundo também nas células cobertas pela mesclagem (o Excel pinta pela célula de cima)
  const sheetRows = heights.map((h, r) => {
    const list = (rows.get(r) || []).sort((a, b) => a.c - b.c).map((x) => x.xml).join("");
    return `<row r="${r + 1}" ht="${Math.min(409, h).toFixed(2)}" customHeight="1">${list}</row>`;
  }).join("");

  const cols = widths.map((pt, i) => {
    const px = pt / 0.75;
    const w = px < 12 ? px / 12 : (px - 5) / 7;
    return `<col min="${i + 1}" max="${i + 1}" width="${Math.max(0.1, w).toFixed(4)}" customWidth="1"/>`;
  }).join("");

  const xml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><sheetViews><sheetView workbookViewId="0" showGridLines="0"/></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols>${cols}</cols><sheetData>${sheetRows}</sheetData>${merges.length ? `<mergeCells count="${merges.length}">${merges.map((m) => `<mergeCell ref="${m}"/>`).join("")}</mergeCells>` : ""}<pageMargins left="0.4" right="0.4" top="0.4" bottom="0.4" header="0.2" footer="0.2"/><pageSetup paperSize="9" orientation="${widths.reduce((a, b) => a + b, 0) > 600 ? "landscape" : "portrait"}" fitToWidth="1" fitToHeight="0"/>${drawings.length ? '<drawing r:id="rId1"/>' : ""}</worksheet>`;
  return { xml, drawings, left };
}

function drawingXml(drawings) {
  const anchors = drawings.map((d, k) => `<xdr:oneCellAnchor><xdr:from><xdr:col>${d.col}</xdr:col><xdr:colOff>${Math.round(d.dx * EMU)}</xdr:colOff><xdr:row>${d.row}</xdr:row><xdr:rowOff>${Math.round(d.dy * EMU)}</xdr:rowOff></xdr:from><xdr:ext cx="${Math.round(d.w * EMU)}" cy="${Math.round(d.h * EMU)}"/><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${k + 2}" name="Imagem ${k + 1}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="rId${k + 1}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${Math.round(d.w * EMU)}" cy="${Math.round(d.h * EMU)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:oneCellAnchor>`).join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${anchors}</xdr:wsDr>`;
}

/** pages: resultado de pdfToLayout. Devolve um Blob .xlsx. */
export async function layoutToXlsx(pages, { title = "" } = {}) {
  const JSZip = await getJSZip();
  const zip = new JSZip();
  const styles = styleBook();
  const groups = groupPages(pages);
  if (!groups.length) throw new Error("O PDF não tem texto nem imagens para levar para a planilha.");

  const sheetEntries = [];
  let imageCount = 0;
  groups.forEach((group, i) => {
    const { xml, drawings } = buildSheet(group, styles, imageCount + 1);
    const n = i + 1;
    const first = group[0].number, last = group[group.length - 1].number;
    const name = first === last ? `Página ${first}` : `Páginas ${first}-${last}`;
    zip.file(`xl/worksheets/sheet${n}.xml`, xml);
    if (drawings.length) {
      zip.file(`xl/worksheets/_rels/sheet${n}.xml.rels`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing${n}.xml"/></Relationships>`);
      zip.file(`xl/drawings/drawing${n}.xml`, drawingXml(drawings));
      zip.file(`xl/drawings/_rels/drawing${n}.xml.rels`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${drawings.map((d, k) => {
        const ext = d.blob.type === "image/jpeg" ? "jpeg" : "png";
        zip.file(`xl/media/image${d.id}.${ext}`, d.blob);
        return `<Relationship Id="rId${k + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/image${d.id}.${ext}"/>`;
      }).join("")}</Relationships>`);
      imageCount += drawings.length;
    }
    sheetEntries.push({ n, name, drawings: drawings.length > 0 });
  });

  zip.file("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>${sheetEntries.map((s) => `<Override PartName="/xl/worksheets/sheet${s.n}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>${s.drawings ? `<Override PartName="/xl/drawings/drawing${s.n}.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>` : ""}`).join("")}</Types>`);
  zip.file("_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`);
  zip.file("docProps/core.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${esc(title)}</dc:title><dc:creator>md-converter</dc:creator></cp:coreProperties>`);
  zip.file("xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheetEntries.map((s) => `<sheet name="${esc(s.name)}" sheetId="${s.n}" r:id="rId${s.n}"/>`).join("")}</sheets></workbook>`);
  zip.file("xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheetEntries.map((s) => `<Relationship Id="rId${s.n}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${s.n}.xml"/>`).join("")}<Relationship Id="rId${sheetEntries.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`);
  zip.file("xl/styles.xml", styles.xml());
  return zip.generateAsync({ type: "blob", mimeType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
}
