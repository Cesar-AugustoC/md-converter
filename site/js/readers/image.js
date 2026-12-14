// Imagens: carregar, converter entre formatos e ler o texto (OCR).

import { getOcrWorker } from "../loader.js";
import { ocrTextToMarkdown } from "./pdf.js";

/** Abre a imagem num <canvas> (funciona com PNG, JPG, WebP, GIF, BMP, SVG, AVIF, ICO). */
export async function loadImage(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    await img.decode().catch(() => {
      throw new Error("O navegador não conseguiu abrir esta imagem (formatos como HEIC/TIFF não são suportados).");
    });
    const width = img.naturalWidth || 1024, height = img.naturalHeight || 1024;
    const canvas = document.createElement("canvas");
    canvas.width = width; canvas.height = height;
    canvas.getContext("2d").drawImage(img, 0, 0, width, height);
    return { canvas, width, height };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export async function imageToMarkdown(canvas, onProgress = () => {}) {
  const worker = await getOcrWorker((m) => {
    if (m.status === "recognizing text") onProgress(`lendo o texto da imagem: ${Math.round(m.progress * 100)}%`);
    else if (m.status) onProgress("preparando o leitor de texto (só na primeira vez)…");
  });
  const { data } = await worker.recognize(canvas);
  return ocrTextToMarkdown(data.text);
}
