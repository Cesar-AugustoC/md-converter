// Comprimir PDF sem transformar as páginas em imagem: o texto, as fontes e os desenhos ficam como
// estão (selecionáveis e nítidos); só as imagens de dentro do PDF são reduzidas e recomprimidas.
//
// É o que fazem o Ghostscript (-dPDFSETTINGS=/ebook) e os sites de PDF:
//   1. descobre o tamanho em que cada imagem aparece na página (lendo os comandos de desenho) e
//      reduz a resolução até o necessário para o nível escolhido (220, 150 ou 96 DPI);
//   2. recomprime fotos em JPEG; imagens "de tela" (poucas cores: prints, gráficos, logos) ficam
//      sem perda, para não borrar letras;
//   3. JPEGs que já estão leves não são recomprimidos (a qualidade é estimada pelas tabelas de
//      quantização, com o mesmo método do ImageMagick: coders/jpeg.c, JPEGSetImageQuality);
//   4. tira duplicatas (a mesma imagem ou fonte copiada várias vezes, comum em PDFs juntados),
//      objetos que nada usa, miniaturas de página e dados privados de programas (PieceInfo).

import { getPdfLib } from "./loader.js";
import { openPdfLib } from "./pdftools.js";

export const COMPRESS_LEVELS = {
  // graphicJpeg: um print/gráfico só vira JPEG se ficar menor que essa fração da versão sem perda
  // (acontece com degradês e superfícies 3D; em letras e linhas finas o JPEG quase não ganha)
  baixa: { dpi: 220, quality: 0.85, graphicJpeg: 0.2 },
  recomendada: { dpi: 150, quality: 0.72, graphicJpeg: 0.35 },
  extrema: { dpi: 96, quality: 0.55, graphicJpeg: 0.6 },
};

/* Qualidade de um JPEG (porte do ImageMagick, licença ImageMagick/Apache-2.0) ---------------------- */

// posição "natural" (linha a linha) de cada valor da tabela, que no arquivo vem em zigue-zague
const ZIGZAG = [0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21,
  28, 35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63];
const HASH2 = [1020, 1015, 932, 848, 780, 735, 702, 679, 660, 645, 632, 623, 613, 607, 600, 594, 589, 585, 581, 571, 555, 542, 529,
  514, 494, 474, 457, 439, 424, 410, 397, 386, 373, 364, 351, 341, 334, 324, 317, 309, 299, 294, 287, 279, 274, 267, 262, 257, 251,
  247, 243, 237, 232, 227, 222, 217, 213, 207, 202, 198, 192, 188, 183, 177, 173, 168, 163, 157, 153, 148, 143, 139, 132, 128, 125,
  119, 115, 108, 104, 99, 94, 90, 84, 79, 74, 70, 64, 59, 55, 49, 45, 40, 34, 30, 25, 20, 15, 11, 6, 4, 0];
const SUMS2 = [32640, 32635, 32266, 31495, 30665, 29804, 29146, 28599, 28104, 27670, 27225, 26725, 26210, 25716, 25240, 24789,
  24373, 23946, 23572, 22846, 21801, 20842, 19949, 19121, 18386, 17651, 16998, 16349, 15800, 15247, 14783, 14321, 13859, 13535,
  13081, 12702, 12423, 12056, 11779, 11513, 11135, 10955, 10676, 10392, 10208, 9928, 9747, 9564, 9369, 9193, 9017, 8822, 8639,
  8458, 8270, 8084, 7896, 7710, 7527, 7347, 7156, 6977, 6788, 6607, 6422, 6236, 6054, 5867, 5684, 5495, 5305, 5128, 4945, 4751,
  4638, 4442, 4248, 4065, 3888, 3698, 3509, 3326, 3139, 2957, 2775, 2586, 2405, 2216, 2037, 1846, 1666, 1483, 1297, 1109, 927,
  735, 554, 375, 201, 128, 0];
const HASH1 = [510, 505, 422, 380, 355, 338, 326, 318, 311, 305, 300, 297, 293, 291, 288, 286, 284, 283, 281, 280, 279, 278, 277,
  273, 262, 251, 243, 233, 225, 218, 211, 205, 198, 193, 186, 181, 177, 172, 168, 164, 158, 156, 152, 148, 145, 142, 139, 136,
  133, 131, 129, 126, 123, 120, 118, 115, 113, 110, 107, 105, 102, 100, 97, 94, 92, 89, 87, 83, 81, 79, 76, 74, 70, 68, 66, 63,
  61, 57, 55, 52, 50, 48, 44, 42, 39, 37, 34, 31, 29, 26, 24, 21, 18, 16, 13, 11, 8, 6, 3, 2, 0];
const SUMS1 = [16320, 16315, 15946, 15277, 14655, 14073, 13623, 13230, 12859, 12560, 12240, 11861, 11456, 11081, 10714, 10360,
  10027, 9679, 9368, 9056, 8680, 8331, 7995, 7668, 7376, 7084, 6823, 6562, 6345, 6125, 5939, 5756, 5571, 5421, 5240, 5086, 4976,
  4829, 4719, 4616, 4463, 4393, 4280, 4166, 4092, 3980, 3909, 3835, 3755, 3688, 3621, 3541, 3467, 3396, 3323, 3247, 3170, 3096,
  3021, 2952, 2874, 2804, 2727, 2657, 2583, 2509, 2437, 2362, 2290, 2211, 2136, 2068, 1996, 1915, 1858, 1773, 1692, 1620, 1552,
  1477, 1398, 1326, 1251, 1179, 1109, 1031, 961, 884, 814, 736, 667, 592, 518, 441, 369, 292, 221, 151, 86, 64, 0];

/** Lê o cabeçalho de um JPEG: componentes de cor e qualidade estimada (1-100, ou null). */
export function jpegInfo(b) {
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  const tables = [];
  let components = 0, i = 2;
  while (i + 4 <= b.length) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1];
    if (marker === 0xff) { i++; continue; }
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { i += 2; continue; }
    const len = (b[i + 2] << 8) | b[i + 3];
    if (marker === 0xdb) {
      let p = i + 4;
      while (p < i + 2 + len) {
        const precision = b[p] >> 4, id = b[p] & 15;
        p++;
        const table = new Array(64);
        for (let k = 0; k < 64; k++) {
          table[ZIGZAG[k]] = precision ? (b[p] << 8) | b[p + 1] : b[p];
          p += precision ? 2 : 1;
        }
        tables[id] = table;
      }
    } else if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      components = b[i + 9];
    } else if (marker === 0xda) break;
    i += 2 + len;
  }
  let quality = null;
  if (tables[0]) {
    const sum = tables.reduce((s, t) => s + (t ? t.reduce((a, v) => a + v, 0) : 0), 0);
    const two = !!tables[1];
    const q = tables[0][2] + tables[0][53] + (two ? tables[1][0] + tables[1][63] : 0);
    const [hash, sums] = two ? [HASH2, SUMS2] : [HASH1, SUMS1];
    for (let k = 0; k < 100; k++) {
      if (q < hash[k] && sum < sums[k]) continue;
      if ((q <= hash[k] && sum <= sums[k]) || k >= 50) quality = k + 1;
      break;
    }
  }
  return { components, quality };
}

/* Em que tamanho cada imagem aparece? (lendo os comandos de desenho das páginas) ----------------- */

const WS = new Set([0, 9, 10, 12, 13, 32]);
const DELIM = new Set([40, 41, 60, 62, 91, 93, 123, 125, 47, 37]);

/** Lê os comandos de um "content stream": chama onOp(operador, operandos) para cada um. */
function readOps(b, onOp) {
  const stack = [];
  let i = 0;
  const n = b.length;
  while (i < n) {
    const c = b[i];
    if (WS.has(c)) { i++; continue; }
    if (c === 37) { while (i < n && b[i] !== 10 && b[i] !== 13) i++; continue; } // % comentário
    if (c === 47) { // /Nome
      let j = i + 1;
      while (j < n && !WS.has(b[j]) && !DELIM.has(b[j])) j++;
      stack.push({ name: String.fromCharCode(...b.subarray(i + 1, j)) });
      i = j; continue;
    }
    if (c === 40) { // (texto)
      let depth = 1; i++;
      while (i < n && depth) { if (b[i] === 92) i += 2; else { if (b[i] === 40) depth++; else if (b[i] === 41) depth--; i++; } }
      stack.push(null); continue;
    }
    if (c === 60) { // <hex> ou <<
      if (b[i + 1] === 60) { i += 2; stack.push(null); continue; }
      while (i < n && b[i] !== 62) i++;
      i++; stack.push(null); continue;
    }
    if (c === 62) { i += b[i + 1] === 62 ? 2 : 1; continue; }
    if (c === 91 || c === 93 || c === 123 || c === 125) { i++; continue; }
    let j = i;
    while (j < n && !WS.has(b[j]) && !DELIM.has(b[j])) j++;
    if (j === i) { i++; continue; }
    const tok = String.fromCharCode(...b.subarray(i, j));
    i = j;
    if (/^[+-]?(\d+\.?\d*|\.\d+)$/.test(tok)) { stack.push(+tok); continue; }
    if (tok === "BI") { // imagem embutida: pula os dados binários até "EI"
      while (i < n - 1 && !(b[i] === 73 && b[i + 1] === 68 && WS.has(b[i - 1]) && WS.has(b[i + 2]))) i++;
      i += 3;
      while (i < n - 1 && !(WS.has(b[i - 1]) && b[i] === 69 && b[i + 1] === 73 && (i + 2 >= n || WS.has(b[i + 2])))) i++;
      i += 2; stack.length = 0; continue;
    }
    if (tok === "true" || tok === "false" || tok === "null") { stack.push(null); continue; }
    onOp(tok, stack);
    stack.length = 0;
  }
}

const mul = (m, k) => [m[0] * k[0] + m[2] * k[1], m[1] * k[0] + m[3] * k[1], m[0] * k[2] + m[2] * k[3],
  m[1] * k[2] + m[3] * k[3], m[0] * k[4] + m[2] * k[5] + m[4], m[1] * k[4] + m[3] * k[5] + m[5]];

/**
 * Para cada imagem (pela referência), o maior tamanho em que ela é desenhada, em pontos.
 * Segue os "formulários" (desenhos reutilizáveis) e as transformações (escala, rotação).
 */
function drawnSizes(doc, L) {
  const { PDFName, PDFDict, PDFArray, PDFRef, PDFRawStream, decodePDFRawStream } = L;
  const ctx = doc.context;
  const sizes = new Map(); // "obj gen" -> { w, h }
  const look = (o) => (o instanceof PDFRef ? ctx.lookup(o) : o);
  const bytesOf = (stream) => {
    if (stream instanceof PDFRawStream) return decodePDFRawStream(stream).decode();
    return stream.getContents ? stream.getContents() : new Uint8Array();
  };
  const walk = (bytes, resources, ctm0, depth, seen) => {
    const xobjects = look(resources?.get?.(PDFName.of("XObject")));
    let ctm = ctm0;
    const saved = [];
    readOps(bytes, (op, args) => {
      if (op === "q") saved.push(ctm);
      else if (op === "Q") ctm = saved.pop() || ctm0;
      else if (op === "cm" && args.length >= 6) ctm = mul(ctm, args.slice(-6));
      else if (op === "Do" && args.length && args[args.length - 1]?.name && xobjects instanceof PDFDict) {
        const ref = xobjects.get(PDFName.of(args[args.length - 1].name));
        const obj = look(ref);
        if (!obj?.dict) return;
        const type = obj.dict.get(PDFName.of("Subtype"));
        if (type === PDFName.of("Image") && ref instanceof PDFRef) {
          const w = Math.hypot(ctm[0], ctm[1]), h = Math.hypot(ctm[2], ctm[3]);
          const key = ref.toString();
          const cur = sizes.get(key) || { w: 0, h: 0 };
          sizes.set(key, { w: Math.max(cur.w, w), h: Math.max(cur.h, h) });
        } else if (type === PDFName.of("Form") && depth < 12 && !(ref instanceof PDFRef && seen.has(ref.toString()))) {
          const matrix = look(obj.dict.get(PDFName.of("Matrix")));
          const m = matrix instanceof PDFArray && matrix.size() === 6 ? matrix.asArray().map((v) => look(v).asNumber()) : [1, 0, 0, 1, 0, 0];
          const res = look(obj.dict.get(PDFName.of("Resources"))) || resources;
          try { walk(bytesOf(obj), res, mul(ctm, m), depth + 1, new Set([...seen, String(ref)])); } catch { /* forma ilegível */ }
        }
      }
    });
  };
  for (const page of doc.getPages()) {
    const node = page.node;
    const contents = look(node.get(PDFName.of("Contents")));
    const streams = contents instanceof PDFArray ? contents.asArray().map(look) : [contents];
    const parts = [];
    for (const s of streams) if (s?.dict) { try { parts.push(bytesOf(s)); } catch { /* conteúdo ilegível */ } }
    const all = new Uint8Array(parts.reduce((t, p) => t + p.length + 1, 0));
    let off = 0;
    for (const p of parts) { all.set(p, off); off += p.length; all[off++] = 10; }
    const resources = look(node.Resources ? node.Resources() : node.get(PDFName.of("Resources")));
    try { walk(all, resources, [1, 0, 0, 1, 0, 0], 0, new Set()); } catch { /* página ilegível: as imagens dela usam o limite pelo tamanho da página */ }
  }
  return sizes;
}

/* Pixels de uma imagem do PDF -------------------------------------------------------------------- */

/** Desfaz os "preditores PNG" que alguns PDFs aplicam antes de compactar (Predictor 10-15). */
function unpredict(data, columns, colors) {
  const row = columns * colors;
  const rows = Math.floor(data.length / (row + 1));
  const out = new Uint8Array(rows * row);
  for (let r = 0; r < rows; r++) {
    const type = data[r * (row + 1)];
    const src = r * (row + 1) + 1, dst = r * row;
    for (let x = 0; x < row; x++) {
      const raw = data[src + x];
      const left = x >= colors ? out[dst + x - colors] : 0;
      const up = r ? out[dst - row + x] : 0;
      const ul = r && x >= colors ? out[dst - row + x - colors] : 0;
      let v;
      if (type === 1) v = raw + left;
      else if (type === 2) v = raw + up;
      else if (type === 3) v = raw + ((left + up) >> 1);
      else if (type === 4) {
        const p = left + up - ul, pa = Math.abs(p - left), pb = Math.abs(p - up), pc = Math.abs(p - ul);
        v = raw + (pa <= pb && pa <= pc ? left : pb <= pc ? up : ul);
      } else v = raw;
      out[dst + x] = v & 255;
    }
  }
  return out;
}

function canvasOf(w, h) {
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  return c;
}

/** Reduz em etapas de metade (fica bem mais nítido que reduzir de uma vez). */
function downscale(source, w, h) {
  let cur = source, cw = source.width, ch = source.height;
  while (cw / 2 >= w && ch / 2 >= h) {
    const next = canvasOf(Math.round(cw / 2), Math.round(ch / 2));
    const x = next.getContext("2d");
    x.imageSmoothingQuality = "high";
    x.drawImage(cur, 0, 0, next.width, next.height);
    if (cur !== source) cur.width = cur.height = 0;
    cur = next; cw = next.width; ch = next.height;
  }
  const out = canvasOf(w, h);
  const x = out.getContext("2d");
  x.imageSmoothingQuality = "high";
  x.drawImage(cur, 0, 0, w, h);
  if (cur !== source) cur.width = cur.height = 0;
  return out;
}

/** Poucas cores repetidas = print de tela, gráfico, logo (não vale JPEG: borraria as letras). */
function looksLikeGraphic(data, channels) {
  const pixels = data.length / channels;
  const step = Math.max(1, Math.floor(pixels / 4000));
  const seen = new Set();
  let n = 0;
  for (let p = 0; p < pixels; p += step, n++) {
    const i = p * channels;
    seen.add(channels === 1 ? data[i] : (data[i] << 16) | (data[i + 1] << 8) | data[i + 2]);
  }
  return seen.size < n * 0.3;
}

const blobBytes = async (blob) => new Uint8Array(await blob.arrayBuffer());
const toBlob = (canvas, type, quality) => new Promise((res) => canvas.toBlob(res, type, quality));

async function deflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/* Compressão ------------------------------------------------------------------------------------- */

/**
 * level: "baixa" | "recomendada" | "extrema". Devolve { blob, stats }.
 * O texto, as fontes e os desenhos não mudam; só imagens e estrutura.
 */
export async function compressPdfSmart(buffer, level, { onProgress = () => {}, debug = false } = {}) {
  const L = await getPdfLib();
  const { PDFName, PDFNumber, PDFDict, PDFArray, PDFRef, PDFRawStream, decodePDFRawStream } = L;
  const { dpi, quality, graphicJpeg } = COMPRESS_LEVELS[level];
  onProgress("lendo o PDF…");
  const doc = await openPdfLib(buffer);
  const ctx = doc.context;
  const look = (o) => (o instanceof PDFRef ? ctx.lookup(o) : o);
  const N = (s) => PDFName.of(s);
  const stats = { images: 0, optimized: 0, duplicates: 0, removed: 0 };
  const why = debug ? (stats.log = []) : null;
  const note = (ref, msg) => { if (why) why.push(`${ref} ${msg}`); };

  // tamanho da maior página: limite para imagens que não conseguimos localizar no desenho
  const maxPage = doc.getPages().reduce((m, p) => { const { width, height } = p.getSize(); return { w: Math.max(m.w, width), h: Math.max(m.h, height) }; }, { w: 0, h: 0 });
  onProgress("medindo as imagens nas páginas…");
  const sizes = drawnSizes(doc, L);

  // máscaras de transparência ficam sem perda (JPEG borraria as bordas)
  const masks = new Set();
  const images = [];
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    const d = obj.dict;
    if (d.get(N("Subtype")) !== N("Image")) continue;
    const sm = d.get(N("SMask"));
    if (sm instanceof PDFRef) masks.add(sm.toString());
    images.push([ref, obj]);
  }
  stats.images = images.length;

  for (const [k, [ref, img]] of images.entries()) {
    onProgress(`otimizando as imagens: ${k + 1} de ${images.length}…`);
    try {
      if (masks.has(ref.toString())) { note(ref, 'máscara'); continue; }
      const d = img.dict;
      const W = look(d.get(N("Width")))?.asNumber?.(), H = look(d.get(N("Height")))?.asNumber?.();
      if (!W || !H || W * H < 4096) { note(ref, 'pequena'); continue; } // ícones minúsculos: não vale
      if (look(d.get(N("ImageMask")))?.asBoolean?.() || d.get(N("Decode"))) continue;
      let filter = look(d.get(N("Filter")));
      if (filter instanceof PDFArray) filter = filter.size() === 1 ? look(filter.get(0)) : null;
      const filterName = filter ? filter.asString() : "";
      if (filter === null || !["", "/FlateDecode", "/DCTDecode"].includes(filterName)) continue;
      // cores: RGB ou cinza (direto ou por perfil ICC)
      let cs = look(d.get(N("ColorSpace")));
      let channels = 0;
      if (cs === N("DeviceRGB")) channels = 3;
      else if (cs === N("DeviceGray")) channels = 1;
      else if (cs instanceof PDFArray && look(cs.get(0)) === N("ICCBased")) {
        const n = look(look(cs.get(1))?.dict?.get(N("N")))?.asNumber?.();
        if (n === 3 || n === 1) channels = n;
      }
      if (!channels) { note(ref, 'cor ' + cs); continue; }

      // resolução necessária: o maior tamanho desenhado (ou a página inteira, se não achamos)
      const drawn = sizes.get(ref.toString()) || { w: maxPage.w, h: maxPage.h };
      const need = Math.max((drawn.w / 72) * dpi / W, (drawn.h / 72) * dpi / H);
      const scale = need < 0.8 ? Math.max(need, 16 / Math.min(W, H)) : 1; // reduz só se ganhar >20%
      const tw = Math.max(1, Math.round(W * scale)), th = Math.max(1, Math.round(H * scale));

      let source; // canvas com os pixels
      let graphic = false;
      if (filterName === "/DCTDecode") {
        const info = jpegInfo(img.contents);
        if (!info || (info.components !== 3 && info.components !== 1)) continue; // CMYK etc.
        // JPEG já leve e sem redução de tamanho: recomprimir só perderia qualidade
        if (scale === 1 && info.quality && info.quality <= quality * 100 + 6) { note(ref, `jpeg já leve q${info.quality}`); continue; }
        const bmp = await createImageBitmap(new Blob([img.contents], { type: "image/jpeg" }), { colorSpaceConversion: "none" });
        source = canvasOf(bmp.width, bmp.height);
        source.getContext("2d").drawImage(bmp, 0, 0);
        bmp.close();
      } else {
        if ((look(d.get(N("BitsPerComponent")))?.asNumber?.() ?? 8) !== 8) continue;
        let raw = filterName ? decodePDFRawStream(img).decode() : img.contents;
        const parms = look(d.get(N("DecodeParms")));
        const predictor = parms instanceof PDFDict ? look(parms.get(N("Predictor")))?.asNumber?.() ?? 1 : 1;
        if (predictor >= 10) raw = unpredict(raw, look(parms.get(N("Columns")))?.asNumber?.() ?? W, look(parms.get(N("Colors")))?.asNumber?.() ?? channels);
        else if (predictor !== 1) continue;
        if (raw.length < W * H * channels) continue;
        graphic = looksLikeGraphic(raw, channels);
        const rgba = new Uint8ClampedArray(W * H * 4);
        for (let p = 0, q = 0; p < W * H; p++, q += channels) {
          rgba[p * 4] = raw[q]; rgba[p * 4 + 1] = raw[q + (channels === 3 ? 1 : 0)]; rgba[p * 4 + 2] = raw[q + (channels === 3 ? 2 : 0)]; rgba[p * 4 + 3] = 255;
        }
        source = canvasOf(W, H);
        source.getContext("2d").putImageData(new ImageData(rgba, W, H), 0, 0);
      }

      const out = tw === source.width && th === source.height ? source : downscale(source, tw, th);
      let bytes, entries;
      const jpeg = await blobBytes(await toBlob(out, "image/jpeg", quality));
      // o JPEG do navegador sempre sai colorido (3 canais): imagens em cinza passam a ser RGB
      const asJpeg = { Filter: N("DCTDecode"), ColorSpace: channels === 3 ? d.get(N("ColorSpace")) : N("DeviceRGB") };
      if (graphic) {
        // sem perda: pixels crus compactados (Flate), no mesmo espaço de cor
        const px = out.getContext("2d").getImageData(0, 0, tw, th).data;
        const plain = new Uint8Array(tw * th * channels);
        for (let p = 0, q = 0; p < tw * th; p++, q += channels) {
          plain[q] = px[p * 4];
          if (channels === 3) { plain[q + 1] = px[p * 4 + 1]; plain[q + 2] = px[p * 4 + 2]; }
        }
        // no tamanho original, a versão sem perda é a que já está no arquivo
        const lossless = scale === 1 ? null : await deflate(plain);
        const base = lossless ? lossless.length : img.contents.length;
        if (jpeg.length < base * graphicJpeg) { bytes = jpeg; entries = asJpeg; graphic = false; }
        else if (lossless) { bytes = lossless; entries = { Filter: N("FlateDecode"), ColorSpace: d.get(N("ColorSpace")) }; }
        else { note(ref, `gráfico ${W}x${H}: fica sem perda (jpeg ${jpeg.length} vs ${base})`); out.width = out.height = 0; source.width = source.height = 0; continue; }
      } else {
        bytes = jpeg; entries = asJpeg;
      }
      if (out !== source) out.width = out.height = 0;
      source.width = source.height = 0;
      note(ref, `${filterName} ${W}x${H} -> ${tw}x${th} ${graphic ? 'sem perda' : 'jpeg'} ${img.contents.length} -> ${bytes.length}`);
      if (bytes.length >= img.contents.length * 0.9) continue; // não compensou

      const dict = d.clone(ctx);
      for (const key of ["Filter", "DecodeParms", "Length", "ColorSpace"]) dict.delete(N(key));
      dict.set(N("Width"), PDFNumber.of(tw));
      dict.set(N("Height"), PDFNumber.of(th));
      dict.set(N("BitsPerComponent"), PDFNumber.of(8));
      dict.set(N("Filter"), entries.Filter);
      dict.set(N("ColorSpace"), entries.ColorSpace);
      dict.set(N("Length"), PDFNumber.of(bytes.length));
      ctx.assign(ref, PDFRawStream.of(dict, bytes));
      stats.optimized++;
    } catch (err) {
      console.warn("imagem ignorada", ref.toString(), err);
    }
  }

  onProgress("limpando a estrutura do arquivo…");
  // miniaturas de página e dados privados de programas (Illustrator, InDesign…)
  for (const page of doc.getPages()) { page.node.delete(N("Thumb")); page.node.delete(N("PieceInfo")); }
  doc.catalog.delete(N("PieceInfo"));

  // objetos repetidos (a mesma imagem ou fonte várias vezes): fica uma cópia só
  const canon = new Map(), replace = new Map();
  const streams = ctx.enumerateIndirectObjects().filter(([, o]) => o instanceof PDFRawStream);
  for (const [ref, s] of streams) {
    const head = s.dict.entries().filter(([k]) => k !== N("Length")).map(([k, v]) => `${k}${v}`).sort().join("");
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", s.contents));
    const key = `${head}|${s.contents.length}|${Array.from(digest.subarray(0, 12)).join(",")}`;
    if (canon.has(key)) replace.set(ref.toString(), canon.get(key));
    else canon.set(key, ref);
  }
  if (replace.size) {
    const fix = (o) => {
      if (o instanceof PDFRef) return replace.get(o.toString()) || o;
      if (o instanceof PDFDict) { for (const [k, v] of o.entries()) { const n = fix(v); if (n !== v) o.set(k, n); } return o; }
      if (o instanceof PDFArray) { for (let i = 0; i < o.size(); i++) { const v = o.get(i), n = fix(v); if (n !== v) o.set(i, n); } return o; }
      if (o?.dict instanceof PDFDict) fix(o.dict);
      return o;
    };
    for (const [, o] of ctx.enumerateIndirectObjects()) fix(o);
    for (const key of ["Root", "Info"]) { const v = ctx.trailerInfo[key]; if (v) ctx.trailerInfo[key] = fix(v); }
    for (const [ref] of streams) if (replace.has(ref.toString())) ctx.delete(ref);
    stats.duplicates = replace.size;
  }

  // objetos que nada usa
  const reached = new Set();
  const visit = (o) => {
    if (o instanceof PDFRef) {
      const key = o.toString();
      if (reached.has(key)) return;
      reached.add(key);
      visit(ctx.lookup(o));
    } else if (o instanceof PDFDict) { for (const [, v] of o.entries()) visit(v); }
    else if (o instanceof PDFArray) { for (let i = 0; i < o.size(); i++) visit(o.get(i)); }
    else if (o?.dict instanceof PDFDict) visit(o.dict);
  };
  for (const key of ["Root", "Info"]) visit(ctx.trailerInfo[key]);
  for (const [ref] of ctx.enumerateIndirectObjects()) if (!reached.has(ref.toString())) { ctx.delete(ref); stats.removed++; }

  // streams sem compactação (alguns geradores deixam o conteúdo das páginas "cru")
  for (const [ref, s] of ctx.enumerateIndirectObjects()) {
    if (!(s instanceof PDFRawStream) || s.dict.get(N("Filter")) || s.contents.length < 512) continue;
    if (s.dict.get(N("Type")) === N("Metadata")) continue;
    const z = await deflate(s.contents);
    if (z.length < s.contents.length * 0.9) {
      const dict = s.dict.clone(ctx);
      dict.set(N("Filter"), N("FlateDecode"));
      dict.set(N("Length"), PDFNumber.of(z.length));
      ctx.assign(ref, PDFRawStream.of(dict, z));
    }
  }

  onProgress("salvando…");
  const blob = new Blob([await doc.save({ useObjectStreams: true })], { type: "application/pdf" });
  return { blob, stats };
}
