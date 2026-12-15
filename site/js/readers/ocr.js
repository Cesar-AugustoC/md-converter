// OCR (leitura de texto em imagens), com a imagem preparada antes, como um scanner faria:
//  1. tira sombra, papel amarelado e fundo escuro em volta da folha (fica preto no branco);
//  2. mede a inclinação das linhas de texto e endireita a página (foto torta ou deitada);
//  3. se o resultado vier ruim, tenta de cabeça para baixo e fica com a leitura melhor.

import { getOcrWorker } from "../loader.js";

const MAX_SIDE = 3200; // o leitor não ganha nada com imagens maiores, só fica lento

function makeCanvas(w, h) {
  const c = document.createElement("canvas");
  c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h));
  return c;
}

/** Tons de cinza com a iluminação corrigida: cada pixel dividido pelo "papel" em volta dele. */
function flatten(src) {
  const scale = Math.min(1, MAX_SIDE / Math.max(src.width, src.height));
  const W = Math.round(src.width * scale), H = Math.round(src.height * scale);
  const canvas = makeCanvas(W, H);
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, W, H); // imagens com transparência
  ctx.drawImage(src, 0, 0, W, H);
  const img = ctx.getImageData(0, 0, W, H), d = img.data;
  const gray = new Float32Array(W * H);
  for (let i = 0, p = 0; p < gray.length; i += 4, p++) gray[p] = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];

  // "papel": o tom mais claro de cada quadradinho (as letras são finas, o papel aparece em volta),
  // suavizado entre os quadradinhos vizinhos
  const cell = Math.max(16, Math.round(Math.max(W, H) / 40));
  const gw = Math.ceil(W / cell), gh = Math.ceil(H / cell);
  const paper = new Float32Array(gw * gh);
  for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) {
    const vals = [];
    for (let y = gy * cell; y < Math.min(H, (gy + 1) * cell); y += 2) for (let x = gx * cell; x < Math.min(W, (gx + 1) * cell); x += 2) vals.push(gray[y * W + x]);
    vals.sort((a, b) => a - b);
    paper[gy * gw + gx] = vals[Math.floor(vals.length * 0.9)] || 255; // percentil 90: ignora ruído claro
  }
  // o papel nunca é mais escuro que o dos vizinhos (uma letra grossa ou foto dentro do quadradinho
  // pareceria "papel escuro"): pega o maior entre os vizinhos e suaviza
  const smooth = new Float32Array(gw * gh);
  for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) {
    let max = 0, sum = 0, n = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const x = gx + dx, y = gy + dy;
      if (x < 0 || y < 0 || x >= gw || y >= gh) continue;
      const v = paper[y * gw + x]; if (v > max) max = v; sum += v; n++;
    }
    smooth[gy * gw + gx] = 0.5 * max + 0.5 * (sum / n);
  }
  const at = (x, y) => { // interpolação bilinear entre os centros dos quadradinhos
    const fx = Math.min(gw - 1, Math.max(0, x / cell - 0.5)), fy = Math.min(gh - 1, Math.max(0, y / cell - 0.5));
    const x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(gw - 1, x0 + 1), y1 = Math.min(gh - 1, y0 + 1), tx = fx - x0, ty = fy - y0;
    const a = smooth[y0 * gw + x0] * (1 - tx) + smooth[y0 * gw + x1] * tx, b = smooth[y1 * gw + x0] * (1 - tx) + smooth[y1 * gw + x1] * tx;
    return a * (1 - ty) + b * ty;
  };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const p = y * W + x, bg = Math.max(40, at(x, y));
    const v = Math.min(255, (gray[p] / bg) * 255);
    const i = p * 4; d[i] = d[i + 1] = d[i + 2] = v; d[i + 3] = 255;
    gray[p] = v;
  }
  ctx.putImageData(img, 0, 0);
  return { canvas, gray, W, H };
}

/**
 * Pontos de texto: os pixels escuros, tirando as áreas escuras grossas (borda da folha, faixa de
 * sombra, foto, caixa preta), porque o traço de uma letra é fino.
 */
function textPoints({ gray, W, H }) {
  const step = Math.max(1, Math.round(Math.max(W, H) / 900));
  // grade de pontos escuros
  const gw = Math.ceil(W / step), gh = Math.ceil(H / step);
  const dark = new Uint8Array(gw * gh);
  for (let gy = 0; gy < gh; gy++) for (let gx = 0; gx < gw; gx++) dark[gy * gw + gx] = gray[gy * step * W + gx * step] < 150 ? 1 : 0;
  // acha os pontos cercados de escuro por todos os lados e ignora tudo perto deles (a borda de uma
  // sombra é esfumada, por isso a folga é o dobro)
  const k = Math.max(2, Math.round(Math.max(W, H) / 150 / step));
  const integral = (m) => {
    const I = new Uint32Array((gw + 1) * (gh + 1));
    for (let y = 0; y < gh; y++) { let row = 0; for (let x = 0; x < gw; x++) { row += m[y * gw + x]; I[(y + 1) * (gw + 1) + x + 1] = I[y * (gw + 1) + x + 1] + row; } }
    return (x0, y0, x1, y1) => { // soma no retângulo [x0, x1) x [y0, y1), já recortado
      x0 = Math.max(0, x0); y0 = Math.max(0, y0); x1 = Math.min(gw, x1); y1 = Math.min(gh, y1);
      return I[y1 * (gw + 1) + x1] - I[y0 * (gw + 1) + x1] - I[y1 * (gw + 1) + x0] + I[y0 * (gw + 1) + x0];
    };
  };
  const sumDark = integral(dark);
  const thick = new Uint8Array(gw * gh);
  const full = (2 * k + 1) ** 2;
  for (let y = k; y < gh - k; y++) for (let x = k; x < gw - k; x++) if (dark[y * gw + x] && sumDark(x - k, y - k, x + k + 1, y + k + 1) >= full * 0.9) thick[y * gw + x] = 1;
  const sumThick = integral(thick);
  const pts = [];
  for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
    if (dark[y * gw + x] && !sumThick(x - 2 * k, y - 2 * k, x + 2 * k + 1, y + 2 * k + 1)) pts.push(x * step, y * step);
  }
  return { pts, step };
}

/**
 * Inclinação do texto: gira os pontos escuros e procura o ângulo em que eles formam as linhas mais
 * "nítidas" (perfil horizontal com picos e vales bem marcados). Testa também 90°, para foto deitada.
 * Devolve os ângulos em graus (sentido horário) para endireitar: o mais provável e a alternativa
 * (deitada ou não).
 */
function skewAngle({ pts, step }, W, H) {
  if (pts.length < 200 || pts.length / 2 > (W / step) * (H / step) * 0.5) return [0, 90]; // vazio ou quase tudo escuro (foto)
  const cx = W / 2, cy = H / 2, R = Math.hypot(W, H) / 2;
  const bin = Math.max(2, Math.max(W, H) / 250); // ~1/3 da altura de uma linha de texto comum
  const nb = Math.ceil((2 * R) / bin) + 2;
  const hist = new Float32Array(nb);
  const score = (deg) => {
    const t = (deg * Math.PI) / 180, s = Math.sin(t), c = Math.cos(t);
    hist.fill(0);
    for (let i = 0; i < pts.length; i += 2) {
      const yy = -(pts[i] - cx) * s + (pts[i + 1] - cy) * c + R;
      hist[Math.floor(yy / bin)]++;
    }
    // uma faixa muito cheia é uma borda reta (da folha, de uma sombra, de uma tabela), não uma
    // linha de texto: limita o peso de cada faixa para que dezenas de linhas de texto ganhem
    const sorted = Array.from(hist).filter((v) => v > 0).sort((a, b) => a - b);
    const cap = (sorted[Math.floor(sorted.length * 0.9)] || 1) * 1.5;
    let sum = 0, prev = 0;
    for (let i = 0; i < nb; i++) { const v = Math.min(hist[i], cap), dlt = v - prev; sum += dlt * dlt; prev = v; }
    return sum;
  };
  const search = (from, to, by, center = 0) => {
    let best = center, bestScore = -1;
    for (let a = from; a <= to + 1e-9; a += by) { const v = score(a); if (v > bestScore) { bestScore = v; best = a; } }
    return { angle: best, score: bestScore };
  };
  const refine = (coarse) => { const a = search(coarse.angle - 1, coarse.angle + 1, 0.1); return { angle: Math.abs(a.angle) < 0.3 ? 0 : a.angle, score: a.score }; };
  const flat = refine(search(-20, 20, 1)), side = refine(search(70, 110, 1));
  // deitada só com folga: letras altas e estreitas também formam "colunas" bem marcadas
  return side.score > flat.score * 1.5 ? [side.angle, flat.angle] : [flat.angle, side.angle];
}

/** Gira a imagem (graus, sentido horário), com fundo branco. */
function rotate(src, deg) {
  if (!deg) return src;
  const t = (deg * Math.PI) / 180, s = Math.abs(Math.sin(t)), c = Math.abs(Math.cos(t));
  const W = src.width * c + src.height * s, H = src.width * s + src.height * c;
  const out = makeCanvas(W, H), ctx = out.getContext("2d");
  ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, out.width, out.height);
  ctx.translate(out.width / 2, out.height / 2);
  ctx.rotate(-t);
  ctx.drawImage(src, -src.width / 2, -src.height / 2);
  return out;
}

/**
 * Imagem pronta para o OCR: iluminação corrigida, página endireitada e recortada no texto.
 * `make(i)` prepara a i-ésima orientação provável (0: a melhor; 1: a alternativa; 2 e 3: as mesmas
 * de cabeça para baixo).
 */
export function prepareForOcr(canvas) {
  const flat = flatten(canvas);
  const points = textPoints(flat);
  const angles = skewAngle(points, flat.W, flat.H);
  const all = [angles[0], angles[1], angles[0] + 180, angles[1] + 180];
  const make = (i) => cropToText(rotate(flat.canvas, all[i]), points.pts, flat.W, flat.H, all[i]);
  return { canvas: make(0), angle: all[0], make };
}

/**
 * Recorta a página endireitada na área do texto (com uma margem): a borda da folha e o fundo em
 * volta dela, numa foto, viram "letras" soltas no fim das linhas se ficarem na imagem.
 */
function cropToText(canvas, pts, W, H, deg) {
  if (pts.length < 200) return canvas;
  const t = (deg * Math.PI) / 180, s = Math.sin(t), c = Math.cos(t);
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (let i = 0; i < pts.length; i += 2) { // mesmo giro do rotate(): ponto da imagem -> página endireitada
    const dx = pts[i] - W / 2, dy = pts[i + 1] - H / 2;
    const x = dx * c + dy * s + canvas.width / 2, y = -dx * s + dy * c + canvas.height / 2;
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
  }
  const m = Math.max(canvas.width, canvas.height) * 0.025;
  x0 = Math.max(0, Math.floor(x0 - m)); y0 = Math.max(0, Math.floor(y0 - m));
  x1 = Math.min(canvas.width, Math.ceil(x1 + m)); y1 = Math.min(canvas.height, Math.ceil(y1 + m));
  if ((x1 - x0) * (y1 - y0) > canvas.width * canvas.height * 0.95) return canvas;
  const out = makeCanvas(x1 - x0, y1 - y0);
  out.getContext("2d").drawImage(canvas, x0, y0, x1 - x0, y1 - y0, 0, 0, x1 - x0, y1 - y0);
  return clearEdges(out);
}

/** Pinta de branco o escuro que encosta na borda da imagem (o que sobrou da borda da folha). */
function clearEdges(canvas) {
  const W = canvas.width, H = canvas.height, ctx = canvas.getContext("2d", { willReadFrequently: true });
  const img = ctx.getImageData(0, 0, W, H), d = img.data;
  const seen = new Uint8Array(W * H), stack = [];
  const push = (x, y) => { const p = y * W + x; if (!seen[p] && d[p * 4] < 170) { seen[p] = 1; stack.push(p); } };
  for (let x = 0; x < W; x++) { push(x, 0); push(x, H - 1); }
  for (let y = 0; y < H; y++) { push(0, y); push(W - 1, y); }
  let n = 0;
  while (stack.length) {
    const p = stack.pop(), x = p % W, y = (p - x) / W;
    d[p * 4] = d[p * 4 + 1] = d[p * 4 + 2] = 255; n++;
    if (x > 0) push(x - 1, y); if (x < W - 1) push(x + 1, y); if (y > 0) push(x, y - 1); if (y < H - 1) push(x, y + 1);
  }
  if (n) ctx.putImageData(img, 0, 0);
  return canvas;
}

/**
 * Lê o texto de uma imagem (canvas). Devolve o texto e a confiança média do leitor (0-100).
 */
export async function ocrCanvas(canvas, onProgress = () => {}) {
  const worker = await getOcrWorker((m) => {
    if (m.status === "recognizing text") onProgress(`lendo o texto: ${Math.round(m.progress * 100)}%`);
    else if (m.status) onProgress("preparando o leitor de texto (só na primeira vez)…");
  });
  onProgress("preparando a imagem (sombra e inclinação)…");
  const ready = prepareForOcr(canvas);
  let best = null, angle = ready.angle;
  const attempt = async (image, a) => {
    const { data } = await worker.recognize(image);
    if (!best || data.confidence > best.confidence) { best = data; angle = a; }
  };
  await attempt(ready.canvas, ready.angle);
  // leitura ruim: a preparação pode ter atrapalhado (texto claro em caixa escura, desenho colorido),
  // ou a página está deitada ou de cabeça para baixo. Tenta as outras e fica com a mais confiável.
  const others = [() => [canvas, 0], () => [ready.make(2), null], () => [ready.make(1), null], () => [ready.make(3), null]];
  for (const next of others) {
    if (best.confidence >= 70) break;
    onProgress("a leitura ficou fraca: tentando de outro jeito…");
    const [image, a] = next();
    await attempt(image, a);
  }
  return { text: best.text, confidence: best.confidence, angle };
}
