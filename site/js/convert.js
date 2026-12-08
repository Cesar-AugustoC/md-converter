// Escolhe o conversor pela extensão do arquivo. Tudo roda no navegador.
// As bibliotecas mammoth, TurndownService e turndownPluginGfm são carregadas
// como <script> no index.html (variáveis globais).

import { pdfToMarkdown } from "./pdf.js";

export const EXTENSIONS = [".pdf", ".docx", ".html", ".htm", ".txt", ".md"];
export const NEEDS_DESKTOP = [".doc", ".odt", ".rtf"];

// O mammoth já entende "Título 1", "Título 2"... mas não o estilo "Título" (Title) do Word.
const STYLE_MAP = ["p[style-name='Title'] => h1:fresh", "p[style-name='Subtitle'] => p > em:fresh"];

function htmlToMarkdown(html) {
  const doc = new DOMParser().parseFromString(html, "text/html");
  doc.querySelectorAll("script, style, noscript, img, head").forEach((el) => el.remove());
  // células de tabela não podem ter quebra de linha em Markdown: desfaz os <p> de dentro delas
  doc.querySelectorAll("td p, th p").forEach((p) => {
    if (p.previousSibling) p.before(" ");
    p.replaceWith(...p.childNodes);
  });
  // o plugin de tabelas só converte tabelas com cabeçalho: usa a 1ª linha como cabeçalho
  doc.querySelectorAll("table").forEach((table) => {
    if (table.querySelector("th")) return;
    const first = table.querySelector("tr");
    first?.querySelectorAll("td").forEach((td) => {
      const th = doc.createElement("th");
      th.innerHTML = td.textContent.trim();
      td.replaceWith(th);
    });
  });

  const turndown = new TurndownService({
    headingStyle: "atx", bulletListMarker: "-", codeBlockStyle: "fenced", emDelimiter: "*",
  });
  turndown.use(turndownPluginGfm.gfm);
  // itens de lista com um espaço só ("- item"), como na versão Python
  turndown.addRule("listItem", {
    filter: "li",
    replacement(content, node) {
      const parent = node.parentNode;
      let prefix = "- ";
      if (parent.nodeName === "OL") {
        const start = Number(parent.getAttribute("start") || 1);
        prefix = `${start + Array.prototype.indexOf.call(parent.children, node)}. `;
      }
      content = content.replace(/^\n+/, "").replace(/\n+$/, "\n")
        .replace(/\n/gm, "\n" + " ".repeat(prefix.length));
      return prefix + content + (node.nextSibling && !/\n$/.test(content) ? "\n" : "");
    },
  });
  // escapa só * e _ (o padrão do turndown também escapa "1." e deixa o texto cheio de "\")
  turndown.escape = (text) => text.replace(/([*_])/g, "\\$1");
  return turndown.turndown(doc.body);
}

async function readText(file) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^\uFEFF/, "");
  } catch {
    return new TextDecoder("windows-1252").decode(bytes); // arquivos antigos do Windows
  }
}

/** Padroniza: sem espaços no fim das linhas e no máximo uma linha em branco seguida. */
export function tidy(markdown) {
  const text = markdown
    .replace(/\r\n?/g, "\n")
    .split("\n").map((l) => l.trimEnd()).join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return text ? text + "\n" : "";
}

export async function convertFile(file) {
  const ext = "." + file.name.split(".").pop().toLowerCase();
  let markdown;
  if (ext === ".pdf") {
    markdown = await pdfToMarkdown(await file.arrayBuffer());
  } else if (ext === ".docx") {
    const result = await mammoth.convertToHtml(
      { arrayBuffer: await file.arrayBuffer() },
      { styleMap: STYLE_MAP, convertImage: mammoth.images.imgElement(() => ({})) },
    );
    markdown = htmlToMarkdown(result.value);
  } else if (ext === ".html" || ext === ".htm") {
    markdown = htmlToMarkdown(await readText(file));
  } else if (ext === ".txt" || ext === ".md") {
    markdown = await readText(file);
  } else if (NEEDS_DESKTOP.includes(ext)) {
    throw new Error(`Arquivos ${ext} só funcionam na versão para computador (precisa do LibreOffice). ` +
      "Dica: abra no Word/LibreOffice e salve como .docx.");
  } else {
    throw new Error(`Formato não suportado. Use: ${EXTENSIONS.join(", ")}`);
  }
  return tidy(markdown);
}
