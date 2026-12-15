// Layout de PDF -> PowerPoint (.pptx) editável.
//
// Cada página do PDF vira um slide. Nada é "foto da página": o texto continua texto.
//   - Cada bloco de texto vira uma caixa de texto no mesmo lugar, com a fonte, o tamanho, o negrito,
//     o itálico, a cor, o alinhamento e o espaçamento entre linhas do PDF. Os parágrafos são
//     remontados (o PowerPoint quebra as linhas de novo se você editar).
//   - Figuras (fotos, gráficos, diagramas) viram imagens soltas, que dá para mover e redimensionar.
//   - O que é só desenho (cor de fundo, faixas, caixas atrás de títulos, linhas de tabela) vira o
//     fundo do slide: fica no lugar e não atrapalha a edição.
// O tamanho do slide é o da página mais comum do PDF; páginas de outro tamanho são encaixadas.

import { getJSZip } from "../loader.js";
import { flowParagraphs } from "../readers/pdflayout.js";

const EMU = 12700; // 1 pt em EMU
const emu = (pt) => Math.round(pt * EMU);
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
  .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, "");
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : 0; };
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

const NS_A = "http://schemas.openxmlformats.org/drawingml/2006/main";
const NS_R = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const NS_P = "http://schemas.openxmlformats.org/presentationml/2006/main";
const NS = `xmlns:a="${NS_A}" xmlns:r="${NS_R}" xmlns:p="${NS_P}"`;
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

/* Texto ------------------------------------------------------------------------------------------ */

function rPr(r, fallbackColor, scale, tag = "a:rPr") {
  // subscrito/sobrescrito: o PowerPoint já diminui a letra, então o tamanho volta ao da linha
  const sz = clamp(Math.round((r.size || 12) * (r.script ? 1.5 : 1) * scale * 100), 100, 400000);
  const color = r.color || fallbackColor || "000000";
  const font = r.family ? `<a:latin typeface="${esc(r.family)}"/><a:cs typeface="${esc(r.family)}"/>` : "";
  const base = r.script && tag === "a:rPr" ? ` baseline="${r.script === "sub" ? -25000 : 30000}"` : "";
  return `<${tag} lang="pt-BR" sz="${sz}"${r.bold ? ' b="1"' : ""}${r.italic ? ' i="1"' : ""}${base} dirty="0"><a:solidFill><a:srgbClr val="${color}"/></a:solidFill>${font}</${tag}>`;
}

function runsXml(runs, fallbackColor, scale) {
  const merged = [];
  for (const r of runs) {
    const prev = merged[merged.length - 1];
    if (prev && prev.family === r.family && prev.size === r.size && prev.bold === r.bold && prev.italic === r.italic && prev.script === r.script && (prev.color || fallbackColor) === (r.color || fallbackColor)) prev.text += r.text;
    else merged.push({ ...r });
  }
  return merged.filter((r) => r.text).map((r) => `<a:r>${rPr(r, fallbackColor, scale)}<a:t>${esc(r.text)}</a:t></a:r>`).join("");
}

const BULLET_CHARS = /^[•◦▪▫●○■□►▸‣⁃–—·\-]$/;

/** O parágrafo começa com um marcador solto ("•" separado do texto)? Devolve o caractere e onde o texto começa. */
function bulletOf(runs) {
  const first = runs.findIndex((r) => r.text.trim());
  if (first < 0) return null;
  const bulletRun = runs[first];
  const char = bulletRun.text.trim();
  if (!BULLET_CHARS.test(char) || bulletRun.x0 == null) return null;
  const textAt = runs.slice(first + 1).find((r) => r.text.trim());
  if (!textAt || textAt.x0 == null || textAt.x0 - bulletRun.x0 < 2) return null;
  // o texto do run seguinte pode vir com espaço na frente
  textAt.text = textAt.text.replace(/^\s+/, "");
  return { char, bulletRun, textAt };
}

/** Caixa de texto de um bloco. `T` leva pontos do PDF para pontos do slide. */
function textBox(b, id, T, slideW) {
  const paras = flowParagraphs(b);
  const boxes = b.lineBoxes;
  const sizes = boxes.map((l) => l.size);
  const size = median(sizes) || 12;
  // distância entre linhas (de base a base) dentro dos parágrafos
  const steps = [];
  for (const p of paras) for (let i = p.from + 1; i <= p.to; i++) steps.push(boxes[i].baseline - boxes[i - 1].baseline);
  const pitch = steps.length ? clamp(median(steps), size * 0.9, size * 2.5) : size * 1.2;

  // posição: a primeira linha de base cai a ~80% da altura de linha a partir do topo da caixa
  const firstBase = boxes[0].baseline, lastBase = boxes[boxes.length - 1].baseline;
  const top = firstBase - pitch * 0.8;
  const height = lastBase - firstBase + pitch * 1.05;
  // um pouco de folga na largura: a fonte do computador pode ser um pouco mais larga que a do PDF
  const multi = paras.some((p) => p.to > p.from);
  const width = b.x1 - b.x0;
  const extra = multi ? width * 0.06 + size * 0.5 : size * 0.6;
  let x0 = b.x0, x1 = b.x1;
  if (b.align === "center") { x0 -= extra / 2; x1 += extra / 2; } else if (b.align === "right") x0 -= extra; else x1 += extra;
  x0 = Math.max(0, x0); x1 = Math.min(slideW / T.s - T.ox / T.s, x1);

  const algn = { center: "ctr", right: "r" }[b.align] || "l";
  let prevTo = -1;
  const body = paras.map((p) => {
    const gap = prevTo < 0 ? 0 : boxes[p.from].baseline - boxes[prevTo].baseline - pitch;
    prevTo = p.to;
    const before = gap > 1 ? `<a:spcBef><a:spcPts val="${Math.round(gap * T.s * 100)}"/></a:spcBef>` : '<a:spcBef><a:spcPts val="0"/></a:spcBef>';
    let runs = p.runs, bullet = '<a:buNone/>', marL = 0, indent = 0;
    if (algn === "l") {
      // recuo do parágrafo (subitens) e da primeira linha, como no PDF
      const firstX = boxes[p.from].x0, restX = p.to > p.from ? boxes[p.from + 1].x0 : firstX;
      if (restX - x0 > 1) marL = emu((restX - x0) * T.s);
      if (Math.abs(firstX - restX) > 1) indent = emu((firstX - restX) * T.s);
    }
    const lead = bulletOf(runs);
    if (lead && algn === "l") {
      // "•" + vão + texto: vira um marcador de verdade do PowerPoint, com o mesmo recuo do PDF
      const { char, bulletRun, textAt } = lead;
      marL = emu((textAt.x0 - x0) * T.s); indent = -emu((textAt.x0 - bulletRun.x0) * T.s);
      const color = bulletRun.color || b.color || "000000";
      bullet = `<a:buClr><a:srgbClr val="${color}"/></a:buClr><a:buSzPct val="100000"/>${bulletRun.family ? `<a:buFont typeface="${esc(bulletRun.family)}"/>` : ""}<a:buChar char="${esc(char)}"/>`;
      runs = runs.slice(runs.indexOf(textAt));
    }
    if (marL + indent < 0) indent = -marL; // a primeira linha não pode começar antes da caixa
    const pPr = `<a:pPr algn="${algn}" marL="${Math.max(0, marL)}" indent="${indent}"><a:lnSpc><a:spcPts val="${Math.round(pitch * T.s * 100)}"/></a:lnSpc>${before}<a:spcAft><a:spcPts val="0"/></a:spcAft>${bullet}</a:pPr>`;
    const last = runs[runs.length - 1] || { size };
    return `<a:p>${pPr}${runsXml(runs, b.color, T.s)}${rPr(last, b.color, T.s, "a:endParaRPr")}</a:p>`;
  }).join("");

  const wrap = multi ? "square" : "none";
  const name = `Texto ${id}`;
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${name}"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr>` +
    `<p:spPr><a:xfrm><a:off x="${emu(T.x(x0))}" y="${emu(T.y(top))}"/><a:ext cx="${emu((x1 - x0) * T.s)}" cy="${emu(height * T.s)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:noFill/></p:spPr>` +
    `<p:txBody><a:bodyPr wrap="${wrap}" lIns="0" tIns="0" rIns="0" bIns="0" rtlCol="0" anchor="t"><a:noAutofit/></a:bodyPr><a:lstStyle/>${body}</p:txBody></p:sp>`;
}

/* Imagens ---------------------------------------------------------------------------------------- */

function picture(rid, id, x, y, w, h, name = `Imagem ${id}`, locked = false) {
  return `<p:pic><p:nvPicPr><p:cNvPr id="${id}" name="${name}"/><p:cNvPicPr>${locked ? '<a:picLocks noGrp="1" noSelect="1" noMove="1" noResize="1"/>' : '<a:picLocks noChangeAspect="1"/>'}</p:cNvPicPr><p:nvPr/></p:nvPicPr>` +
    `<p:blipFill><a:blip r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></p:blipFill>` +
    `<p:spPr><a:xfrm><a:off x="${emu(x)}" y="${emu(y)}"/><a:ext cx="${Math.max(1, emu(w))}" cy="${Math.max(1, emu(h))}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr></p:pic>`;
}

/* Pacote ----------------------------------------------------------------------------------------- */

const THEME = `${XML}<a:theme xmlns:a="${NS_A}" name="md-converter"><a:themeElements>
<a:clrScheme name="md-converter"><a:dk1><a:srgbClr val="000000"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="302A2A"/></a:dk2><a:lt2><a:srgbClr val="F5EBD0"/></a:lt2><a:accent1><a:srgbClr val="7F011F"/></a:accent1><a:accent2><a:srgbClr val="C6A15B"/></a:accent2><a:accent3><a:srgbClr val="526B7A"/></a:accent3><a:accent4><a:srgbClr val="A3A98B"/></a:accent4><a:accent5><a:srgbClr val="4F5A3A"/></a:accent5><a:accent6><a:srgbClr val="8A6A2A"/></a:accent6><a:hlink><a:srgbClr val="0563C1"/></a:hlink><a:folHlink><a:srgbClr val="954F72"/></a:folHlink></a:clrScheme>
<a:fontScheme name="md-converter"><a:majorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:majorFont><a:minorFont><a:latin typeface="Calibri"/><a:ea typeface=""/><a:cs typeface=""/></a:minorFont></a:fontScheme>
<a:fmtScheme name="md-converter"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst>
<a:lnStyleLst><a:ln w="6350"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="12700"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln><a:ln w="19050"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst>
<a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst>
<a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme>
</a:themeElements><a:objectDefaults/><a:extraClrSchemeLst/></a:theme>`;

const EMPTY_TREE = '<p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>';
const CLRMAP = 'bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"';

const MASTER = `${XML}<p:sldMaster ${NS}><p:cSld><p:bg><p:bgRef idx="1001"><a:schemeClr val="bg1"/></p:bgRef></p:bg><p:spTree>${EMPTY_TREE}</p:spTree></p:cSld>` +
  `<p:clrMap ${CLRMAP}/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst>` +
  '<p:txStyles><p:titleStyle><a:lvl1pPr><a:defRPr sz="4400"/></a:lvl1pPr></p:titleStyle><p:bodyStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:bodyStyle><p:otherStyle><a:lvl1pPr><a:defRPr sz="1800"/></a:lvl1pPr></p:otherStyle></p:txStyles></p:sldMaster>';

const LAYOUT = `${XML}<p:sldLayout ${NS} type="blank" preserve="1"><p:cSld name="Em branco"><p:spTree>${EMPTY_TREE}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`;

const rels = (list) => `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map(([id, type, target]) => `<Relationship Id="${id}" Type="${REL}/${type}" Target="${target}"/>`).join("")}</Relationships>`;

/** Tamanho de slide: o da página mais comum (em pt). */
function slideSize(pages) {
  const count = new Map();
  for (const p of pages) { const k = `${Math.round(p.width)}x${Math.round(p.height)}`; count.set(k, (count.get(k) || 0) + 1); }
  const [w, h] = [...count.entries()].sort((a, b) => b[1] - a[1])[0][0].split("x").map(Number);
  // o PowerPoint aceita de 1 a 56 polegadas
  const k = Math.max(72 / Math.min(w, h), 1) * Math.min(1, 4032 / Math.max(w, h));
  return { w: w * k, h: h * k };
}

/**
 * pages: saída de pdfToLayout(..., { background: "slides" }). Devolve o .pptx (Blob).
 */
export async function layoutToPptx(pages, { title = "Apresentação" } = {}) {
  const JSZip = await getJSZip();
  const zip = new JSZip();
  const slide = slideSize(pages);

  // imagens repetidas (logo em todo slide) entram uma vez só no arquivo
  const media = [];
  const keyOf = async (blob) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer()))].map((x) => x.toString(16).padStart(2, "0")).join("");
  async function addMedia(blob) {
    const key = await keyOf(blob);
    let m = media.find((x) => x.key === key);
    if (!m) {
      m = { key, blob, name: `image${media.length + 1}.${blob.type === "image/jpeg" ? "jpeg" : "png"}` };
      media.push(m);
    }
    return m;
  }

  for (const [n, page] of pages.entries()) {
    const s = Math.min(slide.w / page.width, slide.h / page.height);
    const T = { s, ox: (slide.w - page.width * s) / 2, oy: (slide.h - page.height * s) / 2 };
    T.x = (v) => T.ox + v * s; T.y = (v) => T.oy + v * s;
    const fills = Math.abs(T.ox) < 1 && Math.abs(T.oy) < 1;
    const slideRels = [["rId1", "slideLayout", "../slideLayouts/slideLayout1.xml"]];
    const rid = (m) => {
      let r = slideRels.find((x) => x[2] === `../media/${m.name}`);
      if (!r) { r = [`rId${slideRels.length + 1}`, "image", `../media/${m.name}`]; slideRels.push(r); }
      return r[0];
    };
    let id = 2;
    let bg = "";
    let tree = "";
    const bgInfo = page.background;
    if (bgInfo?.blob) {
      const r = rid(await addMedia(bgInfo.blob));
      if (fills) bg = `<p:bg><p:bgPr><a:blipFill dpi="0" rotWithShape="1"><a:blip r:embed="${r}"/><a:srcRect/><a:stretch><a:fillRect/></a:stretch></a:blipFill><a:effectLst/></p:bgPr></p:bg>`;
      else tree += picture(r, id++, T.ox, T.oy, page.width * s, page.height * s, "Fundo", true);
    } else if (bgInfo?.color && bgInfo.color.toUpperCase() !== "FFFFFF") {
      bg = `<p:bg><p:bgPr><a:solidFill><a:srgbClr val="${bgInfo.color.toUpperCase()}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg>`;
    }
    for (const im of page.images) {
      const m = await addMedia(im.blob);
      tree += picture(rid(m), id++, T.x(im.x0), T.y(im.top), (im.x1 - im.x0) * s, (im.bottom - im.top) * s);
    }
    // ordem de leitura: de cima para baixo, da esquerda para a direita
    const blocks = [...page.blocks].sort((a, b) => a.top - b.top || a.x0 - b.x0);
    for (const b of blocks) if (b.text?.trim()) tree += textBox(b, id++, T, slide.w);

    zip.file(`ppt/slides/slide${n + 1}.xml`, `${XML}<p:sld ${NS}><p:cSld>${bg}<p:spTree>${EMPTY_TREE}${tree}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`);
    zip.file(`ppt/slides/_rels/slide${n + 1}.xml.rels`, rels(slideRels));
  }
  for (const m of media) zip.file(`ppt/media/${m.name}`, m.blob);

  const ids = pages.map((_, i) => `<p:sldId id="${256 + i}" r:id="rId${i + 3}"/>`).join("");
  zip.file("ppt/presentation.xml", `${XML}<p:presentation ${NS} saveSubsetFonts="1"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${ids}</p:sldIdLst><p:sldSz cx="${emu(slide.w)}" cy="${emu(slide.h)}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`);
  zip.file("ppt/_rels/presentation.xml.rels", rels([
    ["rId1", "slideMaster", "slideMasters/slideMaster1.xml"],
    ["rId2", "theme", "theme/theme1.xml"],
    ...pages.map((_, i) => [`rId${i + 3}`, "slide", `slides/slide${i + 1}.xml`]),
    ["rIdProps", "presProps", "presProps.xml"],
    ["rIdView", "viewProps", "viewProps.xml"],
    ["rIdTables", "tableStyles", "tableStyles.xml"],
  ]));
  // o PowerPoint sempre grava estes três; alguns reclamam se faltarem
  zip.file("ppt/presProps.xml", `${XML}<p:presentationPr ${NS}/>`);
  zip.file("ppt/viewProps.xml", `${XML}<p:viewPr ${NS}><p:normalViewPr><p:restoredLeft sz="15620"/><p:restoredTop sz="94660"/></p:normalViewPr><p:gridSpacing cx="72008" cy="72008"/></p:viewPr>`);
  zip.file("ppt/tableStyles.xml", `${XML}<a:tblStyleLst xmlns:a="${NS_A}" def="{5C22544A-7EE6-4342-B048-85BDC9FD1C3A}"/>`);
  zip.file("ppt/slideMasters/slideMaster1.xml", MASTER);
  zip.file("ppt/slideMasters/_rels/slideMaster1.xml.rels", rels([["rId1", "slideLayout", "../slideLayouts/slideLayout1.xml"], ["rId2", "theme", "../theme/theme1.xml"]]));
  zip.file("ppt/slideLayouts/slideLayout1.xml", LAYOUT);
  zip.file("ppt/slideLayouts/_rels/slideLayout1.xml.rels", rels([["rId1", "slideMaster", "../slideMasters/slideMaster1.xml"]]));
  zip.file("ppt/theme/theme1.xml", THEME);

  const now = new Date().toISOString().replace(/\.\d+Z$/, "Z");
  zip.file("docProps/core.xml", `${XML}<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${esc(title)}</dc:title><dc:creator>md-converter</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${now}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${now}</dcterms:modified></cp:coreProperties>`);
  zip.file("docProps/app.xml", `${XML}<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>md-converter</Application><Slides>${pages.length}</Slides></Properties>`);
  zip.file("_rels/.rels", rels([
    ["rId1", "officeDocument", "ppt/presentation.xml"],
    ["rId2", "../package/2006/relationships/metadata/core-properties", "docProps/core.xml"],
    ["rId3", "extended-properties", "docProps/app.xml"],
  ]).replace(`${REL}/../package/2006/relationships/metadata/core-properties`, "http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties"));

  const ct = "application/vnd.openxmlformats-officedocument.presentationml";
  zip.file("[Content_Types].xml", `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
    '<Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/>' +
    `<Override PartName="/ppt/presentation.xml" ContentType="${ct}.presentation.main+xml"/>` +
    `<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="${ct}.slideMaster+xml"/>` +
    `<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="${ct}.slideLayout+xml"/>` +
    pages.map((_, i) => `<Override PartName="/ppt/slides/slide${i + 1}.xml" ContentType="${ct}.slide+xml"/>`).join("") +
    `<Override PartName="/ppt/presProps.xml" ContentType="${ct}.presProps+xml"/><Override PartName="/ppt/viewProps.xml" ContentType="${ct}.viewProps+xml"/><Override PartName="/ppt/tableStyles.xml" ContentType="${ct}.tableStyles+xml"/>` +
    '<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>' +
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>' +
    '<Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>' +
    "</Types>");

  return zip.generateAsync({ type: "blob", mimeType: `${ct}.presentation`, compression: "DEFLATE" });
}
