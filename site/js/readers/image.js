// Imagens: carregar, converter entre formatos e ler o texto (OCR).

import { getHeif, getUtif } from "../loader.js";
import { ocrCanvas } from "./ocr.js";
import { ocrTextToMarkdown } from "./pdf.js";

const extOf = (name) => (name.includes(".") ? name.split(".").pop().toLowerCase() : "");
const isHeic = (file) => ["heic", "heif"].includes(extOf(file.name)) || /image\/hei[cf]/.test(file.type);
const isTiff = (file) => ["tif", "tiff"].includes(extOf(file.name)) || file.type === "image/tiff";

function canvasOf(width, height) {
  const canvas = document.createElement("canvas");
  canvas.width = width; canvas.height = height;
  return canvas;
}

/** Abre com o próprio navegador (PNG, JPG, WebP, GIF, BMP, SVG, AVIF, ICO; HEIC e TIFF no Safari). */
async function decodeNative(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    await img.decode();
    const width = img.naturalWidth || 1024, height = img.naturalHeight || 1024;
    const canvas = canvasOf(width, height);
    canvas.getContext("2d").drawImage(img, 0, 0, width, height);
    return canvas;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** HEIC/HEIF (fotos de iPhone) com a libheif: a imagem principal, já girada como no celular. */
async function decodeHeic(file) {
  const libheif = await getHeif();
  const decoder = new libheif.HeifDecoder();
  const images = decoder.decode(new Uint8Array(await file.arrayBuffer()));
  if (!images.length) throw new Error("Não achei nenhuma imagem dentro deste arquivo HEIC.");
  const image = images.find((im) => im.is_primary?.()) || images[0];
  const width = image.get_width(), height = image.get_height();
  const canvas = canvasOf(width, height);
  const ctx = canvas.getContext("2d");
  const data = ctx.createImageData(width, height);
  await new Promise((resolve, reject) => image.display(data, (out) => (out ? resolve() : reject(new Error("Não foi possível decodificar esta foto HEIC.")))));
  ctx.putImageData(data, 0, 0);
  images.forEach((im) => im.free());
  return canvas;
}

/** TIFF com o UTIF: todas as páginas (scanners costumam juntar várias páginas num .tif só). */
async function decodeTiff(file) {
  const UTIF = await getUtif();
  const buf = await file.arrayBuffer();
  const ifds = UTIF.decode(buf).filter((ifd) => ifd.t256 && ifd.t257 && !(ifd.t254 && ifd.t254[0] & 1)); // sem miniaturas
  const pages = [];
  for (const ifd of ifds) {
    UTIF.decodeImage(buf, ifd);
    const rgba = UTIF.toRGBA8(ifd);
    const canvas = canvasOf(ifd.width, ifd.height);
    const ctx = canvas.getContext("2d");
    const data = ctx.createImageData(ifd.width, ifd.height);
    data.data.set(rgba);
    ctx.putImageData(data, 0, 0);
    pages.push(canvas);
  }
  if (!pages.length) throw new Error("Não achei nenhuma imagem dentro deste arquivo TIFF.");
  return pages;
}

/**
 * Abre a imagem num <canvas>. Devolve { canvas, width, height } e, num TIFF de várias páginas,
 * também `pages` (um canvas por página; `canvas` é a primeira).
 */
export async function loadImage(file) {
  let pages;
  if (isTiff(file)) pages = await decodeTiff(file);
  else if (isHeic(file)) pages = [await decodeNative(file).catch(() => decodeHeic(file))];
  else {
    pages = [await decodeNative(file).catch(() => {
      throw new Error("O navegador não conseguiu abrir esta imagem: o arquivo pode estar corrompido ou num formato que ele não lê.");
    })];
  }
  const [canvas] = pages;
  return { canvas, width: canvas.width, height: canvas.height, ...(pages.length > 1 ? { pages } : {}) };
}

/** As páginas de uma imagem já aberta (uma só, a não ser num TIFF de várias páginas). */
export const imagePages = (item) => item.pages || [item.canvas];

export async function imageToMarkdown(canvas, onProgress = () => {}) {
  const { text } = await ocrCanvas(canvas, onProgress);
  return ocrTextToMarkdown(text);
}
