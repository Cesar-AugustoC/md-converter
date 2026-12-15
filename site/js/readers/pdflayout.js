// PDF -> layout: entende cada página como blocos posicionados (parágrafos, títulos, células de
// tabela, imagens), com fonte, tamanho, negrito, cor do texto e cor de fundo.
//
// É a base das conversões "fiéis" (PDF -> Excel, e depois PDF -> Word): em vez de achatar tudo
// em Markdown, guarda onde cada coisa está para remontar a página numa grade de células.

import { getPdfjs } from "../loader.js";
import { buildLines, readPage } from "./pdf.js";

const BULLET_RE = /^[•◦▪▫●○■□►▸‣⁃–—·*\-]\s/;
const NUMERIC_RE = /^[-+(]?(R\$|US\$|\$|€)?\s?\d[\d.,\s]*%?\)?$/;

/* Cores (amostradas da própria página renderizada) ---------------------------------------------- */

const hex = ([r, g, b]) => [r, g, b].map((v) => Math.round(v).toString(16).padStart(2, "0")).join("").toUpperCase();
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
const lum = ([r, g, b]) => (0.299 * r + 0.587 * g + 0.114 * b) / 255;
const neutral = (c) => Math.max(...c) - Math.min(...c) < 30;

/** Cor mais comum (fundo) e cor de "tinta" (a mais comum entre as bem diferentes do fundo) numa área. */
function sampleColors(ctx, scale, box) {
  const x = Math.max(0, Math.floor(box.x0 * scale)), y = Math.max(0, Math.floor(box.top * scale));
  const w = Math.max(1, Math.min(ctx.canvas.width - x, Math.ceil((box.x1 - box.x0) * scale)));
  const h = Math.max(1, Math.min(ctx.canvas.height - y, Math.ceil((box.bottom - box.top) * scale)));
  if (w <= 0 || h <= 0) return { bg: [255, 255, 255], ink: [0, 0, 0] };
  const { data } = ctx.getImageData(x, y, w, h);
  const step = Math.max(1, Math.floor((w * h) / 6000)) * 4;
  const buckets = new Map();
  for (let i = 0; i < data.length; i += step) {
    const key = ((data[i] >> 3) << 10) | ((data[i + 1] >> 3) << 5) | (data[i + 2] >> 3);
    const b = buckets.get(key) || { n: 0, c: [data[i], data[i + 1], data[i + 2]] };
    b.n++; buckets.set(key, b);
  }
  const sorted = [...buckets.values()].sort((a, b) => b.n - a.n);
  const bg = sorted[0]?.c || [255, 255, 255];
  const ink = sorted.find((b) => dist(b.c, bg) > 90)?.c || (lum(bg) > 0.5 ? [0, 0, 0] : [255, 255, 255]);
  return { bg, ink };
}

/* Imagens: posição de cada imagem desenhada (segue as transformações da página) ----------------- */

function multiply(m, n) {
  return [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3],
    m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
}

function imageBoxes(ops, OPS, viewport) {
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

/* Blocos de texto -------------------------------------------------------------------------------- */

function segmentBox(seg, line) {
  return { x0: seg.x0, x1: seg.x1, top: line.top + seg.size * 0.1, bottom: line.bottom, size: seg.size, baseline: line.baseline };
}

/** Uma linha de texto em "runs" com fonte, tamanho, negrito e itálico. */
function lineRuns(seg) {
  // cada trecho guarda também onde fica cada letra (xs[i] = [início, fim]), para achar depois a
  // cor de cada palavra: num código colorido, a linha toda tem a mesma fonte, mas cores diferentes
  const raw = [];
  let end = null;
  for (const it of seg.items) {
    if (!it.str) continue;
    const gap = end === null ? 0 : it.x - end;
    const prev = raw[raw.length - 1];
    if (prev && gap > it.size * 0.18 && !/\s$/.test(prev.text) && !/^\s/.test(it.str)) { prev.text += " "; prev.xs.push([end, it.x]); }
    // letras matemáticas (𝑓, 𝑥, 𝛿) não existem na maioria das fontes: viram letras comuns em itálico
    // (as letras de fórmula do LaTeX, fonte CMMI, também são itálicas)
    const math = MATH_LETTER.test(it.str);
    const chars = Array.from(it.str, (c) => (math && MATH_LETTER.test(c) ? c.normalize("NFKC") : c)), w = it.width / chars.length, xs = [];
    const str = chars.join("");
    const style = { family: it.family || "", size: Math.round(it.size * 2) / 2, bold: it.bold, italic: it.italic || math || /^cmmi\d/i.test(it.family || ""), script: it.script || null };
    chars.forEach((ch, k) => { for (let u = 0; u < ch.length; u++) xs.push([it.x + w * k, it.x + w * (k + 1)]); });
    if (prev && prev.family === style.family && prev.size === style.size && prev.bold === style.bold && prev.italic === style.italic && prev.script === style.script) { prev.text += str; prev.xs.push(...xs); prev.x1 = it.x + it.width; }
    else raw.push({ text: str, xs, ...style, x0: it.x, x1: it.x + it.width });
    end = it.x + it.width;
  }
  // espaços repetidos viram um só; marcadores de lista em fontes de símbolos (Symbol/Wingdings) usam
  // letras "privadas": troca por •
  const runs = raw.map((r) => {
    let text = "", xs = [];
    for (let i = 0; i < r.text.length; i++) {
      const sp = /\s/.test(r.text[i]);
      if (sp && /\s$/.test(text)) continue;
      text += sp ? " " : r.text[i]; xs.push(r.xs[i]);
    }
    return { ...r, text: text.replace(/[\uf0b7\uf06c\uf0a7\uf0d8\uf0fc\uf076\uf06e\uf0a8]/g, "•"), xs };
  });
  if (runs.length) {
    const a = runs[0], z = runs[runs.length - 1];
    while (a.text.startsWith(" ")) { a.text = a.text.slice(1); a.xs.shift(); }
    while (z.text.endsWith(" ")) { z.text = z.text.slice(0, -1); z.xs.pop(); }
  }
  return runs.filter((r) => r.text);
}

const MATH_LETTER = /[\u{1D400}-\u{1D7FF}]/u;
const MONO_RE = /mono|courier|consol|menlo|inconsolata|code/i;

/**
 * Divide um trecho onde a cor do texto muda (realce de sintaxe em código, uma palavra destacada no
 * meio da frase). A cor de cada letra é medida na página renderizada: os pixels mais "fortes" de
 * cada letra (o miolo, sem a borda suavizada). Em letra monoespaçada a posição de cada letra é
 * exata; nas outras é estimada, então a cor é decidida por palavra inteira.
 */
function splitByColor(ctx, scale, run, lb, bg, fallback) {
  const xs = run.xs;
  if (!xs || xs.length !== run.text.length || run.text.length < 2) return null;
  const X0 = Math.max(0, Math.floor(run.x0 * scale)), Y0 = Math.max(0, Math.floor(lb.top * scale));
  const W = Math.min(ctx.canvas.width - X0, Math.ceil((run.x1 - run.x0) * scale) + 1);
  const H = Math.min(ctx.canvas.height - Y0, Math.ceil((lb.baseline + lb.size * 0.2 - lb.top) * scale));
  if (W < 2 || H < 2) return null;
  const { data } = ctx.getImageData(X0, Y0, W, H);
  const inkOf = (a, b) => {
    const w = b - a, from = Math.max(0, Math.floor((a + w * 0.12) * scale) - X0), to = Math.min(W, Math.ceil((b - w * 0.12) * scale) - X0);
    const px = [];
    let max = 0;
    for (let y = 0; y < H; y++) for (let x = from; x < to; x++) {
      const i = (y * W + x) * 4, c = [data[i], data[i + 1], data[i + 2]], d = dist(c, bg);
      if (d > 60) { px.push([c, d]); if (d > max) max = d; }
    }
    if (max < 90) return null;
    const core = px.filter((p) => p[1] >= max * 0.85);
    return [0, 1, 2].map((k) => core.reduce((s, p) => s + p[0][k], 0) / core.length);
  };
  const mono = MONO_RE.test(run.family);
  // um cinza mais claro que a cor do trecho pode ser só a borda suavizada de um traço fino (um
  // hífen) ou uma posição estimada que caiu no vão entre letras: só vale em letras de código
  const faint = (c, text) => neutral(c) && neutral(fallback.rgb) && lum(c) > lum(fallback.rgb) && (!mono || !/[\p{L}\p{N}]/u.test(text));
  // unidades: letras (monoespaçada) ou palavras (as outras)
  const units = [];
  if (mono) for (let i = 0; i < run.text.length; i++) units.push([i, i + 1]);
  else run.text.replace(/\S+|\s+/g, (m, i) => { units.push([i, i + m.length]); return m; });
  const colors = units.map(([i, j]) => {
    if (!run.text.slice(i, j).trim()) return null;
    if (mono) { const c = inkOf(xs[i][0], xs[i][1]); return c && faint(c, run.text[i]) ? fallback.rgb : c; }
    // palavra: a cor que mais aparece entre as letras
    const seen = [];
    for (let k = i; k < j; k++) {
      const c = inkOf(xs[k][0], xs[k][1]);
      if (!c) continue;
      const g = seen.find((s) => dist(s.c, c) < 45);
      if (g) g.n++; else seen.push({ c, n: 1 });
    }
    const top = seen.sort((a, b) => b.n - a.n)[0]?.c || null;
    return top && faint(top, "") ? fallback.rgb : top;
  });
  // espaços e sinais sem tinta ficam com a cor do vizinho
  const groups = [];
  units.forEach(([i, j], k) => {
    const c = colors[k], g = groups[groups.length - 1];
    if (!g) { groups.push({ i, j, c }); return; }
    if (!c || (g.c && dist(c, g.c) < 45)) { g.j = j; return; }
    if (!g.c) { g.c = c; g.j = j; return; }
    groups.push({ i, j, c });
  });
  if (groups.length < 2) return null;
  return groups.map((g) => {
    const near = g.c && dist(g.c, fallback.rgb) < 60;
    return { ...run, text: run.text.slice(g.i, g.j), x0: xs[g.i][0], x1: xs[g.j - 1][1], color: !g.c || near ? fallback.hex : hex(g.c) };
  });
}

/** Linhas da tabela têm um traço ou mudança de fundo entre elas? (tabela "desenhada") */
function ruledBetween(ctx, scale, a, b, x0, x1) {
  const y0 = Math.floor(a.bottom * scale), y1 = Math.ceil(b.top * scale);
  if (y1 <= y0) return false;
  const w = Math.max(1, Math.ceil((x1 - x0) * scale));
  const { data } = ctx.getImageData(Math.max(0, Math.floor(x0 * scale)), y0, w, y1 - y0);
  const bgA = sampleColors(ctx, scale, { x0, x1, top: a.top, bottom: a.bottom }).bg;
  for (let r = 0; r < y1 - y0; r++) {
    let diff = 0;
    for (let c = 0; c < w; c += 2) {
      const i = (r * w + c) * 4;
      if (dist([data[i], data[i + 1], data[i + 2]], bgA) > 40) diff++;
    }
    if (diff > (w / 2) * 0.8) return true;
  }
  return false;
}

/**
 * Regiões de tabela: sequências de linhas com 2+ colunas alinhadas.
 * Só viram tabela "de verdade" (uma célula por linha) se tiverem números ou traços entre as linhas;
 * senão são caixas de texto lado a lado, e cada coluna vira um parágrafo.
 */
function tableRegions(lines, ctx, scale) {
  const regions = [];
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].segments.length < 2) continue;
    let j = i + 1;
    while (j < lines.length && lines[j].segments.length >= 2 && lines[j].top - lines[j - 1].bottom < lines[j].size * 2) j++;
    if (j - i >= 2) {
      const rows = lines.slice(i, j);
      const cells = rows.flatMap((l) => l.segments);
      const numeric = cells.filter((s) => NUMERIC_RE.test(s.text.trim())).length / cells.length;
      const x0 = Math.min(...rows.map((l) => l.x0)), x1 = Math.max(...rows.map((l) => l.x1));
      let ruled = 0;
      for (let k = 1; k < rows.length; k++) if (ruledBetween(ctx, scale, rows[k - 1], rows[k], x0, x1)) ruled++;
      const real = numeric >= 0.25 || ruled >= (rows.length - 1) * 0.5;
      regions.push({ from: i, to: j, real, ruled: ruled >= (rows.length - 1) * 0.5, id: regions.length + 1 });
    }
    i = j - 1;
  }
  return regions;
}

function buildBlocks(lines, ctx, scale) {
  const regions = tableRegions(lines, ctx, scale);
  const inTable = new Map();
  for (const r of regions) if (r.real) for (let k = r.from; k < r.to; k++) inTable.set(k, r);

  const blocks = [];
  const open = []; // blocos que ainda podem receber a próxima linha
  // largura das colunas de cada tabela: cada célula vai até o começo da coluna seguinte
  const tableRight = new Map();
  for (const r of regions) if (r.real) {
    const right = Math.max(...lines.slice(r.from, r.to).map((l) => l.x1));
    for (let k = r.from; k < r.to; k++) tableRight.set(k, right);
  }

  lines.forEach((line, li) => {
    const table = inTable.get(li);
    line.segments.forEach((seg, si) => {
      const box = segmentBox(seg, line);
      if (table) box.x1 = si + 1 < line.segments.length ? Math.max(box.x1, line.segments[si + 1].x0 - 4) : Math.max(box.x1, tableRight.get(li));
      const runs = lineRuns(seg);
      if (!runs.length) return;
      let target = null;
      if (!table) {
        target = open.find((b) => !b.table &&
          box.top - b.bottom < Math.max(b.lastSize, box.size) * 0.9 && box.top - b.bottom > -box.size * 0.6 &&
          box.x0 < b.x1 + 2 && box.x1 > b.x0 - 2 &&
          Math.abs(box.x0 - b.lastX0) < Math.max(40, box.size * 3) &&
          Math.max(box.size, b.lastSize) / Math.min(box.size, b.lastSize) < 1.25 &&
          b.lastLine !== li);
      }
      if (target) {
        target.lines.push(runs);
        Object.assign(target, { x0: Math.min(target.x0, box.x0), x1: Math.max(target.x1, box.x1), bottom: box.bottom, lastSize: box.size, lastX0: box.x0, lastLine: li });
        target.lineBoxes.push(box);
      } else {
        const b = { ...box, lines: [runs], lineBoxes: [box], lastSize: box.size, lastX0: box.x0, lastLine: li, table: !!table, tableId: table?.id || 0, ruled: !!table?.ruled };
        blocks.push(b); open.push(b);
      }
    });
    // blocos muito acima não recebem mais linhas
    for (let k = open.length - 1; k >= 0; k--) if (line.top - open[k].bottom > line.size * 3) open.splice(k, 1);
  });

  for (const b of blocks) {
    // alinhamento: linhas centradas entre si = centro
    if (b.lineBoxes.length > 1) {
      const centers = b.lineBoxes.map((l) => (l.x0 + l.x1) / 2), lefts = b.lineBoxes.map((l) => l.x0), rights = b.lineBoxes.map((l) => l.x1);
      const spread = (a) => Math.max(...a) - Math.min(...a);
      b.align = spread(lefts) < 3 ? "left" : spread(centers) < 4 ? "center" : spread(rights) < 3 ? "right" : "left";
    } else b.align = "left";
    const colors = sampleColors(ctx, scale, b);
    b.color = hex(colors.ink);
    b.fill = lum(colors.bg) > 0.94 ? null : hex(colors.bg);
    // cor de cada trecho (uma palavra em vermelho no meio do parágrafo, por exemplo)
    b.lines = b.lines.map((runs, k) => {
      const lb = b.lineBoxes[k];
      const out = [];
      for (const r of runs) {
        const c = runs.length === 1 && b.lines.length === 1 ? colors
          : sampleColors(ctx, scale, { x0: r.x0, x1: Math.max(r.x0 + 1, r.x1), top: lb.top, bottom: lb.baseline + lb.size * (r.script === "sub" ? 0.35 : 0.05) });
        // trecho curto (uma letra de fórmula, um índice, um parêntese): poucos pixels, e a borda
        // suavizada parece um cinza claro; cinza mais claro que o bloco fica com a cor do bloco
        const short = (r.text.match(/[\p{L}\p{N}]/gu) || []).length <= 3 && !MONO_RE.test(r.family);
        if (short && neutral(c.ink) && neutral(colors.ink) && lum(c.ink) > lum(colors.ink)) c.ink = colors.ink;
        const plain = dist(c.bg, colors.bg) < 60;
        r.color = plain ? hex(c.ink) : b.color;
        const parts = plain ? splitByColor(ctx, scale, r, lb, c.bg, { rgb: c.ink, hex: r.color }) : null;
        out.push(...(parts || [r]));
      }
      for (const r of out) delete r.xs;
      return out;
    });
    // tons quase iguais (a mesma cor medida em letras diferentes) viram a mesma cor
    const palette = [];
    for (const r of b.lines.flat()) {
      if (!r.color) continue;
      const rgb = [0, 2, 4].map((i) => parseInt(r.color.slice(i, i + 2), 16));
      const same = palette.find((p) => dist(p.rgb, rgb) < 24);
      if (same) r.color = same.hex; else palette.push({ rgb, hex: r.color });
    }
    b.text = b.lines.map((l) => l.map((r) => r.text).join("")).join("\n");
  }
  return blocks;
}

/* Página inteira --------------------------------------------------------------------------------- */

const overlap = (a, b) => Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
const area = (a) => (a.x1 - a.x0) * (a.bottom - a.top);

async function renderCanvas(page, scale, { withText = true } = {}) {
  const viewport = page.getViewport({ scale });
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (!withText) { ctx.fillText = () => {}; ctx.strokeText = () => {}; } // só os desenhos e imagens
  await page.render({ canvasContext: ctx, viewport }).promise;
  return { canvas, ctx };
}

/**
 * Figuras: regiões desenhadas (imagens, formas, gráficos, diagramas) encontradas na página
 * renderizada sem o texto. Cada região vira uma imagem, a menos que seja o fundo de um texto
 * (caixa colorida atrás de um título, por exemplo): aí ela vira a cor de fundo da célula.
 */
function findFigures(ctx, scale, width, height, blocks) {
  const CELL = 3; // pt
  const gw = Math.ceil(width / CELL), gh = Math.ceil(height / CELL);
  const { data } = ctx.getImageData(0, 0, ctx.canvas.width, ctx.canvas.height);
  const W = ctx.canvas.width;
  const px = (x, y) => { const i = (y * W + x) * 4; return [data[i], data[i + 1], data[i + 2]]; };
  // cor do fundo da página: a mais comum numa amostra
  const counts = new Map();
  for (let i = 0; i < data.length; i += 4 * 97) { const k = `${data[i] >> 4},${data[i + 1] >> 4},${data[i + 2] >> 4}`; counts.set(k, (counts.get(k) || 0) + 1); }
  const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0][0];
  const bg = top.split(",").map((v) => +v * 16 + 8);
  const ink = new Uint8Array(gw * gh);
  const step = Math.max(1, Math.round(CELL * scale / 3));
  for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) {
    const x0 = Math.floor(gx * CELL * scale), y0 = Math.floor(gy * CELL * scale);
    let hit = false;
    for (let y = y0; y < Math.min(ctx.canvas.height, y0 + CELL * scale) && !hit; y += step)
      for (let x = x0; x < Math.min(W, x0 + CELL * scale) && !hit; x += step) if (dist(px(x, y), bg) > 30) hit = true;
    ink[gy * gw + gx] = hit ? 1 : 0;
  }
  // regiões ligadas (com uma folga de 1 célula, para juntar partes próximas de um mesmo desenho)
  const seen = new Uint8Array(gw * gh);
  const regions = [];
  for (let i = 0; i < ink.length; i++) {
    if (!ink[i] || seen[i]) continue;
    const queue = [i]; seen[i] = 1;
    let x0 = gw, x1 = 0, y0 = gh, y1 = 0, n = 0;
    while (queue.length) {
      const k = queue.pop(); n++;
      const x = k % gw, y = (k - x) / gw;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
        const nx = x + dx, ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= gw || ny >= gh) continue;
        const nk = ny * gw + nx;
        if (ink[nk] && !seen[nk]) { seen[nk] = 1; queue.push(nk); }
      }
    }
    regions.push({ x0: x0 * CELL, x1: Math.min(width, (x1 + 1) * CELL), top: y0 * CELL, bottom: Math.min(height, (y1 + 1) * CELL), n });
  }

  const pageArea = width * height;
  const figures = [];
  for (const r of regions) {
    const w = r.x1 - r.x0, h = r.bottom - r.top;
    if (w < 12 || h < 12) continue;                     // traços e pontinhos
    if (w * h > pageArea * 0.55) continue;              // fundo da página
    if (w > width * 0.9 && h < 14) continue;            // linhas e faixas decorativas de lado a lado
    const inside = blocks.filter((b) => overlap(b, r) > area(b) * 0.3);
    if (!inside.length) { figures.push({ ...r, absorbs: [] }); continue; }
    const textArea = inside.reduce((s, b) => s + area(b), 0);
    const contained = inside.every((b) => overlap(b, r) > area(b) * 0.8);
    // gráfico/diagrama com rótulos: pouco texto numa área grande -> vira imagem com os rótulos
    if (contained && textArea / (w * h) < 0.18 && w > 80 && h > 60) figures.push({ ...r, absorbs: inside });
  }
  return figures;
}

/**
 * Camada de fundo (para o Word): a página desenhada sem o texto e sem as figuras que viram imagens
 * próprias, nem as tabelas (que viram tabelas de verdade). Só existe se sobrar algo além do branco:
 * cor de fundo, faixas, caixas atrás de títulos, linhas.
 */
async function backgroundLayer(page, width, height, figures, tables, marks = [], scale = 2) {
  const { canvas, ctx } = await renderCanvas(page, scale, { withText: false });
  const page0 = sampleColors(ctx, scale, { x0: 0, x1: width, top: 0, bottom: height }).bg;
  // parênteses e colchetes de fórmula desenhados como forma (viraram texto): some do fundo, com a
  // cor que está em volta deles
  for (const m of marks) {
    const around = sampleColors(ctx, scale, { x0: m.x0 - 3, x1: m.x1 + 3, top: m.top - 2, bottom: m.bottom + 2 }).bg;
    ctx.fillStyle = `rgb(${around.join(",")})`;
    ctx.fillRect(m.x0 * scale - 2, m.top * scale - 2, (m.x1 - m.x0) * scale + 4, (m.bottom - m.top) * scale + 4);
  }
  ctx.fillStyle = `rgb(${page0.join(",")})`;
  for (const r of [...figures, ...tables]) ctx.fillRect(r.x0 * scale - 1, r.top * scale - 1, (r.x1 - r.x0) * scale + 2, (r.bottom - r.top) * scale + 2);
  const { data } = ctx.getImageData(0, 0, canvas.width, canvas.height);
  let ink = 0, n = 0;
  for (let i = 0; i < data.length; i += 4 * 7) { n++; if (dist([data[i], data[i + 1], data[i + 2]], page0) > 40) ink++; }
  const white = lum(page0) > 0.96;
  let blob = null;
  if (!white || ink / n > 0.0005) {
    blob = await new Promise((res) => canvas.toBlob(res, "image/png"));
    if (blob.size > 350_000) blob = await new Promise((res) => canvas.toBlob(res, "image/jpeg", 0.85));
  }
  canvas.width = canvas.height = 0;
  return { color: hex(page0), blob };
}

async function analyzePage(page, OPS, { imageScale = 2, background = false } = {}) {
  const data = await readPage(page, OPS);
  const lines = buildLines(data);
  const { canvas, ctx } = await renderCanvas(page, imageScale);
  let blocks = buildBlocks(lines, ctx, imageScale);

  const shapes = await renderCanvas(page, 1, { withText: false });
  // parênteses e colchetes de fórmula desenhados (viraram texto) não são figuras
  const marks = (data.marks || []).map((m) => ({ x0: m.x0 - 3, x1: m.x1 + 3, top: m.top - 3, bottom: m.bottom + 3 }));
  const figures = findFigures(shapes.ctx, 1, data.width, data.height, blocks)
    .filter((f) => f.absorbs.length || marks.reduce((s, m) => s + overlap(f, m), 0) < area(f) * 0.5);
  shapes.canvas.width = shapes.canvas.height = 0;
  const absorbed = new Set(figures.flatMap((f) => f.absorbs));
  blocks = blocks.filter((b) => !absorbed.has(b));

  const images = [];
  for (const f of figures) {
    const im = { x0: f.x0, x1: f.x1, top: f.top, bottom: f.bottom };
    const c = document.createElement("canvas");
    c.width = Math.round((im.x1 - im.x0) * imageScale); c.height = Math.round((im.bottom - im.top) * imageScale);
    c.getContext("2d").drawImage(canvas, im.x0 * imageScale, im.top * imageScale, c.width, c.height, 0, 0, c.width, c.height);
    im.blob = await new Promise((res) => c.toBlob(res, "image/png"));
    if (im.blob.size > 400_000) im.blob = await new Promise((res) => c.toBlob(res, "image/jpeg", 0.85));
    images.push(im);
  }
  canvas.width = canvas.height = 0;
  const result = { width: data.width, height: data.height, blocks, images, figuresWithText: figures.filter((f) => f.absorbs.length).length };
  if (background) {
    const tables = new Map();
    for (const b of blocks) if (b.tableId) {
      const t = tables.get(b.tableId) || { x0: b.x0, x1: b.x1, top: b.top, bottom: b.bottom };
      tables.set(b.tableId, { x0: Math.min(t.x0, b.x0), x1: Math.max(t.x1, b.x1), top: Math.min(t.top, b.top), bottom: Math.max(t.bottom, b.bottom) });
    }
    const pad = (t) => ({ x0: t.x0 - 4, x1: t.x1 + 4, top: t.top - 4, bottom: t.bottom + 4 });
    // no Word as tabelas viram tabelas de verdade (sai do fundo); nos slides o texto das células fica
    // em caixas soltas, então as linhas e cores da tabela continuam no fundo
    const blank = background === "slides" ? [] : [...tables.values()].map(pad);
    result.background = await backgroundLayer(page, data.width, data.height, figures, blank, data.marks);
  }
  return result;
}

/** Analisa todas as páginas. Devolve [{ width, height, blocks, images }]. */
export async function pdfToLayout(arrayBuffer, { onProgress = () => {}, background = false } = {}) {
  const pdfjs = await getPdfjs();
  const pdf = await pdfjs.getDocument({ data: new Uint8Array(arrayBuffer.slice(0)), isEvalSupported: false }).promise;
  try {
    const pages = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      onProgress(`analisando a página ${n} de ${pdf.numPages}…`);
      const page = await pdf.getPage(n);
      pages.push(await analyzePage(page, pdfjs.OPS, { background }));
      page.cleanup();
    }
    return pages;
  } finally {
    await pdf.destroy();
  }
}

export const isNumericText = (t) => NUMERIC_RE.test(t.trim()) && /\d/.test(t);
export { BULLET_RE };

/* Parágrafos ------------------------------------------------------------------------------------- */

/** Fonte "principal" do bloco: a dos caracteres em maioria. */
export function mainFont(block) {
  const count = new Map();
  for (const line of block.lines) for (const r of line) {
    const key = JSON.stringify([r.family, r.size, r.bold, r.italic]);
    count.set(key, (count.get(key) || 0) + r.text.length);
  }
  const [family, size, bold, italic] = JSON.parse([...count.entries()].sort((a, b) => b[1] - a[1])[0][0]);
  return { family, size, bold, italic, color: block.color };
}

export const LIST_START = /^([•◦▪▫●○■□►▸‣⁃–—·*\-]|\(?\d{1,3}[.)]|\(?[a-z][.)])\s/;

/**
 * Junta as linhas de um bloco em parágrafos (o programa de destino quebra de novo na largura dele).
 * Começa parágrafo novo em itens de lista e depois de linhas curtas (quebra intencional).
 * Devolve [{ runs, from, to }], com os índices das linhas originais de cada parágrafo.
 */
export function flowParagraphs(block) {
  const copy = (line) => line.map((r) => ({ ...r }));
  // código (letra monoespaçada) mantém as quebras de linha originais
  const mono = block.lines.flat().some((r) => MONO_RE.test(r.family));
  if (block.table || mono || block.lines.length < 2) return block.lines.map((l, i) => ({ runs: copy(l), from: i, to: i }));
  const width = (i) => block.lineBoxes[i].x1 - block.lineBoxes[i].x0;
  const full = Math.max(...block.lineBoxes.map((b) => b.x1 - b.x0));
  const out = [{ runs: copy(block.lines[0]), from: 0, to: 0 }];
  for (let i = 1; i < block.lines.length; i++) {
    const line = block.lines[i];
    const first = line.map((r) => r.text).join("");
    const prevShort = width(i - 1) < full * 0.7;
    if (LIST_START.test(first) || prevShort) { out.push({ runs: copy(line), from: i, to: i }); continue; }
    const cur = out[out.length - 1];
    const last = cur.runs[cur.runs.length - 1];
    if (/[A-Za-zÀ-ÿ]-$/.test(last.text) && /^\p{Ll}/u.test(first)) last.text = last.text.slice(0, -1); // hifenização
    else last.text += " ";
    cur.runs.push(...copy(line));
    cur.to = i;
  }
  return out;
}

export const flowLines = (block) => flowParagraphs(block).map((p) => p.runs);
