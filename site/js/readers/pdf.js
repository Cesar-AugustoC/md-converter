// PDF -> Markdown.
//
// Um PDF só guarda letras soltas em posições da página. Este leitor reconstrói a estrutura:
//   - fontes: negrito, itálico e fonte de código (monoespaçada) viram **, * e `código`;
//   - títulos: fontes maiores que o texto normal viram #, ## ... (a maior = #);
//   - colunas: texto em duas colunas é lido coluna por coluna, não linha por linha;
//   - tabelas: linhas com blocos de texto alinhados verticalmente viram tabela Markdown;
//   - listas (com níveis pelo recuo), blocos de código, citações e links;
//   - cabeçalho, rodapé e número de página que se repetem são removidos;
//   - parágrafos são remontados (inclusive entre páginas) e a hifenização é desfeita;
//   - páginas escaneadas (só imagem) são lidas com OCR.

import { getPdfjs } from "../loader.js";
import { ocrCanvas } from "./ocr.js";
import { codeBlock, markdownTable } from "../markdown.js";

const BULLET_RE = /^[•◦▪▫●○■□►▸‣⁃–—·*\-\uf0b7\uf0a7\uf076\uf0d8\uf0fc\uf06c\uf0a8](?=\s|$)/;
const NUMBER_RE = /^(\(?\d{1,3}[.)]|\(?[a-zA-Z][.)]|\(?[ivxIVX]{1,4}[.)])(?=\s)/;
const PAGE_NUMBER_RE = /^((p[áa]g(ina)?|page)\.?\s*)?\d{1,4}(\s*(de|of|\/)\s*\d{1,4})?$/i;
const SENTENCE_END_RE = /[.!?:;"”»)]$/;
const MAX_HEADING = 4;

/* ----------------------------------------------------------------------------------------- */
/* 1. Ler os pedaços de texto de cada página, com fonte, tamanho, posição e link              */
/* ----------------------------------------------------------------------------------------- */

function fontStyle(name = "", family = "") {
  const n = `${name} ${family}`.toLowerCase();
  return {
    bold: /bold|black|heavy|semibold|demibold|extrabold|\bdemi\b|,b\b|-b\b/.test(n),
    italic: /italic|oblique|\bit\b|-it\b|,i\b/.test(n),
    mono: /mono|courier|consol|menlo|inconsolata|code|typewriter|fixed|lucida console/.test(n),
  };
}

/** Nome da família para planilhas/Word: "BUHODG+Calibri-Bold" -> "Calibri", "TimesNewRomanPSMT" -> "Times New Roman". */
export function cleanFamily(name = "") {
  let n = name.replace(/^[A-Z]{6}\+/, "").split(/[-,]/)[0].replace(/(PS)?MT$|PS$/, "");
  const known = { TimesNewRoman: "Times New Roman", CourierNew: "Courier New", ArialNarrow: "Arial Narrow", SegoeUI: "Segoe UI",
    TrebuchetMS: "Trebuchet MS", ComicSansMS: "Comic Sans MS", CenturyGothic: "Century Gothic", BookAntiqua: "Book Antiqua" };
  n = known[n] || n.replace(/([a-z])([A-Z])/g, "$1 $2");
  return /^(g_d|T\d|F\d|sans-serif|serif|monospace)/i.test(n) || !n ? "" : n;
}

export async function readPage(page, OPS) {
  const viewport = page.getViewport({ scale: 1 });
  const H = viewport.height;
  const [content, ops, annotations] = await Promise.all([
    page.getTextContent(),
    page.getOperatorList(), // carrega as fontes, para sabermos o nome real (ex.: "Arial-BoldMT")
    page.getAnnotations().catch(() => []),
  ]);

  const links = annotations
    .filter((a) => a.subtype === "Link" && a.url && a.rect)
    .map((a) => {
      const [x1, y1, x2, y2] = viewport.convertToViewportRectangle(a.rect);
      return { url: a.url, x1: Math.min(x1, x2), x2: Math.max(x1, x2), y1: Math.min(y1, y2), y2: Math.max(y1, y2) };
    });

  const fontCache = new Map();
  const styleOf = (fontName) => {
    if (!fontCache.has(fontName)) {
      let real = "";
      try { real = page.commonObjs.get(fontName)?.name || ""; } catch { /* fonte ainda não carregada */ }
      const style = { ...fontStyle(real, content.styles[fontName]?.fontFamily), family: cleanFamily(real) };
      if (/math|cmmi|cmsy|cmex|cmr\d/i.test(real)) style.mono = false; // fonte de fórmula não é código
      fontCache.set(fontName, style);
    }
    return fontCache.get(fontName);
  };

  const items = [];
  for (const it of content.items) {
    if (!it.str || !it.transform) continue;
    const [a, b, c, d, e, f] = viewport.transform;
    // posição na página (de cima para baixo), já com a rotação da página aplicada
    const tx = [
      a * it.transform[0] + c * it.transform[1], b * it.transform[0] + d * it.transform[1],
      a * it.transform[2] + c * it.transform[3], b * it.transform[2] + d * it.transform[3],
      a * it.transform[4] + c * it.transform[5] + e, b * it.transform[4] + d * it.transform[5] + f,
    ];
    if (Math.abs(tx[1]) > Math.abs(tx[0]) * 0.2) continue; // texto vertical/girado (marcas laterais)
    const size = Math.hypot(tx[2], tx[3]) || it.height || 10;
    const width = it.width * (viewport.scale || 1);
    const item = { str: it.str, x: tx[4], baseline: tx[5], size, width, ...styleOf(it.fontName) };
    const cx = item.x + width / 2, cy = item.baseline - size / 3;
    item.link = links.find((l) => cx >= l.x1 && cx <= l.x2 && cy >= l.y1 - 2 && cy <= l.y2 + 2)?.url || null;
    items.push(item);
  }

  fixMath(items);
  // símbolos de fórmula desenhados (não são texto): onde estão, para tirar do fundo nos slides/Word
  const marks = [];
  if (items.some(isOfficeMathGap)) await fixDelimiters(page, items, marks).catch(() => {});

  const imageOps = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject,
    OPS.paintImageXObjectRepeat, OPS.paintInlineImageXObjectGroup, OPS.paintImageMaskXObjectGroup].filter((v) => v != null));
  const hasImages = ops.fnArray.some((fn) => imageOps.has(fn));
  return { width: viewport.width, height: H, items, hasImages, ops, viewport, marks };
}

/* Fórmulas ------------------------------------------------------------------------------------ */

// letras matemáticas (𝑓, 𝑥, 𝛿...: itálico, negrito, grego de fórmula)
const MATH_ALNUM = /[\u{1D400}-\u{1D7FF}]/u;
const COMBINING_ONLY = /^\s*\p{M}+\s*$/u;
// acentos "soltos" (desenhados em cima da letra) -> acento que combina com a letra
const SPACING_ACCENT = { "ˆ": "\u0302", "^": "\u0302", "˜": "\u0303", "~": "\u0303", "¯": "\u0304", "ˉ": "\u0304", "˙": "\u0307", "¨": "\u0308",
  "´": "\u0301", "`": "\u0300", "ˇ": "\u030C", "˘": "\u0306", "→": "\u20D7", "⃗": "\u20D7" };
// fonte de símbolos grandes do LaTeX (cmex): não diz o que cada desenho é, então a tabela é daqui
const CMEX = { P: "∑", X: "∑", Q: "∏", Y: "∏", R: "∫", Z: "∫", H: "∮", I: "∮", S: "⋃", "[": "⋃", T: "⋂", "\\": "⋂",
  V: "⋀", "^": "⋀", W: "⋁", _: "⋁", p: "√", q: "√", r: "√", s: "√", t: "√",
  "\x00": "(", "\x10": "(", "\x12": "(", "\x20": "(", "\x01": ")", "\x11": ")", "\x13": ")", "!": ")",
  "\x02": "[", "\x14": "[", '"': "[", h: "[", "\x03": "]", "\x15": "]", "#": "]", i: "]",
  "\x08": "{", "\x1A": "{", "(": "{", n: "{", "\x09": "}", "\x1B": "}", ")": "}", o: "}", "\x0C": "|", "\x0D": "‖" };
const isOperator = (it) => it.cmex && /[∑∏∫∮⋃⋂⋀⋁]/.test(it.str);
const overlapX = (a, b) => Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));

/**
 * Arruma o texto das fórmulas (equações do Word/PowerPoint e do LaTeX):
 *  - o Office grava cada letra de fórmula duas vezes no PDF ("𝑓𝑓𝑥𝑥" para "𝑓𝑥"): desfaz;
 *  - símbolos grandes do LaTeX (somatório, integral, raiz) vêm como letras ("P", "p"): traduz;
 *  - acentos de fórmula (o "^" de f̂, a barra de x̄) vêm soltos: vão para depois da letra certa;
 *  - fração pequena empilhada (1 sobre n) vira "1/n";
 *  - subscritos e sobrescritos (xᵢ, x², limites do somatório) ficam na mesma linha, marcados como
 *    "sub"/"sup".
 */
// fontes do TeX com a codificação antiga (OT1): o acento vem antes da letra, como um caractere
// separado ("Regress˜ao", "observa¸c˜ao")
const TEX_FONT = /^(cm|lm|ec|tc|sf|bx)[a-z]*\d*$|^LMRoman|^LMSans/i;
const TEX_ACCENT = { "˜": "\u0303", "ˆ": "\u0302", "¨": "\u0308", "´": "\u0301", "`": "\u0300", "¸": "\u0327", "ˇ": "\u030C", "˘": "\u0306", "¯": "\u0304", "˙": "\u0307", "˚": "\u030A" };
const TEX_ACCENT_RE = /([˜ˆ¨´`¸ˇ˘¯˙˚])\s?(\p{L})/gu;

function fixMath(items) {
  for (const it of items) {
    if (TEX_FONT.test(it.family || "") && TEX_ACCENT_RE.test(it.str)) {
      TEX_ACCENT_RE.lastIndex = 0;
      it.str = it.str.replace(TEX_ACCENT_RE, (m, a, l) => (l === "ı" ? "i" : l) + TEX_ACCENT[a]).normalize("NFC");
    }
  }
  // acento no fim de um pedaço, desenhado em cima da primeira letra do pedaço seguinte
  for (const it of items) {
    const chars = Array.from(it.str), last = chars[chars.length - 1];
    const comb = TEX_ACCENT[last] || SPACING_ACCENT[last];
    if (!comb || chars.length < 2 && !TEX_FONT.test(it.family || "")) continue;
    const w = it.width / chars.length, a0 = it.x + it.width - w, a1 = it.x + it.width;
    const next = items.find((b) => b !== it && /^\p{L}/u.test(b.str) && Math.abs(b.baseline - it.baseline) < it.size * 0.6 &&
      b.x < a1 - w * 0.2 && b.x > a0 - it.size * 0.6);
    if (!next) continue;
    it.str = chars.slice(0, -1).join(""); // a largura fica: o pedaço seguinte começa por baixo do acento
    const nc = Array.from(next.str);
    nc[0] = (nc[0] === "ı" ? "i" : nc[0]) + comb;
    next.str = nc.join("").normalize("NFC");
  }
  for (const it of items) {
    if (/cmex/i.test(it.family || "") && Array.from(it.str).length === 1 && CMEX[it.str]) { it.str = CMEX[it.str]; it.cmex = true; continue; }
    const chars = Array.from(it.str);
    if (!chars.some((c) => MATH_ALNUM.test(c))) continue;
    // duplicação: toda sequência de letras matemáticas iguais tem tamanho par
    const runs = [];
    for (const c of chars) { const r = runs[runs.length - 1]; if (r && r.c === c) r.n++; else runs.push({ c, n: 1 }); }
    const mathRuns = runs.filter((r) => MATH_ALNUM.test(r.c));
    if (mathRuns.every((r) => r.n % 2 === 0)) it.str = runs.map((r) => r.c.repeat(MATH_ALNUM.test(r.c) ? r.n / 2 : r.n)).join("");
  }
  // acentos soltos: entram depois da letra que fica embaixo deles
  for (let i = items.length - 1; i >= 0; i--) {
    const mark = items[i], t = mark.str.trim();
    const combining = COMBINING_ONLY.test(mark.str);
    const spacing = !combining && SPACING_ACCENT[t] && mark.width < mark.size;
    if (!combining && !spacing) continue;
    const x = mark.x + mark.width / 2;
    const base = items.find((b) => b !== mark && /[\p{L}\p{N}]/u.test(b.str) && x >= b.x - 1 && x <= b.x + b.width + 1 &&
      Math.abs(b.baseline - mark.baseline) < Math.max(b.size, mark.size) * 0.6 && (combining || overlapX(b, mark) > Math.min(b.width, mark.width) * 0.4));
    if (!base) { if (combining) mark.str = t; continue; }
    const chars = Array.from(base.str);
    let k = Math.min(chars.length - 1, Math.max(0, Math.floor(((x - base.x) / (base.width || 1)) * chars.length)));
    while (k > 0 && !chars[k].trim()) k--; // nunca em cima de um espaço
    chars[k] += combining ? t : SPACING_ACCENT[t];
    base.str = chars.join("").normalize("NFC");
    items.splice(i, 1);
  }
  // linha de referência: a linha de texto normal mais próxima de uma altura y (perto de x)
  const rowAt = (y, x, minSize) => {
    let best = null;
    for (const m of items) {
      if (m.cmex || m.size < minSize || !m.str.trim() || Math.abs(m.x - x) > m.size * 15) continue;
      if (!best || Math.abs(m.baseline - y) < Math.abs(best.baseline - y)) best = m;
    }
    return best && Math.abs(best.baseline - y) < best.size * 0.6 ? best : null;
  };
  // há uma letra maior colada à esquerda? (então o que está em cima e embaixo são índices: xᵢ², ∑ᵢⁿ)
  const hasBase = (x, size) => items.some((m) => m.size > size * 1.15 && m.str.trim() && Math.abs(m.x + m.width - x) < 1.5);
  // fração empilhada: um pedaço pequeno acima e outro abaixo da linha, na mesma posição
  for (let i = 0; i < items.length; i++) {
    const a = items[i];
    if (!a.str.trim() || a.cmex) continue;
    const j = items.findIndex((b) => b !== a && b.str.trim() && !b.cmex && b.baseline - a.baseline > Math.max(a.size, b.size) * 0.5 &&
      b.baseline - a.baseline < Math.max(a.size, b.size) * 2 && overlapX(a, b) > Math.min(a.width, b.width) * 0.6);
    if (j < 0) continue;
    const b = items[j];
    const ref = rowAt((a.baseline + b.baseline) / 2, a.x, Math.max(a.size, b.size) * 1.1);
    if (!ref || a.baseline > ref.baseline - ref.size * 0.15 || b.baseline < ref.baseline + ref.size * 0.05) continue;
    if (hasBase(Math.min(a.x, b.x), Math.max(a.size, b.size))) continue;
    const wrap = (t) => (/^[\p{L}\p{N}.]+$/u.test(t.trim()) ? t.trim() : `(${t.trim()})`);
    Object.assign(a, { str: `${wrap(a.str)}/${wrap(b.str)}`, x: Math.min(a.x, b.x), width: Math.max(a.x + a.width, b.x + b.width) - Math.min(a.x, b.x), baseline: ref.baseline, size: ref.size, fraction: true });
    items.splice(j, 1);
    if (j < i) i--;
  }
  // símbolo grande (somatório, raiz): o desenho fica pendurado abaixo da linha de base; volta para a
  // linha de texto mais próxima do centro dele
  for (const it of items) if (it.cmex) { const ref = rowAt(it.baseline + it.size * 0.5, it.x, it.size * 0.9); if (ref) it.baseline = ref.baseline; }
  // subscrito/sobrescrito: letra menor logo depois de uma maior (ou de um somatório), um pouco
  // abaixo/acima da linha; o que vem colado num subscrito, do mesmo tamanho e altura, também é
  const original = new Map(items.map((it) => [it, it.baseline]));
  const ordered = items.filter((it) => it.str.trim()).sort((a, b) => a.x - b.x);
  for (const it of ordered) {
    const main = ordered.find((m) => m !== it && !m.script && !m.fraction && it.size <= m.size * 0.85 && it.size >= m.size * 0.45 &&
      Math.abs(original.get(it) - m.baseline) < m.size * 0.75 && it.x >= m.x + m.width - m.size * 0.15 && it.x <= m.x + m.width + m.size * 0.4);
    if (main) {
      const shift = original.get(it) - main.baseline;
      if (shift > main.size * 0.1) it.script = "sub";
      else if (shift < -main.size * 0.2) it.script = "sup";
      if (it.script) { it.baseline = main.baseline; continue; }
    }
    const prev = ordered.find((p) => p.script && Math.abs(p.x + p.width - it.x) < 1 && Math.abs(p.size - it.size) < 0.5 && Math.abs(original.get(p) - original.get(it)) < 1);
    if (prev) { it.script = prev.script; it.baseline = prev.baseline; }
  }
}

/*
 * Parênteses, colchetes e barras de fórmulas do Office: o PDF do Word/PowerPoint grava esses
 * símbolos como espaço (ou nem grava). O jeito de saber qual é cada um é olhar o desenho: a página
 * é desenhada (só a faixa das fórmulas importa) e cada traço alto e fino perto da fórmula é
 * classificado pela forma.
 */
const MATH_FONT = /math/i;
const isOfficeMathGap = (it) => MATH_FONT.test(it.family || "") && it.str.includes(" ");

async function fixDelimiters(page, items, marks = []) {
  const scale = 2.5;
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport }).promise;

  // trechos de fórmula: pedaços em fonte de fórmula na mesma linha, um perto do outro
  const math = items.filter((it) => MATH_FONT.test(it.family || "") && !it.script).sort((a, b) => a.baseline - b.baseline || a.x - b.x);
  const bands = [];
  for (const it of math) {
    const b = bands.find((g) => Math.abs(g.baseline - it.baseline) < it.size * 0.3 && it.x < g.x1 + it.size * 3 && it.x + it.width > g.x0 - it.size * 3);
    if (b) { b.x0 = Math.min(b.x0, it.x); b.x1 = Math.max(b.x1, it.x + it.width); b.size = Math.max(b.size, it.size); }
    else bands.push({ baseline: it.baseline, size: it.size, x0: it.x, x1: it.x + it.width });
  }
  const done = new Set(); // traço já usado (as faixas de linhas vizinhas se sobrepõem)
  for (const band of bands) {
    const s = band.size;
    const X0 = Math.max(0, Math.floor((band.x0 - s) * scale)), X1 = Math.min(canvas.width, Math.ceil((band.x1 + s) * scale));
    const Y0 = Math.max(0, Math.floor((band.baseline - s * 1.6) * scale)), Y1 = Math.min(canvas.height, Math.ceil((band.baseline + s * 0.8) * scale)); // colchetes grandes passam da linha
    const W = X1 - X0, H = Y1 - Y0;
    if (W < 4 || H < 4) continue;
    const { data } = ctx.getImageData(X0, Y0, W, H);
    // fundo: o tom mais comum; tinta: o que é bem diferente dele
    const counts = new Map();
    for (let i = 0; i < data.length; i += 16) { const k = (data[i] >> 4) << 8 | (data[i + 1] >> 4) << 4 | data[i + 2] >> 4; counts.set(k, (counts.get(k) || 0) + 1); }
    const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
    const bg = [(top >> 8) * 16 + 8, ((top >> 4) & 15) * 16 + 8, (top & 15) * 16 + 8];
    const ink = new Uint8Array(W * H);
    for (let p = 0; p < W * H; p++) {
      const i = p * 4;
      ink[p] = Math.hypot(data[i] - bg[0], data[i + 1] - bg[1], data[i + 2] - bg[2]) > 110 ? 1 : 0;
    }
    // pedaços de tinta ligados
    const seen = new Uint8Array(W * H);
    for (let p0 = 0; p0 < ink.length; p0++) {
      if (!ink[p0] || seen[p0]) continue;
      const stack = [p0], px = [];
      seen[p0] = 1;
      while (stack.length) {
        const p = stack.pop(); px.push(p);
        const x = p % W, y = (p - x) / W;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const nx = x + dx, ny = y + dy;
          if (nx < 0 || ny < 0 || nx >= W || ny >= H) continue;
          const q = ny * W + nx;
          if (ink[q] && !seen[q]) { seen[q] = 1; stack.push(q); }
        }
      }
      let minX = W, maxX = 0, minY = H, maxY = 0;
      for (const p of px) { const x = p % W, y = (p - x) / W; if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; }
      const w = maxX - minX + 1, h = maxY - minY + 1;
      if (h < s * scale * 0.85 || w > s * scale * 0.4 || h / w < 2.5) continue; // não é alto e fino
      if (minY === 0 || maxY === H - 1) continue; // cortado pela faixa: é de outra linha
      const cy = Y0 / scale + (minY + maxY) / 2 / scale;
      if (cy < band.baseline - s * 0.8 || cy > band.baseline + s * 0.2) continue; // centro fora desta linha
      const key = `${X0 + minX},${Y0 + minY}`;
      if (done.has(key)) continue;
      const sym = delimiterShape(px, W, minX, minY, w, h);
      if (!sym) continue;
      done.add(key);
      placeDelimiter(items, sym, (X0 + minX) / scale, w / scale, band);
      marks.push({ x0: (X0 + minX) / scale, x1: (X0 + maxX + 1) / scale, top: (Y0 + minY) / scale, bottom: (Y0 + maxY + 1) / scale });
    }
  }
}

/** "(", ")", "[", "]" ou "|" pela forma do traço; null se não parecer nenhum. */
function delimiterShape(px, W, minX, minY, w, h) {
  // em cada faixa de linhas (topo, meio, base): a parte mais larga da tinta
  const zone = (from, to) => {
    let best = null;
    const lo = new Map(), hi = new Map();
    for (const p of px) {
      const x = p % W, y = (p - x) / W - minY;
      if (y < from * h || y > to * h) continue;
      lo.set(y, Math.min(lo.get(y) ?? Infinity, x)); hi.set(y, Math.max(hi.get(y) ?? -Infinity, x));
    }
    for (const [y, l] of lo) { const span = hi.get(y) - l + 1; if (!best || span > best.span) best = { span, c: (l + hi.get(y)) / 2 - minX }; }
    return best;
  };
  const t = zone(0, 0.15), m = zone(0.45, 0.55), b = zone(0.85, 1);
  if (!t || !m || !b) return null;
  if (w <= Math.max(3, h * 0.12) && Math.abs(t.c - b.c) <= Math.max(1.5, w * 0.5)) return "|";
  // colchete: pontas retas em cima e embaixo, haste de um lado só
  if (t.span >= w * 0.7 && b.span >= w * 0.7 && m.span <= w * 0.5) return m.c < w / 2 ? "[" : "]";
  // parêntese: o meio fica para um lado das pontas
  const tol = w * 0.18;
  if (m.c < t.c - tol && m.c < b.c - tol) return "(";
  if (m.c > t.c + tol && m.c > b.c + tol) return ")";
  return null;
}

/** Põe o símbolo no lugar do espaço que está naquela posição, ou cria um pedaço novo. */
function placeDelimiter(items, sym, x0, width, band) {
  const x = x0 + width / 2;
  let best = null, bestDist = band.size * 0.35;
  for (const it of items) {
    if (!MATH_FONT.test(it.family || "") || Math.abs(it.baseline - band.baseline) > band.size * 0.6) continue;
    const chars = Array.from(it.str), w = (it.width || 0) / Math.max(1, chars.length);
    chars.forEach((c, k) => {
      if (c !== " ") return;
      const d = Math.abs(it.x + w * (k + 0.5) - x);
      if (d < bestDist) { bestDist = d; best = { it, k }; }
    });
  }
  if (best) {
    const chars = Array.from(best.it.str);
    chars[best.k] = sym;
    best.it.str = chars.join("");
    // o pedaço era só o "espaço" (às vezes o do índice, menor e mais baixo): fica com a posição do desenho e o tamanho da fórmula
    if (chars.length === 1) Object.assign(best.it, { x: x0, width, baseline: band.baseline, size: band.size, script: null });
    return;
  }
  const ref = items.find((it) => MATH_FONT.test(it.family || "") && Math.abs(it.baseline - band.baseline) < band.size * 0.3) || {};
  items.push({ ...ref, str: sym, x: x0, width, baseline: band.baseline, size: band.size, script: null, link: null });
}

/* ----------------------------------------------------------------------------------------- */
/* 2. Montar linhas e "segmentos" (blocos de texto separados por um vão grande na linha)      */
/* ----------------------------------------------------------------------------------------- */

const sameStyle = (a, b) => a.bold === b.bold && a.italic === b.italic && a.mono === b.mono && a.link === b.link && (a.script || null) === (b.script || null);

function pushRun(runs, text, style) {
  const last = runs[runs.length - 1];
  if (last && sameStyle(last, style)) last.text += text;
  else runs.push({ text, bold: style.bold, italic: style.italic, mono: style.mono, link: style.link, script: style.script || null });
}

function makeSegment(items) {
  const runs = [];
  let end = null;
  for (const it of items) {
    const gap = end === null ? 0 : it.x - end;
    const prevText = runs.length ? runs[runs.length - 1].text : "";
    if (runs.length && gap > it.size * 0.18 && !/\s$/.test(prevText) && !/^\s/.test(it.str)) {
      pushRun(runs, " ", runs[runs.length - 1]); // espaço com o estilo do texto anterior
    }
    pushRun(runs, it.str, it);
    end = it.x + it.width;
  }
  for (const r of runs) r.text = r.text.replace(/\s+/g, " ");
  const text = runs.map((r) => r.text).join("").trim();
  return {
    runs, text, items,
    x0: items[0].x, x1: Math.max(...items.map((i) => i.x + i.width)),
    size: Math.max(...items.map((i) => i.size)),
  };
}

export function buildLines(page) {
  const items = page.items.filter((i) => i.str.trim() || i.str === " ")
    .sort((a, b) => a.baseline - b.baseline || a.x - b.x);
  const rows = [];
  for (const it of items) {
    const row = rows.find((r) => Math.abs(r.baseline - it.baseline) < Math.min(r.size, it.size) * 0.45);
    if (row) { row.items.push(it); row.size = Math.max(row.size, it.size); }
    else rows.push({ baseline: it.baseline, size: it.size, items: [it] });
  }

  const lines = [];
  for (const row of rows) {
    const its = row.items.filter((i) => i.str.trim()).sort((a, b) => a.x - b.x);
    if (!its.length) continue;
    // divide a linha onde há um vão grande (colunas de tabela ou de página)
    const groups = [[its[0]]];
    for (let k = 1; k < its.length; k++) {
      const prev = groups[groups.length - 1];
      const end = Math.max(...prev.map((i) => i.x + i.width));
      // o vão é medido pelo tamanho das letras vizinhas (não pela maior da linha: um título grande
      // na mesma altura não pode juntar duas colunas de letra pequena), e uma coluna começa depois
      // de 1,5 letra de vão (entre palavras o vão é ~0,3)
      // (em letra de código o espaço é largo: "1  require(...)" é número de linha, não coluna)
      const last = prev[prev.length - 1];
      const near = Math.max(last.size, its[k].size);
      const factor = last.mono || its[k].mono ? 1.8 : 1.5;
      if (its[k].x - end > Math.max(near * factor, 9)) groups.push([its[k]]);
      else prev.push(its[k]);
    }
    let segments = groups.map(makeSegment).filter((s) => s.text);
    // "•" ou "1." separados do texto do item não são uma coluna: junta com o próximo
    for (let k = 0; k < segments.length - 1; k++) {
      if (BULLET_RE.test(segments[k].text) && segments[k].text.length <= 2 || /^\(?\w{1,3}[.)]$/.test(segments[k].text)) {
        const a = segments[k], b = segments[k + 1];
        segments.splice(k, 2, { ...b, runs: [...a.runs, { ...a.runs[0], text: " " }, ...b.runs], items: [...a.items, ...b.items], text: `${a.text} ${b.text}`, x0: a.x0 });
      }
    }
    if (!segments.length) continue;
    lines.push(lineFrom(segments, row.baseline));
  }
  return lines.sort((a, b) => a.baseline - b.baseline);
}

function lineFrom(segments, baseline) {
  const size = Math.max(...segments.map((s) => s.size));
  return {
    segments, baseline, size,
    top: baseline - size, bottom: baseline + size * 0.25,
    x0: Math.min(...segments.map((s) => s.x0)), x1: Math.max(...segments.map((s) => s.x1)),
    text: segments.map((s) => s.text).join(" "),
  };
}

/* ----------------------------------------------------------------------------------------- */
/* 3. Remover cabeçalho, rodapé e números de página                                           */
/* ----------------------------------------------------------------------------------------- */

function removeHeadersFooters(pages) {
  const key = (t) => t.toLowerCase().replace(/\d+/g, "#").replace(/\s+/g, " ").trim();
  const inMargin = (line, page) => line.top < page.height * 0.1 || line.bottom > page.height * 0.9;
  const counts = new Map();
  for (const page of pages) {
    const seen = new Set(page.lines.filter((l) => inMargin(l, page)).map((l) => key(l.text)));
    for (const k of seen) counts.set(k, (counts.get(k) || 0) + 1);
  }
  const minRepeat = Math.max(2, Math.ceil(pages.length * 0.5));
  let removed = 0;
  for (const page of pages) {
    page.lines = page.lines.filter((l) => {
      if (!inMargin(l, page)) return true;
      const drop = PAGE_NUMBER_RE.test(l.text.trim()) || (pages.length >= 3 && counts.get(key(l.text)) >= minRepeat);
      if (drop) removed++;
      return !drop;
    });
  }
  return removed;
}

/* ----------------------------------------------------------------------------------------- */
/* 4. Colunas: em páginas com duas colunas de texto, lê a da esquerda e depois a da direita   */
/* ----------------------------------------------------------------------------------------- */

function findGutter(lines) {
  if (lines.length < 12) return null;
  const left = Math.min(...lines.map((l) => l.x0)), right = Math.max(...lines.map((l) => l.x1));
  const width = right - left;
  if (width < 200) return null;
  const STEP = 2, bins = new Array(Math.ceil(width / STEP) + 1).fill(0);
  for (const l of lines) for (const s of l.segments) {
    for (let b = Math.floor((s.x0 - left) / STEP); b <= Math.floor((s.x1 - left) / STEP); b++) bins[b]++;
  }
  const limit = Math.max(1, lines.length * 0.04);
  let best = null;
  for (let b = Math.floor(bins.length * 0.3); b < bins.length * 0.7; b++) {
    if (bins[b] > limit) continue;
    let e = b;
    while (e + 1 < bins.length && bins[e + 1] <= limit) e++;
    if (!best || e - b > best.e - best.b) best = { b, e };
    b = e;
  }
  if (!best || (best.e - best.b + 1) * STEP < 10) return null;
  const gutter = { x0: left + best.b * STEP, x1: left + (best.e + 1) * STEP };
  // os dois lados precisam ter texto corrido (linhas longas), senão é só uma tabela
  const long = (s) => s.x1 - s.x0 > width * 0.25;
  const leftCount = lines.filter((l) => l.segments.some((s) => s.x1 <= gutter.x0 + 1 && long(s))).length;
  const rightCount = lines.filter((l) => l.segments.some((s) => s.x0 >= gutter.x1 - 1 && long(s))).length;
  if (leftCount < 5 || rightCount < 5 || leftCount < lines.length * 0.25 || rightCount < lines.length * 0.25) return null;
  return gutter;
}

function orderByColumns(lines) {
  const gutter = findGutter(lines);
  if (!gutter) return [lines];
  const flows = [];
  let leftCol = [], rightCol = [];
  const flush = () => {
    if (leftCol.length) flows.push(leftCol);
    if (rightCol.length) flows.push(rightCol);
    leftCol = []; rightCol = [];
  };
  for (const line of lines) {
    const crosses = line.segments.some((s) => s.x0 < gutter.x0 - 1 && s.x1 > gutter.x1 + 1);
    if (crosses) { flush(); flows.push([line]); continue; } // título ou figura que ocupa a largura toda
    const l = line.segments.filter((s) => s.x1 <= (gutter.x0 + gutter.x1) / 2);
    const r = line.segments.filter((s) => s.x1 > (gutter.x0 + gutter.x1) / 2);
    if (l.length) leftCol.push(lineFrom(l, line.baseline));
    if (r.length) rightCol.push(lineFrom(r, line.baseline));
  }
  flush();
  // junta fluxos vizinhos de uma linha só (títulos) com o que vem depois, para manter a ordem
  return flows;
}

/* ----------------------------------------------------------------------------------------- */
/* 5. Tabelas                                                                                  */
/* ----------------------------------------------------------------------------------------- */

function detectTable(lines, start) {
  const first = lines[start];
  if (first.segments.length < 2) return null;
  const anchors = first.segments.map((s) => ({ x0: s.x0, x1: s.x1 }));
  const tol = first.size * 1.5;
  const matchCol = (s) => anchors.findIndex((a) => Math.abs(s.x0 - a.x0) <= tol || (s.x0 < a.x1 && s.x1 > a.x0));
  const rows = [first];
  let j = start + 1;
  for (; j < lines.length; j++) {
    const line = lines[j], prev = lines[j - 1];
    if (line.top - prev.bottom > Math.max(line.size, prev.size) * 2.2) break;
    if (line.segments.length >= 2) {
      const matched = line.segments.filter((s) => matchCol(s) >= 0).length;
      if (matched < line.segments.length - 1 || matched < 1) break;
      for (const s of line.segments) {
        const k = matchCol(s);
        if (k >= 0) { anchors[k].x0 = Math.min(anchors[k].x0, s.x0); anchors[k].x1 = Math.max(anchors[k].x1, s.x1); }
        else if (anchors.length < 12) anchors.push({ x0: s.x0, x1: s.x1 });
      }
      rows.push(line);
    } else if (line.x0 > anchors[0].x1 + 2 && matchCol(line.segments[0]) > 0) {
      rows.push(line); // continuação de uma célula que quebrou de linha
    } else break;
  }
  const realRows = rows.filter((r) => r.segments.length >= 2).length;
  if (realRows < 2 || anchors.length < 2) return null;

  anchors.sort((a, b) => a.x0 - b.x0);
  const colOf = (s) => {
    let k = anchors.findIndex((a) => s.x0 < a.x1 && s.x1 > a.x0);
    if (k < 0) k = anchors.reduce((best, a, i) => (Math.abs(a.x0 - s.x0) < Math.abs(anchors[best].x0 - s.x0) ? i : best), 0);
    return k;
  };
  const table = [];
  for (const line of rows) {
    const isContinuation = line.segments.length === 1 && table.length;
    const cells = isContinuation ? table[table.length - 1] : anchors.map(() => []);
    for (const s of line.segments) {
      const cell = cells[colOf(s)];
      if (cell.length) cell.push({ text: " ", bold: false, italic: false, mono: false, link: null });
      cell.push(...s.runs);
    }
    if (!isContinuation) table.push(cells);
  }
  return { end: j, rows: table };
}

/* ----------------------------------------------------------------------------------------- */
/* 6. Formatação de texto (negrito, itálico, código, links)                                   */
/* ----------------------------------------------------------------------------------------- */

const SUB = { 0: "₀", 1: "₁", 2: "₂", 3: "₃", 4: "₄", 5: "₅", 6: "₆", 7: "₇", 8: "₈", 9: "₉", "+": "₊", "-": "₋", "−": "₋", "=": "₌", "(": "₍", ")": "₎",
  a: "ₐ", e: "ₑ", h: "ₕ", i: "ᵢ", j: "ⱼ", k: "ₖ", l: "ₗ", m: "ₘ", n: "ₙ", o: "ₒ", p: "ₚ", r: "ᵣ", s: "ₛ", t: "ₜ", u: "ᵤ", v: "ᵥ", x: "ₓ" };
const SUP = { 0: "⁰", 1: "¹", 2: "²", 3: "³", 4: "⁴", 5: "⁵", 6: "⁶", 7: "⁷", 8: "⁸", 9: "⁹", "+": "⁺", "-": "⁻", "−": "⁻", "=": "⁼", "(": "⁽", ")": "⁾",
  a: "ᵃ", b: "ᵇ", c: "ᶜ", d: "ᵈ", e: "ᵉ", f: "ᶠ", g: "ᵍ", h: "ʰ", i: "ⁱ", j: "ʲ", k: "ᵏ", l: "ˡ", m: "ᵐ", n: "ⁿ", o: "ᵒ", p: "ᵖ", r: "ʳ", s: "ˢ", t: "ᵗ", u: "ᵘ", v: "ᵛ", w: "ʷ", x: "ˣ", y: "ʸ", z: "ᶻ", T: "ᵀ" };

/** Letras de fórmula (𝑓, 𝑥, 𝛿) viram letras comuns no Markdown: dá para ler e pesquisar. */
const plainMath = (text) => text.replace(/[\u{1D400}-\u{1D7FF}]/gu, (c) => c.normalize("NFKC")).normalize("NFC");

/** xᵢ, x²: com os caracteres Unicode quando existem para todas as letras; senão <sub>/<sup>. */
function scriptText(text, kind) {
  const map = kind === "sub" ? SUB : SUP;
  const chars = Array.from(text);
  if (chars.every((c) => map[c])) return chars.map((c) => map[c]).join("");
  return `<${kind}>${text}</${kind}>`;
}

function formatRuns(runs, { plainBold = false, escapeStart = false } = {}) {
  // espaços soltos herdam o estilo do vizinho, para não gerar "**a** **b**"
  const merged = [];
  for (const r of runs) {
    if (!r.text) continue;
    const last = merged[merged.length - 1];
    if (last && (sameStyle(last, r) || (!r.text.trim() && !r.link))) last.text += r.text;
    else merged.push({ ...r });
  }
  let out = "";
  for (const r of merged) {
    const lead = r.text.match(/^\s*/)[0], trail = r.text.match(/\s*$/)[0];
    let core = plainMath(r.text.trim());
    if (!core) { out += r.text; continue; }
    if (r.script) { out += lead + scriptText(core, r.script) + trail; continue; }
    // marcador de lista sozinho ("•") numa fonte de largura fixa não é código
    if (r.mono && !/^[•◦▪▫●○■□►▸‣⁃·\uf0b7\uf0a7\uf076\uf0d8\uf0fc\uf06c\uf0a8]+$/.test(core)) {
      const ticks = core.includes("`") ? "``" : "`";
      core = `${ticks}${core}${ticks}`;
    } else {
      core = core.replace(/([*_`\\])/g, "\\$1");
      // no começo de um parágrafo, "1." ou "-" virariam lista: escapa
      if (escapeStart && !out) core = core.replace(/^([#>+-]|\d+)(\.?)(?=\s)/, (m, a, dot) => (dot ? `${a}\\.` : `\\${a}`));
      const bold = r.bold && !plainBold, italic = r.italic;
      const mark = bold && italic ? "***" : bold ? "**" : italic ? "*" : "";
      core = mark + core + mark;
    }
    if (r.link) core = `[${core}](${r.link.replace(/\)/g, "%29")})`;
    out += lead + core + trail;
  }
  return out.replace(/\s+/g, " ").trim();
}

/** Junta as linhas de um parágrafo, desfazendo a hifenização de fim de linha. */
function joinRuns(lines) {
  const runs = [];
  for (const line of lines) {
    const lineRuns = line.segments.flatMap((s, i) => (i ? [{ ...s.runs[0], text: " " }, ...s.runs] : s.runs)).map((r) => ({ ...r }));
    if (runs.length) {
      const last = runs[runs.length - 1];
      const firstText = lineRuns[0]?.text.trimStart() || "";
      if (/\p{L}-$/u.test(last.text.trimEnd()) && /^\p{Ll}/u.test(firstText)) {
        last.text = last.text.trimEnd().slice(0, -1);
        lineRuns[0].text = firstText;
      } else {
        runs.push({ ...last, text: " ", link: null });
      }
    }
    runs.push(...lineRuns);
  }
  return runs;
}

/* ----------------------------------------------------------------------------------------- */
/* 7. Classificar linhas e montar os blocos                                                    */
/* ----------------------------------------------------------------------------------------- */

function documentStats(pages) {
  const all = pages.flatMap((p) => p.lines);
  const bySize = new Map();
  for (const l of all) {
    const k = Math.round(l.size * 2) / 2;
    bySize.set(k, (bySize.get(k) || 0) + l.text.length);
  }
  const body = [...bySize.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || 10;

  // espaço normal entre linhas do texto (mediana)
  const gaps = [];
  for (const p of pages) for (let i = 1; i < p.lines.length; i++) {
    const a = p.lines[i - 1], b = p.lines[i];
    const d = b.baseline - a.baseline;
    if (Math.abs(a.size - body) < 1 && Math.abs(b.size - body) < 1 && d > 0 && d < body * 3) gaps.push(d);
  }
  gaps.sort((a, b) => a - b);
  const leading = gaps.length ? gaps[Math.floor(gaps.length / 2)] : body * 1.2;

  const isBig = (l) => l.text.length <= 150 && l.size / body >= 1.15;
  const sizes = [...new Set(all.filter(isBig).map((l) => Math.round(l.size)))].sort((a, b) => b - a);
  const levels = new Map(sizes.map((s, i) => [s, Math.min(i + 1, MAX_HEADING)]));
  const boldLevel = Math.min(sizes.length + 1, MAX_HEADING);
  return { body, leading, isBig, levels, boldLevel };
}

function classify(line, prev, stats, margin) {
  const text = line.text;
  const runs = line.segments.flatMap((s) => s.runs).filter((r) => r.text.trim());
  const allBold = runs.length > 0 && runs.every((r) => r.bold);
  const allMono = runs.length > 0 && runs.every((r) => r.mono);
  const allItalic = runs.length > 0 && runs.every((r) => r.italic);

  if (allMono && !stats.isBig(line)) return { type: "code" };
  // "• texto" em letra grande (comum em slides) é item de lista, não título
  if (/^[•◦▪●■►▸\uf0b7\uf0a7\uf076\uf0d8\uf0fc\uf06c\uf0a8]\s/.test(text)) return { type: "list", ordered: false };
  if (stats.isBig(line)) return { type: "heading", level: stats.levels.get(Math.round(line.size)) };
  if (BULLET_RE.test(text)) return { type: "list", ordered: false };
  if (NUMBER_RE.test(text)) {
    // "1. Introdução" em negrito e curto é título numerado, não item de lista
    if (allBold && text.length < 90 && !SENTENCE_END_RE.test(text)) return { type: "heading", level: stats.boldLevel };
    return { type: "list", ordered: true };
  }
  const gapBefore = prev ? line.top - prev.bottom : Infinity;
  if (allBold && text.length < 90 && !/[.,;:]$/.test(text) && (gapBefore > stats.leading * 0.35 || !prev)) {
    return { type: "heading", level: stats.boldLevel };
  }
  if (allItalic && line.x0 > margin + stats.body * 1.8 && text.length > 20) return { type: "quote" };
  return { type: "text" };
}

function flowToBlocks(lines, stats, pageRight) {
  const blocks = [];
  // margem esquerda do texto normal (posição mais comum de início de linha)
  const starts = new Map();
  for (const l of lines) starts.set(Math.round(l.x0 / 2) * 2, (starts.get(Math.round(l.x0 / 2) * 2) || 0) + 1);
  const margin = [...starts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? 0;
  const right = Math.max(...lines.map((l) => l.x1), 0) || pageRight;

  let prev = null, prevKind = null;
  for (let i = 0; i < lines.length; i++) {
    const table = detectTable(lines, i);
    if (table) {
      blocks.push({ type: "table", rows: table.rows, top: lines[i].top, x0: Math.min(...lines.slice(i, table.end).map((l) => l.x0)), x1: Math.max(...lines.slice(i, table.end).map((l) => l.x1)) });
      i = table.end - 1; prev = lines[i]; prevKind = { type: "table" };
      continue;
    }
    const line = lines[i];
    const kind = classify(line, prev, stats, margin);
    const last = blocks[blocks.length - 1];
    const baselineGap = prev ? line.baseline - prev.baseline : Infinity;
    const closeToPrev = prev && baselineGap > 0 && baselineGap <= stats.leading * 1.35 * (line.size / stats.body);

    if (kind.type === "heading") {
      // título que quebrou em duas linhas
      if (last?.type === "heading" && last.level === kind.level && prevKind?.type === "heading" && closeToPrev) last.lines.push(line);
      else blocks.push({ type: "heading", level: kind.level, lines: [line] });
    } else if (kind.type === "code") {
      if (last?.type === "code" && prevKind?.type === "code" && baselineGap < stats.leading * 2.5) last.lines.push(line);
      else blocks.push({ type: "code", lines: [line] });
    } else if (kind.type === "list") {
      const level = Math.max(0, Math.min(4, Math.round((line.x0 - margin) / (stats.body * 1.6))));
      blocks.push({ type: "list", ordered: kind.ordered, level, lines: [line], x0: line.x0 });
    } else {
      const isCont = (type) => last?.type === type && closeToPrev;
      if (last?.type === "list" && closeToPrev && line.x0 > last.x0 + stats.body * 0.4) {
        last.lines.push(line); // continuação do item de lista (alinhada ao texto do item)
      } else if (kind.type === "quote" && isCont("quote")) {
        last.lines.push(line);
      } else if (kind.type === "text" && isCont("paragraph") && !startsNewParagraph(line, prev, margin, right, stats)) {
        last.lines.push(line);
      } else {
        blocks.push({ type: kind.type === "quote" ? "quote" : "paragraph", lines: [line] });
      }
    }
    prev = line; prevKind = kind;
  }
  for (const b of blocks) b.top ??= b.lines[0].top;
  return blocks;
}

function startsNewParagraph(line, prev, margin, right, stats) {
  if (Math.abs(line.size - prev.size) > stats.body * 0.15) return true;
  const indent = line.x0 - margin, prevIndent = prev.x0 - margin;
  if (indent > stats.body * 0.8 && prevIndent < stats.body * 0.4) return true; // recuo de primeira linha
  // linha anterior terminou bem antes da margem direita e com fim de frase
  if (prev.x1 < right - stats.body * 5 && SENTENCE_END_RE.test(prev.text)) return true;
  return false;
}

/* ----------------------------------------------------------------------------------------- */
/* 8. Blocos -> Markdown                                                                       */
/* ----------------------------------------------------------------------------------------- */

function codeText(lines, body) {
  const minX = Math.min(...lines.map((l) => l.x0));
  const charW = body * 0.6;
  return lines.map((l) => " ".repeat(Math.max(0, Math.round((l.x0 - minX) / charW))) + l.text).join("\n");
}

function blockToMarkdown(block, stats) {
  switch (block.type) {
    case "image": return `![](${block.path})`;
    case "heading": {
      const runs = joinRuns(block.lines);
      return "#".repeat(block.level) + " " + formatRuns(runs, { plainBold: true });
    }
    case "code":
      return codeBlock(codeText(block.lines, stats.body));
    case "table":
      return markdownTable(block.rows.map((row, i) => row.map((cell) => formatRuns(cell, { plainBold: i === 0 }))));
    case "list": {
      const text = formatRuns(joinRuns(block.lines));
      const indent = "  ".repeat(block.level);
      if (block.ordered) {
        const m = text.match(/^\\?\(?([\w]{1,4})[.)]\s*/);
        const label = m && /^\d+$/.test(m[1]) ? `${m[1]}.` : m ? `${m[1]})` : "1.";
        return `${indent}${/^\d/.test(label) ? label : "-"} ${/^\d/.test(label) ? text.slice(m?.[0].length || 0) : text}`;
      }
      return `${indent}- ${text.replace(/^\\?[•◦▪▫●○■□►▸‣⁃–—·*\-\uf0b7\uf0a7\uf076\uf0d8\uf0fc\uf06c\uf0a8]\s*/, "")}`;
    }
    case "quote":
      return "> " + formatRuns(joinRuns(block.lines));
    default: {
      const runs = joinRuns(block.lines);
      // parágrafo inteiro em negrito não precisa de ** em tudo... mas mantém a ênfase
      return formatRuns(runs, { escapeStart: true });
    }
  }
}

function blocksToMarkdown(blocks, stats) {
  const out = [];
  let prevType = null;
  for (const block of blocks) {
    const md = blockToMarkdown(block, stats);
    if (!md.trim()) continue;
    const tight = block.type === "list" && prevType === "list";
    if (out.length) out.push(tight ? "\n" : "\n\n");
    out.push(md);
    prevType = block.type;
  }
  return out.join("");
}

/* ----------------------------------------------------------------------------------------- */
/* 8b. Imagens do PDF (quando o .md vai num .zip com a pasta "imagens")                        */
/* ----------------------------------------------------------------------------------------- */

function multiply(m, n) {
  return [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
}

/** Onde cada imagem é desenhada na página (em pt, origem em cima à esquerda). */
export function imageBoxes(ops, OPS, viewport) {
  const paint = new Set([OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageXObjectRepeat,
    OPS.paintInlineImageXObjectGroup].filter((v) => v != null));
  const stack = [];
  let ctm = [1, 0, 0, 1, 0, 0];
  const boxes = [];
  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i], args = ops.argsArray[i];
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore) ctm = stack.pop() || ctm;
    else if (fn === OPS.transform) ctm = multiply(ctm, args);
    else if (fn === OPS.paintFormXObjectBegin) { stack.push(ctm); if (args?.[0]) ctm = multiply(ctm, args[0]); }
    else if (fn === OPS.paintFormXObjectEnd) ctm = stack.pop() || ctm;
    else if (paint.has(fn)) {
      const m = multiply(viewport.transform, ctm);
      const pts = [[0, 0], [1, 0], [0, 1], [1, 1]].map(([u, v]) => [m[0] * u + m[2] * v + m[4], m[1] * u + m[3] * v + m[5]]);
      const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
      boxes.push({ x0: Math.min(...xs), x1: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) });
    }
  }
  return boxes;
}

/** Caixas das figuras de uma página: sem ícones minúsculos nem fundo de página inteira, e juntando pedaços. */
function figureBoxes(page, OPS) {
  const W = page.width, H = page.height;
  let boxes = imageBoxes(page.ops, OPS, page.viewport)
    .map((b) => ({ x0: Math.max(0, b.x0), x1: Math.min(W, b.x1), top: Math.max(0, b.top), bottom: Math.min(H, b.bottom) }))
    .filter((b) => b.x1 - b.x0 >= 36 && b.bottom - b.top >= 24 && (b.x1 - b.x0) * (b.bottom - b.top) < W * H * 0.9);
  // imagem cortada em faixas (comum em PDFs gerados por scanner/navegador): vira uma só
  for (let merged = true; merged;) {
    merged = false;
    outer: for (let i = 0; i < boxes.length; i++) {
      for (let j = i + 1; j < boxes.length; j++) {
        const a = boxes[i], b = boxes[j];
        if (a.x0 - 4 <= b.x1 && b.x0 - 4 <= a.x1 && a.top - 4 <= b.bottom && b.top - 4 <= a.bottom) {
          boxes[i] = { x0: Math.min(a.x0, b.x0), x1: Math.max(a.x1, b.x1), top: Math.min(a.top, b.top), bottom: Math.max(a.bottom, b.bottom) };
          boxes.splice(j, 1); merged = true; break outer;
        }
      }
    }
  }
  return boxes.sort((a, b) => a.top - b.top || a.x0 - b.x0);
}

/** Recorta as figuras da página desenhada e guarda na pasta de imagens. */
async function cropFigures(page, boxes, media) {
  const scale = 2;
  const viewport = page.page.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.page.render({ canvasContext: ctx, viewport }).promise;
  const out = [];
  for (const b of boxes) {
    const w = Math.max(1, Math.round((b.x1 - b.x0) * scale)), h = Math.max(1, Math.round((b.bottom - b.top) * scale));
    const crop = document.createElement("canvas");
    crop.width = w; crop.height = h;
    crop.getContext("2d").drawImage(canvas, Math.round(b.x0 * scale), Math.round(b.top * scale), w, h, 0, 0, w, h);
    // fotos grandes em JPG (arquivo menor); ícones, gráficos e pequenas em PNG (sem borrão)
    const jpg = (b.x1 - b.x0) * (b.bottom - b.top) > 150 * 150;
    const blob = await new Promise((r) => crop.toBlob(r, jpg ? "image/jpeg" : "image/png", 0.88));
    out.push({ ...b, path: media.add(new Uint8Array(await blob.arrayBuffer()), jpg ? "jpg" : "png") });
  }
  canvas.width = canvas.height = 0;
  return out;
}

/** Põe cada figura antes do primeiro bloco que vem abaixo dela (e na mesma coluna). */
function placeFigures(blocks, figures) {
  const xr = (b) => b.lines?.length ? [Math.min(...b.lines.map((l) => l.x0)), Math.max(...b.lines.map((l) => l.x1))] : [b.x0 ?? 0, b.x1 ?? Infinity];
  const out = [...blocks];
  for (const f of figures) {
    const at = out.findIndex((b) => {
      if (b.type === "image" || b.top == null || b.top < f.top - 2) return false;
      const [x0, x1] = xr(b);
      return x0 < f.x1 && f.x0 < x1;
    });
    const block = { type: "image", path: f.path, top: f.top, x0: f.x0, x1: f.x1 };
    if (at < 0) out.push(block); else out.splice(at, 0, block);
  }
  return out;
}

/* ----------------------------------------------------------------------------------------- */
/* 9. OCR para páginas escaneadas                                                              */
/* ----------------------------------------------------------------------------------------- */

async function ocrPage(page, onProgress) {
  const viewport = page.getViewport({ scale: 2.5 });
  const canvas = document.createElement("canvas");
  canvas.width = viewport.width; canvas.height = viewport.height;
  await page.render({ canvasContext: canvas.getContext("2d"), viewport }).promise;
  const { text } = await ocrCanvas(canvas, onProgress);
  return ocrTextToMarkdown(text);
}

export function ocrTextToMarkdown(text) {
  // Linhas longas seguidas formam um parágrafo; linhas curtas (formulários, listas, endereços)
  // ficam separadas, como no original.
  const blocks = text.split(/\n\s*\n/).map((p) => p.split("\n").map((l) => l.trim()).filter(Boolean)).filter((p) => p.length);
  const out = [];
  for (const lines of blocks) {
    const max = Math.max(...lines.map((l) => l.length));
    let current = "";
    lines.forEach((line, i) => {
      const prev = lines[i - 1];
      const joinable = prev && prev.length >= max * 0.7 && max > 40 && !/[.!?:]$/.test(prev);
      if (joinable) current = /\p{L}-$/u.test(current) && /^\p{Ll}/u.test(line) ? current.slice(0, -1) + line : `${current} ${line}`;
      else { if (current) out.push(current); current = line; }
    });
    if (current) out.push(current);
  }
  return out.map((p) => p.replace(/^[•◦▪●■]\s*/, "- ")).join("\n\n");
}

/* ----------------------------------------------------------------------------------------- */

export async function pdfToMarkdown(arrayBuffer, { onProgress = () => {}, ocr = true, media = null } = {}) {
  const pdfjs = await getPdfjs();
  const pdf = await pdfjs.getDocument({ data: arrayBuffer, isEvalSupported: false }).promise;
  const notes = [];
  try {
    const pages = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      onProgress(`lendo página ${n} de ${pdf.numPages}`);
      const page = await pdf.getPage(n);
      const data = await readPage(page, pdfjs.OPS);
      data.number = n;
      data.lines = buildLines(data);
      data.page = page;
      pages.push(data);
    }

    const removed = removeHeadersFooters(pages);
    if (removed) notes.push(`${removed} linha(s) de cabeçalho, rodapé ou número de página removida(s)`);
    const stats = documentStats(pages);

    // figuras (só quando as imagens vão junto com o .md). A mesma imagem no mesmo lugar em
    // várias páginas é logotipo de cabeçalho/rodapé: fica de fora, como o texto repetido.
    const figBoxes = new Map();
    if (media) {
      const key = (b) => [b.x0, b.top, b.x1 - b.x0, b.bottom - b.top].map((v) => Math.round(v / 6)).join(",");
      const seen = new Map();
      for (const page of pages) {
        if (!page.hasImages) continue;
        const boxes = figureBoxes(page, pdfjs.OPS);
        figBoxes.set(page, boxes);
        for (const k of new Set(boxes.map(key))) seen.set(k, (seen.get(k) || 0) + 1);
      }
      const minRepeat = Math.max(3, Math.ceil(pages.length * 0.5));
      for (const [page, boxes] of figBoxes) figBoxes.set(page, pages.length >= 3 ? boxes.filter((b) => seen.get(key(b)) < minRepeat) : boxes);
    }

    const scanned = [];
    const pieces = [];
    for (const page of pages) {
      const chars = page.lines.reduce((s, l) => s + l.text.length, 0);
      if (chars < 15 && page.hasImages) {
        if (!ocr) continue;
        scanned.push(page.number);
        onProgress(`lendo texto da imagem da página ${page.number} (OCR)…`);
        const text = await ocrPage(page.page, (msg) => onProgress(`página ${page.number}: ${msg}`));
        if (text.trim()) pieces.push({ md: text, blocks: null });
        continue;
      }
      const flows = orderByColumns(page.lines);
      let blocks = flows.flatMap((flow) => flowToBlocks(flow, stats, page.width));
      if (figBoxes.get(page)?.length) {
        onProgress(`guardando as imagens da página ${page.number}`);
        blocks = placeFigures(blocks, await cropFigures(page, figBoxes.get(page), media));
      }
      pieces.push({ blocks });
    }
    if (scanned.length) notes.push(`texto lido por OCR (imagem) na(s) página(s) ${scanned.join(", ")}: confira o resultado`);

    // parágrafo que continua na página seguinte: junta os dois
    const allBlocks = [];
    const mdParts = [];
    for (const piece of pieces) {
      if (!piece.blocks) {
        if (allBlocks.length) mdParts.push(blocksToMarkdown(allBlocks.splice(0), stats));
        mdParts.push(piece.md);
        continue;
      }
      const [first, ...rest] = piece.blocks;
      const last = allBlocks[allBlocks.length - 1];
      if (first && last?.type === "paragraph" && first.type === "paragraph" &&
          !SENTENCE_END_RE.test(last.lines[last.lines.length - 1].text) && /^\p{Ll}/u.test(first.lines[0].text)) {
        last.lines.push(...first.lines);
        allBlocks.push(...rest);
      } else {
        allBlocks.push(...piece.blocks);
      }
    }
    if (allBlocks.length) mdParts.push(blocksToMarkdown(allBlocks, stats));
    const markdown = mdParts.join("\n\n");
    if (!markdown.trim()) notes.push("nenhum texto encontrado no PDF");
    return { markdown, notes };
  } finally {
    await pdf.destroy();
  }
}

/** Renderiza as páginas do PDF como imagens (para converter PDF -> PNG/JPG). */
export async function pdfToImages(arrayBuffer, { scale = 2, type = "image/png", quality = 0.92, onProgress = () => {} } = {}) {
  const pdfjs = await getPdfjs();
  const pdf = await pdfjs.getDocument({ data: arrayBuffer, isEvalSupported: false }).promise;
  try {
    const images = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      onProgress(`gerando imagem da página ${n} de ${pdf.numPages}`);
      const page = await pdf.getPage(n);
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement("canvas");
      canvas.width = viewport.width; canvas.height = viewport.height;
      const ctx = canvas.getContext("2d");
      ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport }).promise;
      images.push(await new Promise((res) => canvas.toBlob(res, type, quality)));
    }
    return images;
  } finally {
    await pdf.destroy();
  }
}
