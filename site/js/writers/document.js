// Markdown -> HTML, TXT, DOCX (Word) e PDF.
// Todos partem do Markdown, então as edições feitas na aba "Markdown" valem para qualquer saída.

import { getDocx, getMarked, getPdfMake } from "../loader.js";

const decodeEntities = (s) => {
  const t = document.createElement("textarea");
  t.innerHTML = s;
  return t.value;
};

async function lex(markdown) {
  const marked = await getMarked();
  return marked.lexer(markdown);
}

/** Tokens inline do marked -> trechos com estilo. */
function inlineRuns(tokens = [], style = {}) {
  const runs = [];
  for (const t of tokens) {
    switch (t.type) {
      case "text": case "escape":
        if (t.tokens?.length) runs.push(...inlineRuns(t.tokens, style));
        else runs.push({ ...style, text: decodeEntities(t.text) });
        break;
      case "strong": runs.push(...inlineRuns(t.tokens, { ...style, bold: true })); break;
      case "em": runs.push(...inlineRuns(t.tokens, { ...style, italic: true })); break;
      case "del": runs.push(...inlineRuns(t.tokens, { ...style, strike: true })); break;
      case "codespan": runs.push({ ...style, code: true, text: decodeEntities(t.text) }); break;
      case "link": runs.push(...inlineRuns(t.tokens, { ...style, link: t.href })); break;
      case "br": runs.push({ ...style, text: "\n" }); break;
      case "image": runs.push({ ...style, italic: true, text: `[imagem: ${t.text || t.href}]` }); break;
      case "html": runs.push({ ...style, text: decodeEntities(t.text.replace(/<[^>]+>/g, "")) }); break;
      default: if (t.text) runs.push({ ...style, text: decodeEntities(t.text) });
    }
  }
  return runs;
}

const runsText = (runs) => runs.map((r) => r.text).join("");
const tableRows = (t) => [t.header.map((c) => inlineRuns(c.tokens)), ...t.rows.map((r) => r.map((c) => inlineRuns(c.tokens)))];

/* HTML ---------------------------------------------------------------------------------------- */

export const DOCUMENT_CSS = `
  body { font: 16px/1.65 Georgia, "Times New Roman", serif; color: #222; max-width: 760px; margin: 40px auto; padding: 0 20px; }
  h1, h2, h3, h4 { font-family: system-ui, sans-serif; line-height: 1.25; }
  a { color: #7f011f; }
  table { border-collapse: collapse; margin: 1em 0; }
  th, td { border: 1px solid #ccc; padding: 6px 10px; text-align: left; vertical-align: top; }
  th { background: #f3f0ea; }
  code { background: #f3f0ea; padding: 1px 4px; border-radius: 3px; font-size: .9em; }
  pre { background: #f6f4ef; padding: 12px; border-radius: 6px; overflow: auto; }
  pre code { background: none; padding: 0; }
  blockquote { margin: 1em 0; padding-left: 14px; border-left: 3px solid #c6a15b; color: #555; }
  img { max-width: 100%; }`;

export async function markdownToHtmlBody(markdown) {
  const marked = await getMarked();
  return marked.parse(markdown, { gfm: true });
}

export async function markdownToHtmlFile(markdown, title) {
  const body = await markdownToHtmlBody(markdown);
  const safeTitle = title.replace(/[<>&]/g, "");
  return new Blob([`<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${safeTitle}</title>
<style>${DOCUMENT_CSS}</style>
</head>
<body>
${body}
</body>
</html>
`], { type: "text/html;charset=utf-8" });
}

/* TXT ----------------------------------------------------------------------------------------- */

export async function markdownToText(markdown) {
  const out = [];
  const walk = (tokens, indent = "") => {
    for (const t of tokens) {
      switch (t.type) {
        case "heading": out.push(indent + runsText(inlineRuns(t.tokens)), ""); break;
        case "paragraph": out.push(indent + runsText(inlineRuns(t.tokens)), ""); break;
        case "list":
          t.items.forEach((item, i) => {
            const mark = t.ordered ? `${(t.start || 1) + i}.` : "-";
            const text = item.tokens.filter((sub) => sub.type !== "list").map((sub) => runsText(inlineRuns(sub.tokens || [sub]))).join(" ");
            out.push(`${indent}${mark} ${text}`);
            for (const sub of item.tokens) if (sub.type === "list") { const n = out.length; walk([sub], indent + "   "); if (out[out.length - 1] === "" && out.length > n) out.pop(); }
          });
          out.push("");
          break;
        case "table":
          for (const row of tableRows(t)) out.push(indent + row.map(runsText).join("\t"));
          out.push("");
          break;
        case "code": out.push(...t.text.split("\n").map((l) => indent + "    " + l), ""); break;
        case "blockquote": walk(t.tokens, indent + "  "); break;
        case "hr": out.push(indent + "-".repeat(40), ""); break;
        case "html": out.push(indent + t.text.replace(/<[^>]+>/g, "").trim(), ""); break;
        default: break;
      }
    }
  };
  walk(await lex(markdown));
  return new Blob([out.join("\n").replace(/\n{3,}/g, "\n\n").trim() + "\n"], { type: "text/plain;charset=utf-8" });
}

/* DOCX ---------------------------------------------------------------------------------------- */

export async function markdownToDocx(markdown, title) {
  const d = await getDocx();
  const tokens = await lex(markdown);
  let listInstance = 0;

  const textRuns = (runs, extra = {}) => {
    const out = [];
    let linkBuf = null;
    const flush = () => { if (linkBuf) { out.push(new d.ExternalHyperlink({ link: linkBuf.href, children: linkBuf.children })); linkBuf = null; } };
    for (const r of runs) {
      const parts = r.text.split("\n");
      const children = parts.map((text, i) => new d.TextRun({
        text, break: i > 0 ? 1 : undefined,
        bold: r.bold || extra.bold, italics: r.italic || extra.italic, strike: r.strike,
        font: r.code ? "Consolas" : undefined, size: r.code ? 20 : undefined,
        shading: r.code ? { type: d.ShadingType.CLEAR, fill: "F2EFEA", color: "auto" } : undefined,
        style: r.link ? "Hyperlink" : undefined,
      }));
      if (r.link) {
        if (linkBuf && linkBuf.href !== r.link) flush();
        linkBuf ??= { href: r.link, children: [] };
        linkBuf.children.push(...children);
      } else { flush(); out.push(...children); }
    }
    flush();
    return out;
  };

  const blocks = (toks, ctx = {}) => {
    const out = [];
    const quote = ctx.quote ? { indent: { left: 567 }, border: { left: { style: d.BorderStyle.SINGLE, size: 12, color: "C6A15B", space: 8 } } } : {};
    for (const t of toks) {
      switch (t.type) {
        case "heading":
          out.push(new d.Paragraph({ heading: d.HeadingLevel[`HEADING_${Math.min(t.depth, 6)}`], children: textRuns(inlineRuns(t.tokens)) }));
          break;
        case "paragraph": case "text":
          out.push(new d.Paragraph({ children: textRuns(inlineRuns(t.tokens || [t]), { italic: ctx.quote }), spacing: { after: 120 }, ...quote }));
          break;
        case "list": {
          const instance = ++listInstance;
          t.items.forEach((item, itemIndex) => {
            let first = true;
            for (const [subIndex, sub] of item.tokens.entries()) {
              if (sub.type === "list") { out.push(...blocks([sub], { ...ctx, level: (ctx.level || 0) + 1 })); continue; }
              const runs = textRuns(inlineRuns(sub.tokens || [sub]));
              const level = Math.min(ctx.level || 0, 4);
              // respiro depois do último item da lista principal
              const last = !ctx.level && itemIndex === t.items.length - 1 && !item.tokens.slice(subIndex + 1).some((x) => x.type === "list");
              out.push(new d.Paragraph({
                children: runs,
                spacing: { after: last ? 160 : 40 },
                ...(first ? (t.ordered ? { numbering: { reference: "numerada", level, instance } } : { bullet: { level } }) : { indent: { left: 720 * (level + 1) } }),
              }));
              first = false;
            }
          });
          break;
        }
        case "table": {
          const rows = tableRows(t);
          const cols = Math.max(...rows.map((r) => r.length));
          out.push(new d.Table({
            width: { size: 100, type: d.WidthType.PERCENTAGE },
            rows: rows.map((row, i) => new d.TableRow({
              tableHeader: i === 0,
              children: Array.from({ length: cols }, (_, k) => new d.TableCell({
                shading: i === 0 ? { type: d.ShadingType.CLEAR, fill: "F3F0EA", color: "auto" } : undefined,
                children: [new d.Paragraph({ children: textRuns(row[k] || [], { bold: i === 0 }) })],
              })),
            })),
          }));
          out.push(new d.Paragraph({ children: [] }));
          break;
        }
        case "code":
          for (const line of t.text.split("\n")) {
            out.push(new d.Paragraph({
              spacing: { before: 0, after: 0 },
              shading: { type: d.ShadingType.CLEAR, fill: "F6F4EF", color: "auto" },
              children: [new d.TextRun({ text: line || " ", font: "Consolas", size: 19 })],
            }));
          }
          out.push(new d.Paragraph({ children: [] }));
          break;
        case "blockquote": out.push(...blocks(t.tokens, { ...ctx, quote: true })); break;
        case "hr":
          out.push(new d.Paragraph({ children: [], border: { bottom: { style: d.BorderStyle.SINGLE, size: 6, color: "BBBBBB", space: 1 } } }));
          break;
        case "html": {
          const text = t.text.replace(/<[^>]+>/g, "").trim();
          if (text) out.push(new d.Paragraph({ children: [new d.TextRun(decodeEntities(text))] }));
          break;
        }
        default: break;
      }
    }
    return out;
  };

  const doc = new d.Document({
    title,
    styles: { default: { document: { run: { font: "Calibri", size: 22 } } } },
    numbering: {
      config: [{
        reference: "numerada",
        levels: [0, 1, 2, 3, 4].map((level) => ({
          level, format: d.LevelFormat.DECIMAL, text: `%${level + 1}.`, alignment: d.AlignmentType.START,
          style: { paragraph: { indent: { left: 720 * (level + 1), hanging: 360 } } },
        })),
      }],
    },
    sections: [{ children: blocks(tokens) }],
  });
  return d.Packer.toBlob(doc);
}

/* PDF ----------------------------------------------------------------------------------------- */

export async function markdownToPdf(markdown, title) {
  const pdfMake = await getPdfMake();
  const tokens = await lex(markdown);

  const text = (runs, extra = {}) => runs.map((r) => ({
    text: r.text,
    bold: r.bold || extra.bold || undefined,
    italics: r.italic || extra.italic || undefined,
    decoration: r.strike ? "lineThrough" : r.link ? "underline" : undefined,
    link: r.link || undefined,
    color: r.link ? "#7f011f" : undefined,
    background: r.code ? "#f2efea" : undefined,
    fontSize: r.code ? 9.5 : undefined,
  }));

  const blocks = (toks, ctx = {}) => {
    const out = [];
    for (const t of toks) {
      switch (t.type) {
        case "heading": out.push({ text: text(inlineRuns(t.tokens)), style: `h${Math.min(t.depth, 4)}` }); break;
        case "paragraph": case "text": out.push({ text: text(inlineRuns(t.tokens || [t]), { italic: ctx.quote }), margin: [0, 0, 0, 7] }); break;
        case "list": {
          const items = t.items.map((item) => {
            const stack = item.tokens.flatMap((sub) => (sub.type === "list" ? blocks([sub], ctx) : [{ text: text(inlineRuns(sub.tokens || [sub])) }]));
            return stack.length === 1 ? stack[0] : { stack };
          });
          out.push(t.ordered ? { ol: items, start: t.start || 1, margin: [0, 0, 0, 7] } : { ul: items, margin: [0, 0, 0, 7] });
          break;
        }
        case "table": {
          const rows = tableRows(t);
          const cols = Math.max(...rows.map((r) => r.length));
          out.push({
            table: {
              headerRows: 1, widths: Array(cols).fill("*"),
              body: rows.map((row, i) => Array.from({ length: cols }, (_, k) => ({
                text: text(row[k] || [], { bold: i === 0 }), fillColor: i === 0 ? "#f3f0ea" : undefined,
              }))),
            },
            layout: { hLineColor: () => "#d8d2c4", vLineColor: () => "#d8d2c4", hLineWidth: () => 0.6, vLineWidth: () => 0.6 },
            fontSize: 9.5, margin: [0, 2, 0, 10],
          });
          break;
        }
        case "code":
          out.push({
            table: { widths: ["*"], body: [[{ text: t.text, fontSize: 8.5, preserveLeadingSpaces: true }]] },
            layout: { fillColor: () => "#f6f4ef", hLineWidth: () => 0, vLineWidth: () => 0, paddingLeft: () => 8, paddingRight: () => 8, paddingTop: () => 6, paddingBottom: () => 6 },
            margin: [0, 2, 0, 10],
          });
          break;
        case "blockquote":
          out.push({
            table: { widths: ["*"], body: [[{ stack: blocks(t.tokens, { ...ctx, quote: true }), color: "#555" }]] },
            layout: { hLineWidth: () => 0, vLineWidth: (i) => (i === 0 ? 2.5 : 0), vLineColor: () => "#c6a15b", paddingLeft: () => 10 },
            margin: [0, 0, 0, 8],
          });
          break;
        case "hr": out.push({ canvas: [{ type: "line", x1: 0, y1: 4, x2: 515, y2: 4, lineWidth: 0.6, lineColor: "#c9c2b2" }], margin: [0, 4, 0, 10] }); break;
        case "html": {
          const plain = t.text.replace(/<[^>]+>/g, "").trim();
          if (plain) out.push({ text: decodeEntities(plain), margin: [0, 0, 0, 7] });
          break;
        }
        default: break;
      }
    }
    return out;
  };

  const doc = pdfMake.createPdf({
    info: { title },
    pageSize: "A4",
    pageMargins: [48, 48, 48, 54],
    content: blocks(tokens),
    defaultStyle: { font: "Roboto", fontSize: 10.5, lineHeight: 1.25 },
    styles: {
      h1: { fontSize: 20, bold: true, margin: [0, 6, 0, 8] },
      h2: { fontSize: 16, bold: true, margin: [0, 10, 0, 6] },
      h3: { fontSize: 13, bold: true, margin: [0, 8, 0, 4] },
      h4: { fontSize: 11.5, bold: true, margin: [0, 6, 0, 3] },
    },
    footer: (page, count) => ({ text: `${page} / ${count}`, alignment: "center", fontSize: 8, color: "#999", margin: [0, 20, 0, 0] }),
  });
  return doc.getBlob();
}

/** Tabelas de um documento Markdown, para exportar como planilha. */
export async function markdownTables(markdown) {
  const tables = [];
  const walk = (toks) => {
    for (const t of toks) {
      if (t.type === "table") tables.push(tableRows(t).map((row) => row.map(runsText)));
      else if (t.tokens && t.type !== "paragraph") walk(t.tokens);
      if (t.items) for (const item of t.items) walk(item.tokens);
    }
  };
  walk(await lex(markdown));
  return tables.map((rows, i) => ({ name: `Tabela ${i + 1}`, rows }));
}
