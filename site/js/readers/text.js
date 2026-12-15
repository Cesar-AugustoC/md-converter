// Arquivos de texto: TXT, Markdown, HTML, JSON, XML, RTF e código-fonte.

import { codeBlock, escapeHtml, htmlToMarkdown, markdownTable, tidy } from "../markdown.js";

export const CODE_LANGS = {
  js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "jsx", ts: "typescript", tsx: "tsx",
  py: "python", java: "java", c: "c", h: "c", cpp: "cpp", hpp: "cpp", cc: "cpp", cs: "csharp",
  go: "go", rs: "rust", rb: "ruby", php: "php", swift: "swift", kt: "kotlin", scala: "scala",
  sql: "sql", sh: "bash", bash: "bash", zsh: "bash", ps1: "powershell", bat: "bat", cmd: "bat",
  css: "css", scss: "scss", less: "less", yaml: "yaml", yml: "yaml", toml: "toml", ini: "ini",
  cfg: "ini", conf: "ini", r: "r", lua: "lua", dart: "dart", vue: "vue", svelte: "svelte", pl: "perl",
  dockerfile: "dockerfile", makefile: "makefile", graphql: "graphql", proto: "protobuf", log: "",
};

/** Lê bytes como texto: UTF-8 (com ou sem BOM), UTF-16 ou Windows-1252 (arquivos antigos). */
export function decodeText(buffer) {
  const bytes = new Uint8Array(buffer);
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(bytes.subarray(2));
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/^\uFEFF/, "");
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/** Texto puro: mantém o conteúdo, mas reconhece listas e títulos "sublinhados". */
export function plainTextToMarkdown(text) {
  return tidy(text
    .replace(/^(.+)\n={3,}\s*$/gm, "# $1")
    .replace(/^(.+)\n-{3,}\s*$/gm, "## $1")
    .replace(/^(\s*)[•◦▪●■]\s+/gm, "$1- "));
}

export function jsonToMarkdown(text) {
  let data;
  try { data = JSON.parse(text); } catch { return codeBlock(text, "json"); }
  // lista de objetos simples vira tabela
  if (Array.isArray(data) && data.length && data.every((r) => r && typeof r === "object" && !Array.isArray(r))) {
    const keys = [...new Set(data.flatMap(Object.keys))];
    const flat = data.every((r) => Object.values(r).every((v) => v === null || typeof v !== "object"));
    if (flat && keys.length <= 20) return markdownTable([keys, ...data.map((r) => keys.map((k) => r[k] ?? ""))]);
  }
  return codeBlock(JSON.stringify(data, null, 2), "json");
}

export const htmlFileToMarkdown = (text, media = null) => htmlToMarkdown(text, { keepImages: true, media });

/* RTF ---------------------------------------------------------------------------------------- */

const RTF_SKIP = new Set(["fonttbl", "colortbl", "stylesheet", "info", "pict", "header", "footer", "headerl",
  "headerr", "footerl", "footerr", "listtable", "listoverridetable", "rsidtbl", "generator", "xmlnstbl",
  "themedata", "colorschememapping", "latentstyles", "datastore", "mmathPr", "pgdsctbl", "object", "fldinst",
  "bkmkstart", "bkmkend", "footnote", "annotation", "nonshppict", "shp", "revtbl", "filetbl", "wgrffmtfilter"]);

export function rtfToMarkdown(rtf) {
  const cp1252 = new TextDecoder("windows-1252");
  let html = "<p>", i = 0;
  const stack = [];
  let state = { bold: false, italic: false, skip: false, uc: 1 };
  let open = { bold: false, italic: false };
  const setFormat = (s) => {
    if (open.italic && !s.italic) { html += "</em>"; open.italic = false; }
    if (open.bold && !s.bold) { if (open.italic) { html += "</em>"; open.italic = false; } html += "</strong>"; open.bold = false; }
    if (!open.bold && s.bold) { html += "<strong>"; open.bold = true; }
    if (!open.italic && s.italic) { html += "<em>"; open.italic = true; }
  };
  const emit = (text) => { if (!state.skip && text) { setFormat(state); html += escapeHtml(text); } };
  const endPara = () => { setFormat({ bold: false, italic: false }); html += "</p><p>"; };
  let skipChars = 0;

  while (i < rtf.length) {
    const ch = rtf[i];
    if (ch === "{") { stack.push(state); state = { ...state }; i++; continue; }
    if (ch === "}") { state = stack.pop() || state; i++; continue; }
    if (ch === "\\") {
      const next = rtf[i + 1];
      if (next === "'") {
        const byte = parseInt(rtf.substr(i + 2, 2), 16);
        if (skipChars > 0) skipChars--; else emit(cp1252.decode(new Uint8Array([byte])));
        i += 4; continue;
      }
      if (next === "*") { state.skip = true; i += 2; continue; }
      if ("\\{}".includes(next)) { emit(next); i += 2; continue; }
      if (next === "~") { emit("\u00a0"); i += 2; continue; }
      if (next === "\n" || next === "\r") { if (!state.skip) endPara(); i += 2; continue; }
      const m = /^([a-zA-Z]+)(-?\d+)? ?/.exec(rtf.slice(i + 1, i + 40));
      if (!m) { i += 2; continue; }
      const [all, word, numStr] = m;
      const num = numStr === undefined ? null : Number(numStr);
      i += 1 + all.length;
      if (RTF_SKIP.has(word)) { state.skip = true; continue; }
      switch (word) {
        case "par": case "sect": case "row": if (!state.skip) endPara(); break;
        case "line": if (!state.skip) html += "<br>"; break;
        case "tab": case "cell": emit("\t"); break;
        case "b": state.bold = num !== 0; break;
        case "i": state.italic = num !== 0; break;
        case "plain": state.bold = false; state.italic = false; break;
        case "uc": state.uc = num ?? 1; break;
        case "u": emit(String.fromCharCode(num < 0 ? num + 65536 : num)); skipChars = state.uc; break;
        case "emdash": emit("—"); break; case "endash": emit("–"); break;
        case "bullet": emit("•"); break;
        case "lquote": emit("‘"); break; case "rquote": emit("’"); break;
        case "ldblquote": emit("“"); break; case "rdblquote": emit("”"); break;
        default: break;
      }
      continue;
    }
    if (ch === "\r" || ch === "\n") { i++; continue; }
    if (skipChars > 0) { skipChars--; i++; continue; }
    // texto comum até o próximo caractere especial
    let j = i;
    while (j < rtf.length && !"\\{}\r\n".includes(rtf[j])) j++;
    emit(rtf.slice(i, j));
    i = j;
  }
  setFormat({ bold: false, italic: false });
  html += "</p>";
  return htmlToMarkdown(html.replace(/<p>\s*•\s*/g, "<p>- "));
}

export async function textFileToMarkdown(text, ext, { media = null } = {}) {
  switch (ext) {
    case "md": case "markdown": return tidy(text);
    case "txt": case "text": return plainTextToMarkdown(text);
    case "html": case "htm": case "xhtml": return htmlFileToMarkdown(text, media);
    case "json": return jsonToMarkdown(text);
    case "xml": case "svgxml": return codeBlock(text.trim(), "xml");
    case "rtf": return rtfToMarkdown(text);
    default: return codeBlock(text.replace(/\s+$/, ""), CODE_LANGS[ext] ?? "");
  }
}
