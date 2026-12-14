// Planilhas: XLSX/XLSM (Excel), ODS (LibreOffice) e CSV/TSV.
// Resultado: [{ name, rows: string[][] }] (uma entrada por aba).

import { getJSZip } from "../loader.js";
import { markdownTable } from "../markdown.js";

const parseXml = (text) => new DOMParser().parseFromString(text, "application/xml");
const byTag = (el, tag) => Array.from(el.getElementsByTagName(tag));
const attr = (el, name) => el?.getAttribute(name) ?? null;
const MAX_REPEAT = 500; // ODS repete linhas/colunas vazias até o fim da planilha (1 milhão!)

/** Remove linhas e colunas vazias do fim. */
function trimRows(rows) {
  rows = rows.map((r) => r.map((c) => (c == null ? "" : String(c))));
  while (rows.length && rows[rows.length - 1].every((c) => !c.trim())) rows.pop();
  const width = Math.max(0, ...rows.map((r) => {
    let w = r.length;
    while (w && !r[w - 1].trim()) w--;
    return w;
  }));
  return rows.map((r) => Array.from({ length: width }, (_, i) => r[i] ?? ""));
}

/* CSV ---------------------------------------------------------------------------------------- */

export function parseCsv(text, delimiter) {
  if (!delimiter) {
    const sample = text.split("\n").slice(0, 10).join("\n");
    const count = (d) => sample.split(d).length;
    delimiter = ["\t", ";", ","].sort((a, b) => count(b) - count(a))[0];
  }
  const rows = [];
  let row = [], field = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field === "") quoted = true;
    else if (ch === delimiter) { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += ch;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return trimRows(rows);
}

/* XLSX --------------------------------------------------------------------------------------- */

const colIndex = (ref) => {
  const letters = ref.replace(/\d+/g, "");
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
};

const BUILTIN_DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 45, 46, 47]);

function excelDate(serial, withTime) {
  const ms = Math.round((serial - 25569) * 86400 * 1000); // 25569 = dias entre 1900 e 1970
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, "0");
  const date = `${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}`;
  return withTime ? `${date} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}` : date;
}

const cleanNumber = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? String(parseFloat(n.toPrecision(15))) : v;
};

export async function readXlsx(arrayBuffer) {
  const JSZip = await getJSZip();
  const zip = await JSZip.loadAsync(arrayBuffer);
  const read = async (p) => (zip.file(p) ? parseXml(await zip.file(p).async("string")) : null);
  const workbook = await read("xl/workbook.xml");
  if (!workbook) throw new Error("Este arquivo não parece ser uma planilha do Excel.");
  const rels = await read("xl/_rels/workbook.xml.rels");
  const relTarget = new Map(byTag(rels, "Relationship").map((r) => {
    const t = attr(r, "Target");
    return [attr(r, "Id"), t.startsWith("/") ? t.slice(1) : `xl/${t}`];
  }));

  const sst = await read("xl/sharedStrings.xml");
  const shared = sst ? byTag(sst, "si").map((si) => byTag(si, "t").map((t) => t.textContent).join("")) : [];

  // quais estilos de célula são datas
  const styles = await read("xl/styles.xml");
  const customDate = new Set();
  if (styles) for (const f of byTag(styles, "numFmt")) {
    if (/[dmy]/i.test((attr(f, "formatCode") || "").replace(/"[^"]*"|\[[^\]]*\]/g, ""))) customDate.add(Number(attr(f, "numFmtId")));
  }
  const xfs = styles ? byTag(byTag(styles, "cellXfs")[0] || styles, "xf").map((xf) => Number(attr(xf, "numFmtId") || 0)) : [];
  const isDate = (s) => s != null && (BUILTIN_DATE_FORMATS.has(xfs[s]) || customDate.has(xfs[s]));

  const sheets = [];
  for (const sh of byTag(workbook, "sheet")) {
    if (attr(sh, "state") === "hidden") continue;
    const doc = await read(relTarget.get(attr(sh, "r:id")));
    if (!doc) continue;
    const rows = [];
    for (const row of byTag(doc, "row")) {
      const r = Number(attr(row, "r") || rows.length + 1) - 1;
      if (r > 100000) break;
      const cells = rows[r] = rows[r] || [];
      byTag(row, "c").forEach((c, k) => {
        const ref = attr(c, "r");
        const col = ref ? colIndex(ref) : k;
        const type = attr(c, "t");
        const v = byTag(c, "v")[0]?.textContent ?? "";
        let value;
        if (type === "s") value = shared[Number(v)] ?? "";
        else if (type === "inlineStr") value = byTag(c, "t").map((t) => t.textContent).join("");
        else if (type === "b") value = v === "1" ? "VERDADEIRO" : "FALSO";
        else if (type === "str" || type === "e") value = v;
        else if (v !== "" && isDate(Number(attr(c, "s")))) value = excelDate(Number(v), Number(v) % 1 !== 0);
        else value = v === "" ? "" : cleanNumber(v);
        cells[col] = value;
      });
    }
    sheets.push({ name: attr(sh, "name") || `Planilha ${sheets.length + 1}`, rows: trimRows(Array.from(rows, (r) => Array.from(r || [], (c) => c ?? ""))) });
  }
  return sheets;
}

/* ODS ---------------------------------------------------------------------------------------- */

export async function readOds(arrayBuffer) {
  const JSZip = await getJSZip();
  const zip = await JSZip.loadAsync(arrayBuffer);
  const content = parseXml(await zip.file("content.xml").async("string"));
  return byTag(content, "table:table").map((table, i) => {
    const rows = [];
    for (const row of byTag(table, "table:table-row")) {
      const cells = [];
      for (const cell of Array.from(row.childNodes).filter((n) => n.nodeName === "table:table-cell" || n.nodeName === "table:covered-table-cell")) {
        const type = attr(cell, "office:value-type");
        let value = byTag(cell, "text:p").map((p) => p.textContent).join(" ");
        if (type === "float" || type === "percentage" || type === "currency") value = value || cleanNumber(attr(cell, "office:value"));
        const repeat = Math.min(Number(attr(cell, "table:number-columns-repeated") || 1), value ? MAX_REPEAT : 1);
        for (let k = 0; k < repeat; k++) cells.push(value);
      }
      const repeat = Math.min(Number(attr(row, "table:number-rows-repeated") || 1), cells.some((c) => c) ? MAX_REPEAT : 1);
      for (let k = 0; k < repeat; k++) rows.push(cells);
    }
    return { name: attr(table, "table:name") || `Planilha ${i + 1}`, rows: trimRows(rows) };
  });
}

/* Planilha -> Markdown ----------------------------------------------------------------------- */

export function sheetsToMarkdown(sheets) {
  const parts = [];
  for (const sheet of sheets) {
    if (!sheet.rows.length) continue;
    if (sheets.length > 1) parts.push(`## ${sheet.name}`);
    parts.push(markdownTable(sheet.rows));
  }
  return parts.join("\n\n") + "\n";
}
