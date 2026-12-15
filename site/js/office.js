// Word/Excel/PowerPoint -> PDF com o próprio LibreOffice, rodando no navegador (WebAssembly).
//
// É o mesmo caminho do ImageMagick: o "delegates.xml" dele não converte documentos do Office
// sozinho, chama o LibreOffice (soffice --convert-to pdf). Aqui o LibreOffice vem compilado para
// WebAssembly (pacote @matbee/libreoffice-converter, licença MPL-2.0), então o arquivo continua
// sem sair do computador. O motor (~73 MB compactado) só é baixado quando alguém usa essas
// ferramentas, e fica guardado no navegador para as próximas vezes.
//
// Precisa de "isolamento" (SharedArrayBuffer). O GitHub Pages não deixa configurar os cabeçalhos
// para isso, então quem liga é o coi-serviceworker.js (carregado no index.html).

const BASE = new URL("../vendor/libreoffice/", import.meta.url);
const CACHE = "md-converter-libreoffice";
const MB = 1024 * 1024;

let engine = null; // Promise<converter>

/** O navegador consegue rodar o LibreOffice? */
export function officeEngineSupported() {
  return typeof SharedArrayBuffer !== "undefined" && window.crossOriginIsolated === true &&
    typeof DecompressionStream !== "undefined" && typeof WebAssembly !== "undefined";
}

/** Por que não dá para usar o motor aqui (para explicar ao usuário). */
export function officeEngineProblem() {
  if (typeof WebAssembly === "undefined") return "este navegador não roda WebAssembly";
  if (window.crossOriginIsolated !== true) return "o navegador não ativou o modo isolado (recarregue a página; em janela anônima pode não funcionar)";
  if (typeof SharedArrayBuffer === "undefined") return "este navegador não oferece SharedArrayBuffer";
  if (typeof DecompressionStream === "undefined") return "este navegador é antigo demais";
  return "";
}

/** Baixa (ou pega do cache) um arquivo .gz e devolve um blob: URL já descompactado. */
async function fetchGz(name, type, version, onBytes) {
  const url = new URL(`${name}.gz?v=${version}`, BASE).href;
  let res = null;
  let cache = null;
  try { cache = await caches.open(CACHE); res = await cache.match(url); } catch { /* sem Cache Storage */ }
  if (!res) {
    res = await fetch(url);
    if (!res.ok) throw new Error(`não consegui baixar ${name} (${res.status})`);
    if (cache) {
      // guarda uma cópia; os motores de versões antigas saem do cache
      try {
        for (const req of await cache.keys()) if (req.url.includes(`${name}.gz`) && req.url !== url) await cache.delete(req);
        await cache.put(url, res.clone());
      } catch { /* cache cheio: segue sem guardar */ }
    }
  }
  // só descompacta se vier mesmo em gzip (se o servidor já entregou descompactado, usa como está)
  const raw = res.body.getReader();
  const first = await raw.read();
  const gz = first.value && first.value[0] === 0x1f && first.value[1] === 0x8b;
  const body = new ReadableStream({
    start(c) { if (first.value) c.enqueue(first.value); if (first.done) c.close(); },
    async pull(c) { const { done, value } = await raw.read(); if (done) c.close(); else c.enqueue(value); },
  });
  const reader = (gz ? body.pipeThrough(new DecompressionStream("gzip")) : body).getReader();
  const chunks = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    onBytes(value.length);
  }
  return URL.createObjectURL(new Blob(chunks, { type }));
}

let files = null; // Promise<{ manifest, urls }>: o motor descompactado, reaproveitado se precisar reiniciar

async function engineFiles(onProgress) {
  const manifest = await (await fetch(new URL("manifest.json", BASE))).json();
  const total = manifest["soffice.wasm"] + manifest["soffice.data"];
  let got = 0;
  const cached = await caches.open(CACHE).then((c) => c.match(new URL(`soffice.wasm.gz?v=${manifest.version}`, BASE).href)).catch(() => null);
  const verb = cached ? "abrindo o LibreOffice" : "baixando o LibreOffice (só na primeira vez)";
  const tick = (n) => {
    got += n;
    onProgress(`${verb}: ${Math.round((got / total) * 100)}% de ${Math.round(total / MB)} MB`);
  };
  // os scripts dos workers também vão como blob: assim nada do motor passa pelo service worker do
  // modo isolado (com ele no meio, as threads que o LibreOffice abre durante a conversão travavam)
  const script = async (f) => URL.createObjectURL(new Blob([await (await fetch(new URL(`${f}?v=${manifest.version}`, BASE))).text()], { type: "text/javascript" }));
  const [sofficeWasm, sofficeData, sofficeJs, sofficeWorkerJs, browserWorkerJs] = await Promise.all([
    fetchGz("soffice.wasm", "application/wasm", manifest.version, tick),
    fetchGz("soffice.data", "application/octet-stream", manifest.version, tick),
    script("soffice.js"), script("soffice.worker.js"), script("browser.worker.global.js"),
  ]);
  return { manifest, urls: { sofficeWasm, sofficeData, sofficeJs, sofficeWorkerJs, browserWorkerJs } };
}

async function startEngine(onProgress) {
  if (!officeEngineSupported()) throw new Error(officeEngineProblem());
  if (!files) { files = engineFiles(onProgress); files.catch(() => { files = null; }); }
  const { urls } = await files;
  onProgress("iniciando o LibreOffice…");
  const { WorkerBrowserConverter } = await import(new URL("browser.js", BASE).href);
  // a primeira conversão de um motor recém-aberto às vezes trava: um documento minúsculo "aquece"
  // o motor, e se travar ele é reaberto antes de receber o arquivo de verdade
  const warm = new TextEncoder().encode("{\\rtf1\\ansi ok}");
  for (let attempt = 1; ; attempt++) {
    const converter = new WorkerBrowserConverter(urls);
    try {
      await withTimeout(converter.initialize(), 90_000);
      await withTimeout(converter.convert(warm.slice(), { outputFormat: "pdf" }, "aquecimento.rtf"), 8_000);
      return converter;
    } catch (err) {
      try { converter.worker?.terminate(); } catch { /* já parou */ }
      if (attempt >= 3) throw err;
      onProgress("reabrindo o LibreOffice…");
    }
  }
}

function withTimeout(promise, ms) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(Object.assign(new Error("tempo esgotado"), { code: "TIMEOUT" })), ms); })])
    .finally(() => clearTimeout(timer));
}

function stopEngine(converter) {
  try { converter?.worker?.terminate(); } catch { /* já parou */ }
  engine = null;
}

/** Word/Excel/PowerPoint -> PDF (layout igual ao original). */
export const officeToPdf = (file, opts) => officeConvert(file, "pdf", opts);

const MIME = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  odt: "application/vnd.oasis.opendocument.text",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  odp: "application/vnd.oasis.opendocument.presentation",
};

/**
 * Converte um documento do Office (docx, doc, odt, rtf, pptx, ppt, odp, xlsx, xls, ods, csv) em
 * `format` (pdf, docx, xlsx, pptx, odt, ods, odp), com o próprio LibreOffice.
 * O LibreOffice em WebAssembly às vezes trava ou cai no meio (de forma aleatória): nesse caso ele é
 * reiniciado (leva ~2 s, os arquivos já estão na memória) e a conversão é tentada de novo.
 */
export async function officeConvert(file, format, { onProgress = () => {} } = {}) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const mb = bytes.length / MB;
  let last = null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    if (!engine) { engine = startEngine(onProgress); engine.catch(() => { engine = null; }); }
    const converter = await engine;
    onProgress(attempt === 1 ? `convertendo ${file.name}…` : `convertendo ${file.name} (tentativa ${attempt})…`);
    try {
      // 1ª tentativa com prazo curto (travou = reinicia logo); as seguintes com prazo folgado
      const limit = attempt === 1 ? 12_000 + mb * 4_000 : 40_000 + mb * 20_000;
      const result = await withTimeout(converter.convert(bytes.slice(), { outputFormat: format }, file.name), limit);
      return new Blob([result.data], { type: MIME[format] || "application/octet-stream" });
    } catch (err) {
      const msg = String(err?.message || err);
      if (err?.code === "PASSWORD_REQUIRED" || /password/i.test(msg)) throw new Error(`"${file.name}" tem senha. Tire a senha e tente de novo.`);
      last = msg;
      onProgress(err?.code === "TIMEOUT" ? "o LibreOffice travou: reiniciando…" : "o LibreOffice falhou: reiniciando…");
      stopEngine(converter);
    }
  }
  throw new Error(`O LibreOffice não conseguiu converter "${file.name}" (${last}). Tente o modo "Rápido".`);
}
