// HTML -> Markdown (turndown) e utilidades de texto usadas por todos os leitores.

import { getTurndown } from "./loader.js";

/** Padroniza: sem espaços no fim das linhas e no máximo uma linha em branco seguida. */
export function tidy(markdown) {
  const text = String(markdown)
    .replace(/\r\n?/g, "\n")
    .split("\n").map((l) => l.trimEnd()).join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return text ? text + "\n" : "";
}

export const escapeHtml = (s) =>
  String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

/** Monta uma tabela Markdown. A primeira linha vira o cabeçalho. */
export function markdownTable(rows) {
  rows = rows.filter((r) => r.some((c) => String(c ?? "").trim() !== ""));
  if (!rows.length) return "";
  const width = Math.max(...rows.map((r) => r.length));
  const cell = (c) => String(c ?? "").replace(/\s*\n\s*/g, " ").replace(/\|/g, "\\|").trim();
  const line = (r) => "| " + Array.from({ length: width }, (_, i) => cell(r[i])).join(" | ") + " |";
  return [line(rows[0]), "| " + Array(width).fill("---").join(" | ") + " |", ...rows.slice(1).map(line)].join("\n");
}

/** Bloco de código cercado, com cerca maior que qualquer sequência de ``` dentro do texto. */
export function codeBlock(code, lang = "") {
  const longest = Math.max(2, ...(code.match(/`+/g) || []).map((m) => m.length));
  const fence = "`".repeat(longest + 1);
  return `${fence}${lang}\n${code.replace(/\n+$/, "")}\n${fence}`;
}

/**
 * Imagens que vão junto com o .md, na pasta "imagens/". add() devolve o caminho para usar no
 * Markdown; a mesma imagem repetida (um logotipo em todas as páginas) é guardada uma vez só.
 */
export function createMedia() {
  const list = [], seen = new Map();
  return {
    list,
    add(data, ext = "png") {
      const bytes = data instanceof Uint8Array ? data : new Uint8Array(data);
      const key = `${bytes.length}:${bytes.subarray(0, 48).join(",")}:${bytes.subarray(-48).join(",")}`;
      if (seen.has(key)) return seen.get(key);
      const name = `imagens/imagem-${String(list.length + 1).padStart(2, "0")}.${String(ext).toLowerCase().replace("jpeg", "jpg")}`;
      list.push({ name, data: bytes });
      seen.set(key, name);
      return name;
    },
  };
}

const MIME_EXT = { "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp", "image/svg+xml": "svg",
  "image/bmp": "bmp", "image/tiff": "tif", "image/x-emf": "emf", "image/emf": "emf", "image/x-wmf": "wmf", "image/wmf": "wmf" };
export const extFromMime = (mime = "") => MIME_EXT[mime.toLowerCase()] || mime.split("/")[1]?.replace(/[^a-z0-9]/gi, "") || "bin";
export const base64Bytes = (b64) => Uint8Array.from(atob(b64.replace(/\s+/g, "")), (c) => c.charCodeAt(0));

/** Imagem embutida em "data:image/png;base64,..." vai para a pasta de imagens. */
export function dataUrlToMedia(src, media) {
  const m = /^data:(image\/[^;,]+)(;base64)?,(.*)$/is.exec(src);
  if (!m) return null;
  const bytes = m[2] ? base64Bytes(m[3]) : new TextEncoder().encode(decodeURIComponent(m[3]));
  return media.add(bytes, extFromMime(m[1]));
}

/** Texto alternativo que é só o nome do arquivo ou "Picture 1" (gerado pelo programa) não diz nada. */
export const cleanAlt = (alt = "") => {
  const a = alt.trim();
  return /[\\/]|\.(png|jpe?g|gif|bmp|svg|webp|emf|wmf|tiff?)$/i.test(a) || /^(picture|image|imagem|figura|graphic|gr[aá]fico|img|foto|photo)\s*\d*$/i.test(a) ? "" : a.replace(/[[\]]/g, "");
};

export async function htmlToMarkdown(html, { keepImages = false, media = null } = {}) {
  const { TurndownService, gfm } = await getTurndown();
  const doc = typeof html === "string" ? new DOMParser().parseFromString(html, "text/html") : html;
  doc.querySelectorAll("script, style, noscript, head, iframe, object, embed, nav, svg").forEach((el) => el.remove());
  // imagens: as da pasta "imagens/" (quando o .md vai num .zip) e as com endereço na internet;
  // base64 solto deixaria o .md gigante
  doc.querySelectorAll("img").forEach((img) => {
    const src = img.getAttribute("src") || "";
    img.setAttribute("alt", cleanAlt(img.getAttribute("alt") || ""));
    if (src.startsWith("imagens/")) return;
    const saved = media && src.startsWith("data:") ? dataUrlToMedia(src, media) : null;
    if (saved) img.setAttribute("src", saved);
    else if (!(keepImages || media) || !/^https?:/i.test(src)) img.remove();
  });
  // título já é destacado: negrito dentro dele só polui ("# **Título**")
  doc.querySelectorAll("h1 strong, h1 b, h2 strong, h2 b, h3 strong, h3 b, h4 strong, h4 b, h5 strong, h5 b, h6 strong, h6 b, th strong, th b")
    .forEach((el) => el.replaceWith(...el.childNodes));
  // células de tabela não podem ter quebra de linha em Markdown: desfaz os <p> de dentro delas
  doc.querySelectorAll("td p, th p, td br, th br").forEach((el) => {
    if (el.nodeName === "BR") { el.replaceWith(" "); return; }
    if (el.previousSibling) el.before(" ");
    el.replaceWith(...el.childNodes);
  });
  // o plugin de tabelas só converte tabelas com cabeçalho: usa a 1ª linha como cabeçalho
  doc.querySelectorAll("table").forEach((table) => {
    if (table.querySelector("th")) return;
    table.querySelector("tr")?.querySelectorAll("td").forEach((td) => {
      const th = doc.createElement("th");
      th.innerHTML = td.innerHTML;
      td.replaceWith(th);
    });
  });

  const turndown = new TurndownService({
    headingStyle: "atx", bulletListMarker: "-", codeBlockStyle: "fenced", emDelimiter: "*", hr: "---",
  });
  turndown.use(gfm.gfm);
  // itens de lista com um espaço só ("- item") e recuo de 2/3 espaços nos níveis internos
  turndown.addRule("listItem", {
    filter: "li",
    replacement(content, node) {
      const parent = node.parentNode;
      let prefix = "- ";
      if (parent.nodeName === "OL") {
        const start = Number(parent.getAttribute("start") || 1);
        prefix = `${start + Array.prototype.indexOf.call(parent.children, node)}. `;
      }
      content = content.replace(/^\n+/, "").replace(/\n+$/, "\n").replace(/\n/gm, "\n" + " ".repeat(prefix.length));
      return prefix + content + (node.nextSibling && !/\n$/.test(content) ? "\n" : "");
    },
  });
  // blocos <pre> com a linguagem indicada em class="language-xxx"
  turndown.addRule("pre", {
    filter: (node) => node.nodeName === "PRE",
    replacement(_, node) {
      const code = node.querySelector("code") || node;
      const lang = ((code.className || "").match(/(?:language|lang)-([\w+-]+)/) || [])[1] || "";
      return "\n\n" + codeBlock(code.textContent, lang) + "\n\n";
    },
  });
  // escapa só * e _ (o padrão do turndown também escapa "1." e deixa o texto cheio de "\")
  turndown.escape = (text) => text.replace(/([*_])/g, "\\$1");
  return tidy(turndown.turndown(doc.body || doc.documentElement));
}
