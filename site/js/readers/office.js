// Leitores de documentos do Office e afins: DOCX, ODT, PPTX/ODP e EPUB.

import { getJSZip, getMammoth } from "../loader.js";
import { base64Bytes, cleanAlt, codeBlock, escapeHtml, extFromMime, htmlToMarkdown, markdownTable, tidy } from "../markdown.js";

const MONO_FONTS = /mono|courier|consol|menlo|inconsolata|source code|fira code|lucida console|cascadia|jetbrains/i;
const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

const parseXml = (text) => new DOMParser().parseFromString(text, "application/xml");
const byTag = (el, tag) => Array.from(el.getElementsByTagName(tag));
const child = (el, tag) => byTag(el, tag)[0] || null;
const attr = (el, name) => el?.getAttribute(name) ?? null;

/* ----------------------------------------------------------------------------------------- */
/* DOCX                                                                                        */
/* ----------------------------------------------------------------------------------------- */

// O mammoth entende os estilos do Word (Título 1, listas, tabelas, links...).
// Estes mapeamentos cobrem o que ele não converte sozinho, inclusive os estilos "Md*"
// que nós mesmos marcamos no documento (veja markDocxFormatting).
const STYLE_MAP = [
  "p[style-name='Title'] => h1:fresh",
  "p[style-name='Subtitle'] => p > em:fresh",
  "p[style-name='Quote'] => blockquote > p:fresh",
  "p[style-name='Intense Quote'] => blockquote > p:fresh",
  "p[style-name='Code'] => pre:separator('\\n')",
  "p[style-name='HTML Preformatted'] => pre:separator('\\n')",
  "p[style-name='Source Code'] => pre:separator('\\n')",
  "p[style-name='MdCode'] => pre:separator('\\n')",
  "p[style-name='MdH1'] => h1:fresh",
  "p[style-name='MdH2'] => h2:fresh",
  "p[style-name='MdH3'] => h3:fresh",
  "p[style-name='MdH4'] => h4:fresh",
  "r[style-name='MdCodeChar'] => code",
  "r[style-name='HTML Code'] => code",
  "r[style-name='Source Code Char'] => code",
  "r[style-name='Verbatim Char'] => code",
  "strike => del",
];

/**
 * Muitos documentos são formatados "na mão": título feito com fonte 18 em negrito, código
 * com Consolas... em vez de usar os estilos do Word. Aqui olhamos as fontes e tamanhos de
 * cada parágrafo e marcamos esses casos com estilos próprios, que o STYLE_MAP converte.
 */
async function markDocxFormatting(arrayBuffer) {
  const JSZip = await getJSZip();
  const zip = await JSZip.loadAsync(arrayBuffer);
  const docFile = zip.file("word/document.xml");
  if (!docFile) return { buffer: arrayBuffer, changed: 0 };
  const doc = parseXml(await docFile.async("string"));
  const stylesFile = zip.file("word/styles.xml");
  const styles = stylesFile ? parseXml(await stylesFile.async("string")) : null;

  // tamanho padrão do texto (em meios-pontos) e estilos de parágrafo que já são título/código/lista
  let defaultSize = 22; // 11 pt, em meios-pontos
  const docDefaults = styles && child(styles.documentElement, "w:docDefaults");
  const defaultsSz = docDefaults && child(docDefaults, "w:sz");
  if (defaultsSz) defaultSize = Number(attr(defaultsSz, "w:val")) || defaultSize;
  const specialStyles = new Set();
  if (styles) for (const st of byTag(styles, "w:style")) {
    const name = (attr(child(st, "w:name"), "w:val") || "").toLowerCase();
    if (/heading|title|subtitle|toc|caption|list|quote|code|preformatted/.test(name)) specialStyles.add(attr(st, "w:styleId"));
    if (attr(st, "w:type") === "paragraph" && attr(st, "w:default") === "1") {
      const sz = child(st, "w:sz");
      if (sz) defaultSize = Number(attr(sz, "w:val")) || defaultSize;
    }
  }

  const runInfo = (r) => {
    const rPr = child(r, "w:rPr");
    const fonts = child(rPr || r, "w:rFonts");
    const font = [attr(fonts, "w:ascii"), attr(fonts, "w:hAnsi"), attr(fonts, "w:cs")].filter(Boolean).join(" ");
    const b = rPr && child(rPr, "w:b");
    return {
      text: byTag(r, "w:t").map((t) => t.textContent).join(""),
      size: Number(attr(rPr && child(rPr, "w:sz"), "w:val")) || null,
      bold: !!b && !/^(0|false)$/.test(attr(b, "w:val") || ""),
      mono: MONO_FONTS.test(font),
      rPr,
    };
  };

  const paragraphs = [];
  for (const p of byTag(doc, "w:p")) {
    if (insideTable(p)) continue;
    const pPr = child(p, "w:pPr");
    const styleId = attr(pPr && child(pPr, "w:pStyle"), "w:val");
    if (pPr && child(pPr, "w:numPr")) continue; // item de lista
    const runs = byTag(p, "w:r").map(runInfo).filter((r) => r.text.trim());
    if (!runs.length) continue;
    paragraphs.push({ p, pPr, styleId, runs, text: runs.map((r) => r.text).join("") });
  }
  // tamanho do texto normal = o mais usado (por quantidade de letras)
  const count = new Map();
  for (const para of paragraphs) for (const r of para.runs) {
    const s = r.size || defaultSize;
    count.set(s, (count.get(s) || 0) + r.text.length);
  }
  const body = [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || defaultSize;

  const candidates = [];
  let changed = 0;
  for (const para of paragraphs) {
    if (para.styleId && specialStyles.has(para.styleId)) continue;
    const size = Math.max(...para.runs.map((r) => r.size || defaultSize));
    const short = para.text.trim().length <= 120 && !/[.,;:]$/.test(para.text.trim());
    if (para.runs.every((r) => r.mono)) candidates.push({ para, kind: "code" });
    else if (short && size >= body * 1.15) candidates.push({ para, kind: "big", size });
    else if (short && para.text.trim().length < 80 && para.runs.every((r) => r.bold)) candidates.push({ para, kind: "bold" });
    // trechos em fonte de código no meio do texto
    else for (const r of para.runs) if (r.mono) { setRunStyle(doc, r, "MdCodeChar"); changed++; }
  }
  const sizes = [...new Set(candidates.filter((c) => c.kind === "big").map((c) => c.size))].sort((a, b) => b - a);
  for (const c of candidates) {
    const level = c.kind === "big" ? Math.min(sizes.indexOf(c.size) + 1, 4) : Math.min(sizes.length + 1, 4);
    setParagraphStyle(doc, c.para, c.kind === "code" ? "MdCode" : `MdH${level}`);
    changed++;
  }
  if (!changed) return { buffer: arrayBuffer, changed };

  zip.file("word/document.xml", new XMLSerializer().serializeToString(doc));
  if (styles) {
    for (const [id, type] of [["MdCode", "paragraph"], ["MdH1", "paragraph"], ["MdH2", "paragraph"], ["MdH3", "paragraph"], ["MdH4", "paragraph"], ["MdCodeChar", "character"]]) {
      const st = styles.createElementNS(W, "w:style");
      st.setAttributeNS(W, "w:type", type);
      st.setAttributeNS(W, "w:styleId", id);
      const name = styles.createElementNS(W, "w:name");
      name.setAttributeNS(W, "w:val", id);
      st.append(name);
      styles.documentElement.append(st);
    }
    zip.file("word/styles.xml", new XMLSerializer().serializeToString(styles));
  }
  return { buffer: await zip.generateAsync({ type: "arraybuffer" }), changed };
}

function insideTable(node) {
  for (let n = node.parentNode; n; n = n.parentNode) if (n.nodeName === "w:tc") return true;
  return false;
}

function setParagraphStyle(doc, para, id) {
  let pPr = para.pPr;
  if (!pPr) { pPr = doc.createElementNS(W, "w:pPr"); para.p.insertBefore(pPr, para.p.firstChild); }
  let pStyle = child(pPr, "w:pStyle");
  if (!pStyle) { pStyle = doc.createElementNS(W, "w:pStyle"); pPr.insertBefore(pStyle, pPr.firstChild); }
  pStyle.setAttributeNS(W, "w:val", id);
}

function setRunStyle(doc, run, id) {
  let rPr = run.rPr;
  if (!rPr) return;
  let rStyle = child(rPr, "w:rStyle");
  if (!rStyle) { rStyle = doc.createElementNS(W, "w:rStyle"); rPr.insertBefore(rStyle, rPr.firstChild); }
  rStyle.setAttributeNS(W, "w:val", id);
}

export async function docxToMarkdown(arrayBuffer, { media = null } = {}) {
  const mammoth = await getMammoth();
  const notes = [];
  let buffer = arrayBuffer;
  try {
    const marked = await markDocxFormatting(arrayBuffer);
    buffer = marked.buffer;
    if (marked.changed) notes.push(`${marked.changed} trecho(s) reconhecido(s) pela fonte (títulos ou código formatados à mão)`);
  } catch (err) {
    console.warn("Não foi possível analisar as fontes do DOCX:", err);
  }
  const result = await mammoth.convertToHtml(
    { arrayBuffer: buffer },
    { styleMap: STYLE_MAP, includeDefaultStyleMap: true, convertImage: mammoth.images.imgElement(async (image) => {
      if (!media) return { src: "" };
      return { src: media.add(base64Bytes(await image.read("base64")), extFromMime(image.contentType)), alt: image.altText || "" };
    }) },
  );
  return { markdown: await htmlToMarkdown(result.value), notes };
}

/* ----------------------------------------------------------------------------------------- */
/* ODT (LibreOffice/OpenDocument)                                                              */
/* ----------------------------------------------------------------------------------------- */

function odfStyles(...docs) {
  const map = new Map();
  const lists = new Map(); // estilo de lista -> numerada?
  let defaultSize = 12;
  for (const doc of docs) {
    for (const st of byTag(doc, "style:default-style")) {
      const size = parseFloat(attr(child(st, "style:text-properties"), "fo:font-size") || "");
      if (attr(st, "style:family") === "paragraph" && size) defaultSize = size;
    }
    for (const st of byTag(doc, "style:style")) {
      const tp = child(st, "style:text-properties");
      const weight = attr(tp, "fo:font-weight"), fontStyle = attr(tp, "fo:font-style");
      map.set(attr(st, "style:name"), {
        parent: attr(st, "style:parent-style-name"),
        list: attr(st, "style:list-style-name"),
        bold: weight == null ? null : /bold|[6-9]00/.test(weight),
        italic: fontStyle == null ? null : /italic|oblique/.test(fontStyle),
        mono: MONO_FONTS.test(`${attr(tp, "style:font-name") || ""} ${attr(tp, "fo:font-family") || ""}`) || null,
        strike: (attr(tp, "style:text-line-through-style") || "none") !== "none" || null,
        size: parseFloat(attr(tp, "fo:font-size") || "") || null,
        name: attr(st, "style:display-name") || attr(st, "style:name"),
      });
    }
    for (const ls of byTag(doc, "text:list-style")) {
      const first = Array.from(ls.childNodes).find((n) => n.nodeType === 1);
      lists.set(attr(ls, "style:name"), first?.nodeName === "text:list-level-style-number");
    }
  }
  const resolve = (name, depth = 0) => {
    const st = map.get(name);
    if (!st || depth > 10) return { bold: false, italic: false, mono: false, strike: false, size: defaultSize, list: null, name: name || "" };
    const parent = st.parent ? resolve(st.parent, depth + 1) : resolve(null, depth + 1);
    const pick = (k) => (st[k] ?? parent[k]);
    return {
      bold: pick("bold"), italic: pick("italic"), mono: pick("mono"), strike: pick("strike"),
      size: st.size ?? parent.size, list: st.list ?? parent.list, name: `${st.name} ${parent.name || ""}`,
    };
  };
  resolve.isNumberedList = (name) => lists.get(name) ?? false;
  resolve.defaultSize = defaultSize;
  return resolve;
}

function odfInlineHtml(node, style) {
  let html = "";
  for (const n of node.childNodes) {
    if (n.nodeType === 3) { html += escapeHtml(n.textContent); continue; }
    if (n.nodeType !== 1) continue;
    switch (n.nodeName) {
      case "text:s": html += " ".repeat(Number(attr(n, "text:c") || 1)); break;
      case "text:tab": html += "\t"; break;
      case "text:line-break": html += "<br>"; break;
      case "text:a": html += `<a href="${escapeHtml(attr(n, "xlink:href") || "")}">${odfInlineHtml(n, style)}</a>`; break;
      case "text:span": {
        const st = style(attr(n, "text:style-name"));
        let inner = odfInlineHtml(n, style);
        if (st.mono) inner = `<code>${inner}</code>`;
        if (st.bold) inner = `<strong>${inner}</strong>`;
        if (st.italic) inner = `<em>${inner}</em>`;
        if (st.strike) inner = `<del>${inner}</del>`;
        html += inner; break;
      }
      case "draw:frame": {
        const src = style.images?.get(attr(child(n, "draw:image"), "xlink:href"));
        if (src) html += `<img src="${escapeHtml(src)}" alt="${escapeHtml(attr(n, "draw:name") || "")}">`;
        break;
      }
      case "text:note": case "office:annotation": case "text:bookmark-ref": break;
      default: html += odfInlineHtml(n, style);
    }
  }
  return html;
}

/** Tamanho, negrito e fonte de código "efetivos" de um parágrafo (estilo + trechos). */
function odfParagraphInfo(p, style) {
  const pst = style(attr(p, "text:style-name"));
  const parts = [];
  const walk = (node, st) => {
    for (const n of node.childNodes) {
      if (n.nodeType === 3 && n.textContent.trim()) parts.push({ len: n.textContent.trim().length, ...st });
      else if (n.nodeName === "text:span") {
        const s = style(attr(n, "text:style-name"));
        walk(n, { size: s.size !== style.defaultSize ? s.size : st.size, bold: s.bold || st.bold, mono: s.mono || st.mono });
      } else if (n.nodeType === 1 && !["text:note", "draw:frame"].includes(n.nodeName)) walk(n, st);
    }
  };
  walk(p, { size: pst.size, bold: pst.bold, mono: pst.mono });
  const text = p.textContent.trim();
  return {
    text, style: pst,
    size: parts.length ? Math.max(...parts.map((x) => x.size || style.defaultSize)) : pst.size,
    bold: parts.length > 0 && parts.every((x) => x.bold),
    mono: parts.length > 0 && parts.every((x) => x.mono),
  };
}

/** Descobre títulos e código formatados "na mão" (fonte grande, negrito, Courier...). */
function odfDetectHandFormatting(body, style) {
  const info = new Map();
  const count = new Map();
  for (const p of byTag(body, "text:p")) {
    let inside = false;
    for (let n = p.parentNode; n && n !== body; n = n.parentNode) if (/^(text:list-item|table:table-cell|draw:)/.test(n.nodeName)) inside = true;
    if (inside) continue;
    const i = odfParagraphInfo(p, style);
    if (!i.text) continue;
    info.set(p, i);
    count.set(i.size, (count.get(i.size) || 0) + i.text.length);
  }
  const body0 = [...count.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || style.defaultSize;
  const kinds = new Map();
  const big = [];
  for (const [p, i] of info) {
    const short = i.text.length <= 120 && !/[.,;:]$/.test(i.text);
    if (/title|heading|preformatted|code|quot/i.test(i.style.name)) continue;
    if (i.mono) kinds.set(p, { code: true });
    else if (short && i.size >= body0 * 1.15) { kinds.set(p, { size: i.size }); big.push(i.size); }
    else if (short && i.text.length < 80 && i.bold) kinds.set(p, { boldHeading: true });
  }
  const sizes = [...new Set(big)].sort((a, b) => b - a);
  for (const k of kinds.values()) {
    if (k.size) k.level = Math.min(sizes.indexOf(k.size) + 1, 4);
    if (k.boldHeading) k.level = Math.min(sizes.length + 1, 4);
  }
  return kinds;
}

function odfBlockHtml(node, style, kinds = new Map()) {
  let html = "";
  for (const n of node.childNodes) {
    if (n.nodeType !== 1) continue;
    switch (n.nodeName) {
      case "text:h": {
        const level = Math.min(6, Number(attr(n, "text:outline-level") || 1));
        html += `<h${level}>${odfInlineHtml(n, style)}</h${level}>`; break;
      }
      case "text:p": {
        const st = style(attr(n, "text:style-name"));
        const inner = odfInlineHtml(n, style);
        const kind = kinds.get(n);
        if (kind?.code) html += `<pre>${escapeHtml(n.textContent)}</pre>`;
        else if (kind?.level) html += `<h${kind.level}>${inner}</h${kind.level}>`;
        else if (/title/i.test(st.name) && !/sub/i.test(st.name)) html += `<h1>${inner}</h1>`;
        else if (/preformatted|code/i.test(st.name)) html += `<pre>${escapeHtml(n.textContent)}</pre>`;
        else if (/quotation|quote/i.test(st.name)) html += `<blockquote><p>${inner}</p></blockquote>`;
        else html += `<p>${inner}</p>`;
        break;
      }
      case "text:list": {
        const firstP = byTag(n, "text:p")[0];
        const listStyle = attr(n, "text:style-name") || (firstP && style(attr(firstP, "text:style-name")).list);
        const tag = style.isNumberedList(listStyle) ? "ol" : "ul";
        const items = [];
        let leading = "";
        for (const li of Array.from(n.childNodes).filter((c) => c.nodeName === "text:list-item" || c.nodeName === "text:list-header")) {
          const inner = odfBlockHtml(li, style, kinds).replace(/^<p>([\s\S]*?)<\/p>/, "$1");
          // item que só contém uma sublista: a sublista pertence ao item anterior
          if (/^<(ul|ol)>/.test(inner) && items.length) items[items.length - 1] += inner;
          else if (/^<(ul|ol)>/.test(inner) && !items.length) leading += inner;
          else items.push(inner);
        }
        const lis = items.map((i) => `<li>${i}</li>`).join("");
        const prevList = html.match(/<\/li><\/(ul|ol)>$/);
        if (leading && prevList) {
          // o LibreOffice às vezes grava a sublista numa lista nova, logo depois da lista do item pai
          html = html.slice(0, -prevList[0].length) + leading + "</li>" + lis + `</${prevList[1]}>`;
        } else {
          html += `<${tag}>${leading ? `<li>${leading}</li>` : ""}${lis}</${tag}>`;
        }
        break;
      }
      case "table:table": {
        html += "<table>";
        for (const row of byTag(n, "table:table-row")) {
          html += "<tr>" + Array.from(row.childNodes).filter((c) => c.nodeName === "table:table-cell")
            .map((c) => `<td>${odfBlockHtml(c, style, kinds)}</td>`).join("") + "</tr>";
        }
        html += "</table>"; break;
      }
      case "text:section": case "text:list-item": case "text:list-header": case "office:text": case "table:table-cell": case "draw:text-box":
        html += odfBlockHtml(n, style, kinds); break;
      default: break;
    }
  }
  return html;
}

async function openOdf(arrayBuffer, media = null) {
  const JSZip = await getJSZip();
  const zip = await JSZip.loadAsync(arrayBuffer);
  if (!zip.file("content.xml")) throw new Error("Este arquivo não parece ser um documento OpenDocument.");
  const content = parseXml(await zip.file("content.xml").async("string"));
  const stylesXml = zip.file("styles.xml") ? parseXml(await zip.file("styles.xml").async("string")) : null;
  const style = odfStyles(...(stylesXml ? [stylesXml, content] : [content]));
  // imagens do documento (Pictures/...) -> caminho na pasta de imagens
  if (media) {
    style.images = new Map();
    for (const img of byTag(content, "draw:image")) {
      const href = attr(img, "xlink:href");
      const file = href && !style.images.has(href) && zip.file(href.replace(/^\.\//, ""));
      if (file) style.images.set(href, media.add(await file.async("uint8array"), href.split(".").pop()));
    }
  }
  return { content, style };
}

export async function odtToMarkdown(arrayBuffer, { media = null } = {}) {
  const { content, style } = await openOdf(arrayBuffer, media);
  const body = child(content, "office:text");
  if (!body) throw new Error("Não encontrei texto neste arquivo OpenDocument.");
  const kinds = odfDetectHandFormatting(body, style);
  const notes = kinds.size ? [`${kinds.size} trecho(s) reconhecido(s) pela fonte (títulos ou código formatados à mão)`] : [];
  return { markdown: await htmlToMarkdown(odfBlockHtml(body, style, kinds), { media }), notes };
}

/* ----------------------------------------------------------------------------------------- */
/* PPTX (PowerPoint)                                                                           */
/* ----------------------------------------------------------------------------------------- */

function inlineMd(text, { bold, italic, mono, link }) {
  const lead = text.match(/^\s*/)[0], trail = text.match(/\s*$/)[0];
  let core = text.trim();
  if (!core) return text;
  if (mono) core = "`" + core + "`";
  else {
    core = core.replace(/([*_`\\])/g, "\\$1");
    const mark = bold && italic ? "***" : bold ? "**" : italic ? "*" : "";
    core = mark + core + mark;
  }
  if (link) core = `[${core}](${link})`;
  return lead + core + trail;
}

function relsMap(xml, baseDir) {
  const map = new Map();
  if (!xml) return map;
  for (const r of byTag(xml, "Relationship")) {
    const target = attr(r, "Target");
    const external = attr(r, "TargetMode") === "External";
    map.set(attr(r, "Id"), { target: external ? target : resolvePath(baseDir, target), external, type: attr(r, "Type") || "" });
  }
  return map;
}

function resolvePath(base, rel) {
  if (rel.startsWith("/")) return rel.slice(1);
  const parts = base.split("/").filter(Boolean);
  for (const p of rel.split("/")) {
    if (p === "..") parts.pop();
    else if (p !== ".") parts.push(p);
  }
  return parts.join("/");
}

function pptParagraphs(txBody, rels, isBodyPlaceholder) {
  const out = [];
  for (const p of byTag(txBody, "a:p")) {
    const pPr = child(p, "a:pPr");
    const level = Number(attr(pPr, "lvl") || 0);
    const noBullet = pPr && child(pPr, "a:buNone");
    const hasBullet = pPr && (child(pPr, "a:buChar") || child(pPr, "a:buAutoNum"));
    const numbered = pPr && child(pPr, "a:buAutoNum");
    let text = "";
    for (const n of p.childNodes) {
      if (n.nodeName === "a:r" || n.nodeName === "a:fld") {
        const rPr = child(n, "a:rPr");
        const t = child(n, "a:t")?.textContent || "";
        const font = attr(rPr && child(rPr, "a:latin"), "typeface") || "";
        const linkId = attr(rPr && child(rPr, "a:hlinkClick"), "r:id");
        const link = linkId && rels.get(linkId)?.external ? rels.get(linkId).target : null;
        text += inlineMd(t, { bold: attr(rPr, "b") === "1", italic: attr(rPr, "i") === "1", mono: MONO_FONTS.test(font), link });
      } else if (n.nodeName === "a:br") text += " ";
    }
    text = text.replace(/\s+/g, " ").trim();
    if (!text) continue;
    const bullet = !noBullet && (hasBullet || isBodyPlaceholder);
    out.push({ text, level, bullet, numbered: !!numbered });
  }
  return out;
}

function pptShapes(container, rels) {
  const blocks = [];
  for (const node of container.childNodes) {
    if (node.nodeType !== 1) continue;
    if (node.nodeName === "p:grpSp") { blocks.push(...pptShapes(node, rels)); continue; }
    if (node.nodeName === "p:graphicFrame") {
      const tbl = child(node, "a:tbl");
      if (tbl) {
        const rows = byTag(tbl, "a:tr").map((tr) => byTag(tr, "a:tc").map((tc) =>
          pptParagraphs(child(tc, "a:txBody") || tc, rels, false).map((p) => p.text).join(" ")));
        blocks.push({ type: "table", rows });
      }
      continue;
    }
    if (node.nodeName === "p:pic") {
      const rel = rels.get(attr(child(node, "a:blip"), "r:embed"));
      if (rel && !rel.external) blocks.push({ type: "image", target: rel.target, alt: attr(child(node, "p:cNvPr"), "descr") || "" });
      continue;
    }
    if (node.nodeName !== "p:sp") continue;
    const ph = child(child(node, "p:nvSpPr") || node, "p:ph");
    const phType = attr(ph, "type");
    const txBody = child(node, "p:txBody");
    if (!txBody || ["sldNum", "dt", "ftr", "hdr"].includes(phType)) continue;
    const isTitle = phType === "title" || phType === "ctrTitle";
    const isBody = !!ph && (!phType || phType === "body" || phType === "obj");
    const paragraphs = pptParagraphs(txBody, rels, isBody);
    if (!paragraphs.length) continue;
    if (isTitle) blocks.push({ type: "title", text: paragraphs.map((p) => p.text).join(" ") });
    else if (phType === "subTitle") blocks.push({ type: "subtitle", text: paragraphs.map((p) => p.text).join(" ") });
    else blocks.push({ type: "text", paragraphs });
  }
  return blocks;
}

export async function pptxToMarkdown(arrayBuffer, { media = null } = {}) {
  const JSZip = await getJSZip();
  const zip = await JSZip.loadAsync(arrayBuffer);
  const read = async (path) => (zip.file(path) ? parseXml(await zip.file(path).async("string")) : null);
  const pres = await read("ppt/presentation.xml");
  if (!pres) throw new Error("Este arquivo não parece ser uma apresentação do PowerPoint.");
  const presRels = relsMap(await read("ppt/_rels/presentation.xml.rels"), "ppt");
  const slidePaths = byTag(pres, "p:sldId").map((s) => presRels.get(attr(s, "r:id"))?.target).filter(Boolean);

  const parts = [];
  let n = 0;
  for (const path of slidePaths) {
    n++;
    const slide = await read(path);
    if (!slide) continue;
    const dir = path.split("/").slice(0, -1).join("/");
    const rels = relsMap(await read(`${dir}/_rels/${path.split("/").pop()}.rels`), dir);
    const tree = child(slide, "p:spTree");
    const blocks = tree ? pptShapes(tree, rels) : [];
    const title = blocks.find((b) => b.type === "title")?.text;
    const md = [`## Slide ${n}${title ? ` — ${title}` : ""}`];
    for (const b of blocks) {
      if (b.type === "title") continue;
      if (b.type === "subtitle") md.push(`*${b.text}*`);
      if (b.type === "table") md.push(markdownTable(b.rows));
      if (b.type === "image" && media && zip.file(b.target)) {
        md.push(`![${cleanAlt(b.alt)}](${media.add(await zip.file(b.target).async("uint8array"), b.target.split(".").pop())})`);
      }
      if (b.type === "text") {
        const lines = b.paragraphs.map((p) => (p.bullet ? `${"  ".repeat(p.level)}${p.numbered ? "1." : "-"} ${p.text}` : p.text));
        // linhas soltas (sem marcador) viram parágrafos; marcadores ficam juntos em lista
        let buf = [];
        for (const [i, line] of lines.entries()) {
          if (b.paragraphs[i].bullet) buf.push(line);
          else { if (buf.length) { md.push(buf.join("\n")); buf = []; } md.push(line); }
        }
        if (buf.length) md.push(buf.join("\n"));
      }
    }
    // anotações do apresentador
    const notesRel = [...rels.values()].find((r) => /notesSlide/.test(r.type));
    if (notesRel) {
      const notes = await read(notesRel.target);
      const body = notes && byTag(notes, "p:sp").filter((sp) => attr(child(sp, "p:ph"), "type") === "body")
        .flatMap((sp) => pptParagraphs(child(sp, "p:txBody"), new Map(), false).map((p) => p.text));
      if (body?.length) md.push(`> **Notas:** ${body.join(" ")}`);
    }
    parts.push(md.join("\n\n"));
  }
  return { markdown: tidy(parts.join("\n\n---\n\n")), notes: [`${slidePaths.length} slide(s)`] };
}

/* ----------------------------------------------------------------------------------------- */
/* ODP (apresentação do LibreOffice)                                                           */
/* ----------------------------------------------------------------------------------------- */

export async function odpToMarkdown(arrayBuffer, { media = null } = {}) {
  const { content, style } = await openOdf(arrayBuffer, media);
  const pages = byTag(content, "draw:page");
  const md = [];
  for (const [i, page] of pages.entries()) {
    const notesEl = child(page, "presentation:notes");
    const frames = byTag(page, "draw:frame").filter((f) => !notesEl?.contains(f));
    const titleFrame = frames.find((f) => attr(f, "presentation:class") === "title");
    const title = titleFrame?.textContent.trim();
    const parts = [`## Slide ${i + 1}${title ? ` — ${title}` : ""}`];
    for (const f of frames) {
      if (f === titleFrame || ["page-number", "footer", "date-time", "header"].includes(attr(f, "presentation:class"))) continue;
      const img = style.images?.get(attr(child(f, "draw:image"), "xlink:href"));
      if (img && !child(f, "draw:text-box")) { parts.push(`![](${img})`); continue; }
      let html = odfBlockHtml(child(f, "draw:text-box") || f, style);
      if (attr(f, "presentation:class") === "subtitle") html = `<p><em>${f.textContent.trim()}</em></p>`;
      const text = await htmlToMarkdown(html);
      if (text.trim()) parts.push(text.trim());
    }
    const notes = notesEl && byTag(notesEl, "draw:frame").filter((f) => attr(f, "presentation:class") === "notes")
      .map((f) => f.textContent.trim()).filter(Boolean).join(" ");
    if (notes) parts.push(`> **Notas:** ${notes}`);
    md.push(parts.join("\n\n"));
  }
  return { markdown: tidy(md.join("\n\n---\n\n")), notes: [`${pages.length} slide(s)`] };
}

/* ----------------------------------------------------------------------------------------- */
/* EPUB (livro digital)                                                                        */
/* ----------------------------------------------------------------------------------------- */

export async function epubToMarkdown(arrayBuffer, { media = null } = {}) {
  const JSZip = await getJSZip();
  const zip = await JSZip.loadAsync(arrayBuffer);
  const container = parseXml(await zip.file("META-INF/container.xml").async("string"));
  const opfPath = attr(child(container, "rootfile"), "full-path");
  const opf = parseXml(await zip.file(opfPath).async("string"));
  const base = opfPath.split("/").slice(0, -1).join("/");
  const manifest = new Map(byTag(opf, "item").map((it) => [attr(it, "id"), attr(it, "href")]));
  const spine = byTag(opf, "itemref").map((r) => manifest.get(attr(r, "idref"))).filter(Boolean);
  let title = child(opf, "dc:title")?.textContent.trim();
  if (/^(unknown|untitled|sem título)/i.test(title || "")) title = "";

  const parts = title ? [`# ${title}`] : [];
  for (const href of spine) {
    const file = zip.file(resolvePath(base, decodeURIComponent(href.split("#")[0])));
    if (!file) continue;
    const html = await file.async("string");
    const doc = new DOMParser().parseFromString(html, /\.x?html?$/i.test(href) ? "text/html" : "application/xhtml+xml");
    if (media) {
      // imagens do livro: caminho relativo ao capítulo -> arquivo dentro do .epub
      const dir = resolvePath(base, decodeURIComponent(href.split("#")[0])).split("/").slice(0, -1).join("/");
      for (const img of doc.querySelectorAll("img, image")) {
        const src = img.getAttribute("src") || img.getAttribute("xlink:href") || img.getAttribute("href") || "";
        if (!src || /^(https?|data):/i.test(src)) continue;
        const path = resolvePath(dir, decodeURIComponent(src.split("#")[0]));
        const file = zip.file(path);
        if (!file) continue;
        const saved = media.add(await file.async("uint8array"), path.split(".").pop());
        if (img.localName === "image") {
          // <svg><image> (capas): vira um <img> comum
          const el = doc.createElement("img");
          el.setAttribute("src", saved);
          (img.closest("svg") || img).replaceWith(el);
        } else img.setAttribute("src", saved);
      }
    }
    const md = await htmlToMarkdown(doc, { media });
    if (md.trim()) parts.push(md);
  }
  return { markdown: tidy(parts.join("\n\n")), notes: [`${spine.length} capítulo(s)/seção(ões)`] };
}

export { codeBlock };
