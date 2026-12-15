// Imagens -> PNG, JPG, WebP e PDF.

import { getPdfMake } from "../loader.js";

/** O navegador sabe gravar este tipo de imagem? (o Safari, por exemplo, lê WebP mas não grava) */
const encodable = new Map();
export function canEncode(type) {
  if (!encodable.has(type)) {
    let ok = false;
    try { const c = document.createElement("canvas"); c.width = c.height = 1; ok = c.toDataURL(type).startsWith(`data:${type}`); } catch { /* sem canvas */ }
    encodable.set(type, ok);
  }
  return encodable.get(type);
}

export function canvasToBlob(canvas, type, quality = 0.92) {
  let source = canvas;
  if (type === "image/jpeg") {
    // JPG não tem transparência: fundo branco em vez de preto
    source = document.createElement("canvas");
    source.width = canvas.width; source.height = canvas.height;
    const ctx = source.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, source.width, source.height);
    ctx.drawImage(canvas, 0, 0);
  }
  return new Promise((resolve, reject) => source.toBlob(
    (blob) => (blob && blob.type === type ? resolve(blob) : reject(new Error(`Este navegador não gera imagens ${type.split("/")[1].toUpperCase()}.`))),
    type, quality,
  ));
}

/** Uma página A4 por imagem, ajustada à página (em pé ou deitada conforme a imagem). */
export async function imagesToPdf(canvases, title) {
  const pdfMake = await getPdfMake();
  const content = [];
  let orientation = "portrait";
  canvases.forEach((canvas, i) => {
    const landscape = canvas.width > canvas.height;
    if (i === 0) orientation = landscape ? "landscape" : "portrait";
    const [w, h] = landscape ? [842 - 48, 595 - 48] : [595 - 48, 842 - 48];
    content.push({
      image: canvasToDataUrl(canvas), fit: [w, h], alignment: "center",
      pageBreak: i > 0 ? "before" : undefined, pageOrientation: landscape ? "landscape" : "portrait",
    });
  });
  return pdfMake.createPdf({ info: { title }, pageSize: "A4", pageOrientation: orientation, pageMargins: 24, content }).getBlob();
}

function canvasToDataUrl(canvas) {
  // JPG deixa o PDF bem menor; PNG só quando a imagem tem transparência
  const ctx = canvas.getContext("2d");
  const { data } = ctx.getImageData(0, 0, Math.min(canvas.width, 200), Math.min(canvas.height, 200));
  let transparent = false;
  for (let i = 3; i < data.length; i += 4) if (data[i] < 255) { transparent = true; break; }
  return transparent ? canvas.toDataURL("image/png") : canvas.toDataURL("image/jpeg", 0.9);
}
