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

export async function htmlToMarkdown(html, { keepImages = false } = {}) {
  const { TurndownService, gfm } = await getTurndown();
  const doc = typeof html === "string" ? new DOMParser().parseFromString(html, "text/html") : html;
  doc.querySelectorAll("script, style, noscript, head, iframe, object, embed, nav, svg").forEach((el) => el.remove());
  // imagens: mantém só as que têm endereço na internet (base64 deixaria o .md gigante)
  doc.querySelectorAll("img").forEach((img) => {
    const src = img.getAttribute("src") || "";
    if (!keepImages || !/^https?:/i.test(src)) img.remove();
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
