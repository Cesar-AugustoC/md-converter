// Carrega as bibliotecas só quando são necessárias.
// Se uma falhar, só o formato que depende dela para de funcionar: o resto do site continua.

const VENDOR = new URL("../vendor/", import.meta.url).href;
const scripts = new Map();

function loadScript(file, globalName) {
  if (!scripts.has(file)) {
    scripts.set(file, new Promise((resolve, reject) => {
      const el = document.createElement("script");
      el.src = VENDOR + file;
      el.onload = () => resolve();
      el.onerror = () => {
        scripts.delete(file); // permite tentar de novo
        reject(new Error(`Não foi possível carregar a biblioteca "${file}". Verifique a internet e tente de novo.`));
      };
      document.head.append(el);
    }));
  }
  return scripts.get(file).then(() => {
    const lib = globalName.split(".").reduce((obj, key) => obj?.[key], window);
    if (!lib) throw new Error(`A biblioteca "${file}" carregou, mas não ficou disponível.`);
    return lib;
  });
}

let pdfjsPromise;
export function getPdfjs() {
  pdfjsPromise ??= import(VENDOR + "pdf.min.js").then((lib) => {
    lib.GlobalWorkerOptions.workerSrc = VENDOR + "pdf.worker.min.js";
    return lib;
  }).catch((err) => {
    pdfjsPromise = null;
    throw new Error(`Não foi possível carregar o leitor de PDF (${err.message}).`);
  });
  return pdfjsPromise;
}

export const getMammoth = () => loadScript("mammoth.browser.min.js", "mammoth");
export const getMarked = () => loadScript("marked.umd.js", "marked");
export const getJSZip = () => loadScript("jszip.min.js", "JSZip");
export const getDocx = () => loadScript("docx.iife.js", "docx");

export async function getTurndown() {
  const TurndownService = await loadScript("turndown.js", "TurndownService");
  const gfm = await loadScript("turndown-plugin-gfm.js", "turndownPluginGfm");
  return { TurndownService, gfm };
}

export async function getPdfMake() {
  const pdfMake = await loadScript("pdfmake.min.js", "pdfMake");
  await loadScript("vfs_fonts.js", "pdfMake"); // registra as fontes Roboto no pdfMake sozinho
  return pdfMake;
}

// OCR (leitura de texto em imagens): ~16 MB, baixado só na primeira vez que for usado.
let ocrWorker;
let ocrProgress = null;
export function getOcrWorker(onProgress) {
  ocrWorker ??= loadScript("ocr/tesseract.min.js", "Tesseract").then((Tesseract) =>
    Tesseract.createWorker("por+eng", 1 /* LSTM */, {
      workerPath: VENDOR + "ocr/worker.min.js",
      corePath: VENDOR + "ocr/core",
      langPath: VENDOR + "ocr/lang",
      gzip: true,
      logger: (m) => ocrProgress?.(m),
    })
  ).catch((err) => { ocrWorker = null; throw err; });
  ocrProgress = onProgress;
  return ocrWorker;
}

// HEIC/HEIF (fotos de iPhone): libheif em WebAssembly, ~1,5 MB, só quando alguém abre um .heic
let heifPromise;
export function getHeif() {
  heifPromise ??= Promise.all([
    loadScript("heif/libheif.js", "libheif"),
    // esta versão não baixa o .wasm sozinha: recebe os bytes prontos
    fetch(VENDOR + "heif/libheif.wasm").then((r) => {
      if (!r.ok) throw new Error("Não foi possível baixar o leitor de HEIC. Verifique a internet e tente de novo.");
      return r.arrayBuffer();
    }),
  ]).then(([factory, wasm]) => new Promise((resolve, reject) => {
    const mod = { wasmBinary: wasm, onAbort: (e) => reject(new Error(`O leitor de HEIC não iniciou (${e}).`)) };
    mod.onRuntimeInitialized = () => resolve(mod);
    factory(mod);
  })).catch((err) => { heifPromise = null; throw err instanceof Error ? err : new Error(String(err)); });
  return heifPromise;
}

// TIFF: UTIF (com o pako para TIFF compactado com "deflate"), ~80 KB
export async function getUtif() {
  await loadScript("tiff/pako_inflate.min.js", "pako");
  return loadScript("tiff/UTIF.js", "UTIF");
}

// pdf-lib: editar PDFs (juntar, dividir, girar, numerar, marca d'água...)
export const getPdfLib = () => loadScript("pdf-lib.min.js", "PDFLib");
