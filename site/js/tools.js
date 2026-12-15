// Catálogo das ferramentas: o que cada uma aceita, que opções mostra e o que faz.

import { ensureText, pdfToExcelLayout, pdfToWordLayout, produce, readFile } from "./formats.js";
import { addPageNumbers, addWatermark, assemble, imagesToPdfDoc, parseRanges, rasterizePdf } from "./pdftools.js";
import { loadImage } from "./readers/image.js";
import { canvasToBlob } from "./writers/image.js";
import { makeZip } from "./zip.js";

const PDF = ".pdf";
const IMAGES = ".jpg,.jpeg,.jfif,.png,.webp,.gif,.bmp,.svg,.avif";
const WORD = ".docx,.docm,.odt,.rtf";
const SLIDES = ".pptx,.odp";
const SHEETS = ".xlsx,.xlsm,.ods,.csv,.tsv";
const WEB = ".html,.htm,.xhtml";
const TEXTS = ".md,.markdown,.txt";
const DOCS = [PDF, WORD, SLIDES, SHEETS, WEB, TEXTS, ".epub,.json,.xml,.doc,.xls,.ppt"].join(",");

export const CATEGORIES = [
  { id: "organizar", label: "Organizar PDF" },
  { id: "otimizar", label: "Otimizar" },
  { id: "para-pdf", label: "Converter para PDF" },
  { id: "de-pdf", label: "Converter de PDF" },
  { id: "editar", label: "Editar PDF" },
  { id: "seguranca", label: "Segurança" },
  { id: "markdown", label: "Markdown e texto" },
  { id: "imagens", label: "Imagens" },
];

const baseName = (name) => name.replace(/\.[^.]+$/, "") || "arquivo";
const bytesOf = async (blob) => new Uint8Array(await blob.arrayBuffer());
export const formatSize = (n) => n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1024 ** 2).toFixed(1).replace(".", ",")} MB`;

/** Um arquivo pronto, ou vários num .zip. */
async function bundle(results, zipName) {
  if (results.length === 1) return results[0];
  const files = await Promise.all(results.map(async (r) => ({ name: r.filename, data: await bytesOf(r.blob) })));
  return { blob: makeZip(files), filename: zipName, count: results.length };
}

/** Conversão comum: lê cada arquivo e gera o formato `out`. */
function convertTo(out, { ocr = false } = {}) {
  return async ({ files, progress, opts }) => {
    const results = [];
    let preview = "";
    for (const [i, f] of files.entries()) {
      const tag = files.length > 1 ? `(${i + 1}/${files.length}) ` : "";
      progress(`${tag}lendo ${f.file.name}…`);
      const item = await readFile(f.file, (m) => progress(tag + m));
      if (ocr) await ensureText(item, (m) => progress(tag + m));
      const target = typeof out === "function" ? out(opts, item) : out;
      results.push(await produce(item, target, (m) => progress(tag + m)));
      if (files.length === 1 && ["md", "txt"].includes(target)) preview = item.markdown;
    }
    const zipName = typeof out === "string" ? `convertidos-${out}.zip` : "convertidos.zip";
    return { ...(await bundle(results, zipName)), preview };
  };
}

/**
 * Office -> PDF. "Igual ao original" usa o LibreOffice no navegador (layout exato); "Rápido" monta o
 * PDF a partir do conteúdo, sem baixar nada. Se o navegador não roda o LibreOffice, cai no rápido.
 */
function officeTool({ id, icon, title, desc, accept }) {
  const quick = convertTo("pdfsimples");
  return {
    id, cat: "para-pdf", icon, title, desc, accept, multiple: true, workspace: "files", action: "Converter para PDF",
    options: [
      { id: "engine", label: "Motor", type: "radio", default: "fiel", choices: [
        ["fiel", "Igual ao original: o próprio LibreOffice, no navegador (baixa ~73 MB na primeira vez)"],
        ["rapido", "Rápido: só o conteúdo (títulos, listas, tabelas), num modelo limpo"]] },
    ],
    async run(ctx) {
      const { officeEngineSupported, officeEngineProblem, officeToPdf } = await import("./office.js");
      if (ctx.opts.engine === "rapido") return quick(ctx);
      if (!officeEngineSupported()) {
        const out = await quick(ctx);
        return { ...out, info: `modo rápido: ${officeEngineProblem()}` };
      }
      const results = [];
      for (const [i, f] of ctx.files.entries()) {
        const tag = ctx.files.length > 1 ? `(${i + 1}/${ctx.files.length}) ` : "";
        const blob = await officeToPdf(f.file, { onProgress: (m) => ctx.progress(tag + m) });
        results.push({ blob, filename: `${baseName(f.file.name)}.pdf` });
      }
      return bundle(results, "convertidos-pdf.zip");
    },
  };
}

const allPages = (ctx) => ctx.pages.filter((p) => !p.deleted);
const buffersOf = (ctx) => ctx.files.map((f) => f.buffer);

export const TOOLS = [
  /* Organizar ------------------------------------------------------------------------------------ */
  {
    id: "juntar-pdf", cat: "organizar", icon: "merge", title: "Juntar PDF",
    desc: "Combine vários PDFs em um só, na ordem que você quiser.",
    accept: PDF, multiple: true, minFiles: 2, workspace: "files", reorder: true,
    action: "Juntar PDF",
    hint: "Arraste os arquivos para mudar a ordem.",
    async run(ctx) {
      const pages = ctx.files.flatMap((f, source) => Array.from({ length: f.pageCount }, (_, index) => ({ source, index })));
      const blob = await assemble(buffersOf(ctx), pages, { onProgress: ctx.progress });
      return { blob, filename: "pdf-juntado.pdf", info: `${ctx.files.length} arquivos, ${pages.length} páginas` };
    },
  },
  {
    id: "dividir-pdf", cat: "organizar", icon: "split", title: "Dividir PDF",
    desc: "Separe cada página em um arquivo, ou divida por intervalos.",
    accept: PDF, workspace: "files", action: "Dividir PDF",
    options: [
      { id: "mode", label: "Como dividir", type: "radio", default: "todas", choices: [
        ["todas", "Cada página em um PDF"], ["intervalos", "Por intervalos"], ["cada", "A cada N páginas"]] },
      { id: "ranges", label: "Intervalos (um PDF para cada)", type: "text", placeholder: "ex.: 1-3, 4-6, 7-", default: "", showIf: { mode: "intervalos" } },
      { id: "every", label: "Páginas por arquivo", type: "number", default: 2, min: 1, showIf: { mode: "cada" } },
    ],
    async run(ctx) {
      const f = ctx.files[0], total = f.pageCount, name = baseName(f.file.name);
      let groups;
      if (ctx.opts.mode === "intervalos") groups = parseRanges(ctx.opts.ranges, total);
      else {
        const size = ctx.opts.mode === "cada" ? Math.max(1, +ctx.opts.every || 1) : 1;
        groups = [];
        for (let i = 0; i < total; i += size) groups.push(Array.from({ length: Math.min(size, total - i) }, (_, k) => i + k));
      }
      const results = [];
      for (const [k, g] of groups.entries()) {
        ctx.progress(`gerando o arquivo ${k + 1} de ${groups.length}…`);
        const label = g.length === 1 ? `pagina-${g[0] + 1}` : `paginas-${g[0] + 1}-${g[g.length - 1] + 1}`;
        results.push({ blob: await assemble([f.buffer], g.map((index) => ({ source: 0, index }))), filename: `${name}-${label}.pdf` });
      }
      return { ...(await bundle(results, `${name}-dividido.zip`)), info: `${results.length} arquivo(s) gerado(s)` };
    },
  },
  {
    id: "remover-paginas", cat: "organizar", icon: "trash", title: "Remover páginas",
    desc: "Clique nas páginas que você quer tirar do PDF.",
    accept: PDF, workspace: "pages", select: "remove", action: "Remover páginas",
    hint: "Clique nas páginas para marcar as que vão sair.",
    async run(ctx) {
      const keep = allPages(ctx).filter((p) => !p.selected);
      if (!keep.length) throw new Error("Você marcou todas as páginas: o PDF ficaria vazio.");
      const removed = ctx.pages.length - keep.length;
      if (!removed) throw new Error("Clique nas páginas que você quer remover.");
      const blob = await assemble(buffersOf(ctx), keep, { onProgress: ctx.progress });
      return { blob, filename: `${baseName(ctx.files[0].file.name)}-editado.pdf`, info: `${removed} página(s) removida(s), ${keep.length} restante(s)` };
    },
  },
  {
    id: "extrair-paginas", cat: "organizar", icon: "extract", title: "Extrair páginas",
    desc: "Escolha páginas e crie um PDF novo só com elas.",
    accept: PDF, workspace: "pages", select: "keep", action: "Extrair páginas",
    hint: "Clique nas páginas que você quer levar.",
    options: [
      { id: "separate", label: "Um PDF para cada página escolhida", type: "checkbox", default: false },
    ],
    async run(ctx) {
      const chosen = allPages(ctx).filter((p) => p.selected);
      if (!chosen.length) throw new Error("Clique nas páginas que você quer extrair.");
      const name = baseName(ctx.files[0].file.name);
      if (!ctx.opts.separate) {
        return { blob: await assemble(buffersOf(ctx), chosen), filename: `${name}-extraido.pdf`, info: `${chosen.length} página(s)` };
      }
      const results = [];
      for (const p of chosen) {
        ctx.progress(`gerando a página ${p.index + 1}…`);
        results.push({ blob: await assemble(buffersOf(ctx), [p]), filename: `${name}-pagina-${p.index + 1}.pdf` });
      }
      return { ...(await bundle(results, `${name}-paginas.zip`)), info: `${results.length} arquivo(s)` };
    },
  },
  {
    id: "organizar-pdf", cat: "organizar", icon: "grid", title: "Organizar PDF",
    desc: "Reordene, gire e apague páginas. Pode misturar vários PDFs.",
    accept: PDF, multiple: true, workspace: "pages", reorderPages: true, pageControls: true, action: "Salvar PDF",
    hint: "Arraste as páginas para mudar a ordem. Use ↻ para girar e ✕ para apagar.",
    async run(ctx) {
      const pages = allPages(ctx);
      if (!pages.length) throw new Error("Não sobrou nenhuma página.");
      const blob = await assemble(buffersOf(ctx), pages, { onProgress: ctx.progress });
      return { blob, filename: `${baseName(ctx.files[0].file.name)}-organizado.pdf`, info: `${pages.length} página(s)` };
    },
  },

  /* Otimizar ------------------------------------------------------------------------------------- */
  {
    id: "comprimir-pdf", cat: "otimizar", icon: "compress", title: "Comprimir PDF",
    desc: "Diminua o tamanho do PDF para enviar por e-mail ou WhatsApp.",
    accept: PDF, multiple: true, workspace: "files", action: "Comprimir PDF",
    options: [
      { id: "level", label: "Nível de compressão", type: "radio", default: "recomendada", choices: [
        ["baixa", "Leve: imagens em alta resolução (220 DPI), quase sem perda"],
        ["recomendada", "Recomendada: imagens em 150 DPI, ótimas na tela e na impressão comum"],
        ["extrema", "Máxima: imagens em 96 DPI, o menor arquivo que ainda lê bem"],
        ["paginas", "Último recurso: cada página vira uma imagem (o texto deixa de ser selecionável)"]] },
    ],
    note: "O texto, as fontes e os desenhos ficam intactos (dá para selecionar e pesquisar): só as imagens de dentro do PDF são reduzidas, e cópias repetidas são removidas.",
    async run(ctx) {
      const { compressPdfSmart } = await import("./pdfcompress.js");
      const results = [];
      let before = 0, after = 0, optimized = 0, duplicates = 0;
      for (const [i, f] of ctx.files.entries()) {
        const tag = ctx.files.length > 1 ? `(${i + 1}/${ctx.files.length}) ` : "";
        const onProgress = (m) => ctx.progress(tag + m);
        let blob;
        if (ctx.opts.level === "paginas") blob = await rasterizePdf(f.buffer, { onProgress });
        else {
          const out = await compressPdfSmart(f.buffer, ctx.opts.level, { onProgress });
          blob = out.blob; optimized += out.stats.optimized; duplicates += out.stats.duplicates;
        }
        if (blob.size >= f.file.size) blob = new Blob([f.buffer], { type: "application/pdf" }); // não ficou menor: mantém o original
        before += f.file.size; after += blob.size;
        results.push({ blob, filename: `${baseName(f.file.name)}-comprimido.pdf` });
      }
      const saved = Math.round((1 - after / before) * 100);
      const extra = [optimized && `${optimized} ${optimized === 1 ? "imagem otimizada" : "imagens otimizadas"}`,
        duplicates && `${duplicates} ${duplicates === 1 ? "cópia repetida removida" : "cópias repetidas removidas"}`].filter(Boolean).join(", ");
      const info = saved > 0
        ? `${formatSize(before)} → ${formatSize(after)} (${saved}% menor)${extra ? ` · ${extra}` : ""}`
        : "Este PDF já estava bem compactado: não deu para diminuir mais neste nível. Tente um nível mais forte.";
      return { ...(await bundle(results, "pdfs-comprimidos.zip")), info };
    },
  },
  {
    id: "ocr-pdf", cat: "otimizar", icon: "scan", title: "OCR: ler PDF escaneado",
    desc: "Transforme PDFs escaneados e fotos de documentos em texto editável.",
    accept: PDF + "," + IMAGES, multiple: true, workspace: "files", action: "Ler o texto",
    options: [
      { id: "out", label: "Salvar como", type: "select", default: "docxtexto", choices: [["docxtexto", "Word (.docx)"], ["md", "Markdown (.md)"], ["txt", "Texto (.txt)"]] },
    ],
    note: "O leitor de texto (OCR) tem cerca de 16 MB e só é baixado na primeira vez.",
    run: convertTo((o) => o.out, { ocr: true }),
  },

  /* Converter para PDF --------------------------------------------------------------------------- */
  officeTool({
    id: "word-para-pdf", icon: "word", title: "Word para PDF",
    desc: "Converta documentos Word, ODT e RTF em PDF, com o mesmo visual do original.",
    accept: WORD + ",.doc",
  }),
  officeTool({
    id: "powerpoint-para-pdf", icon: "slides", title: "PowerPoint para PDF",
    desc: "Transforme apresentações em PDF, um slide por página, como na tela.",
    accept: SLIDES + ",.ppt",
  }),
  officeTool({
    id: "excel-para-pdf", icon: "sheet", title: "Excel para PDF",
    desc: "Converta planilhas (XLSX, XLS, ODS, CSV) em PDF, com a formatação das células.",
    accept: SHEETS + ",.xls",
  }),
  {
    id: "jpg-para-pdf", cat: "para-pdf", icon: "image", title: "JPG para PDF",
    desc: "Junte fotos e imagens em um PDF, uma por página.",
    accept: IMAGES, multiple: true, workspace: "files", reorder: true, action: "Converter para PDF",
    hint: "Arraste as imagens para mudar a ordem.",
    options: [
      { id: "size", label: "Tamanho da página", type: "select", default: "a4", choices: [["a4", "A4"], ["carta", "Carta"], ["ajustar", "Do tamanho da imagem"]] },
      { id: "orientation", label: "Orientação", type: "select", default: "auto", choices: [["auto", "Automática"], ["retrato", "Retrato (em pé)"], ["paisagem", "Paisagem (deitada)"]], showIf: { size: ["a4", "carta"] } },
      { id: "margin", label: "Margem", type: "select", default: "20", choices: [["0", "Sem margem"], ["20", "Pequena"], ["50", "Grande"]] },
    ],
    async run(ctx) {
      const canvases = [];
      for (const f of ctx.files) canvases.push(f.canvas || (await loadImage(f.file)).canvas);
      const blob = await imagesToPdfDoc(canvases, ctx.opts, { onProgress: ctx.progress });
      const filename = ctx.files.length === 1 ? `${baseName(ctx.files[0].file.name)}.pdf` : "imagens.pdf";
      return { blob, filename, info: `${canvases.length} página(s)` };
    },
  },
  {
    id: "html-para-pdf", cat: "para-pdf", icon: "web", title: "HTML para PDF",
    desc: "Converta páginas web salvas (.html) em PDF.",
    accept: WEB, multiple: true, workspace: "files", action: "Converter para PDF", run: convertTo("pdf"),
  },
  {
    id: "markdown-para-pdf", cat: "para-pdf", icon: "md", title: "Markdown para PDF",
    desc: "Gere um PDF bonito a partir de arquivos .md ou .txt.",
    accept: TEXTS, multiple: true, workspace: "files", action: "Converter para PDF", run: convertTo("pdf"),
  },

  /* Converter de PDF ----------------------------------------------------------------------------- */
  {
    id: "pdf-para-word", cat: "de-pdf", icon: "word", title: "PDF para Word",
    desc: "Converta PDF em Word editável, com as mesmas fontes, cores, imagens, tabelas e posições.",
    accept: PDF, multiple: true, workspace: "files", action: "Converter para Word",
    options: [
      { id: "mode", label: "Como montar", type: "radio", default: "layout", choices: [
        ["layout", "Igual ao PDF: fontes, cores, imagens e tudo no mesmo lugar"],
        ["texto", "Só o texto, com títulos, listas e tabelas (mais simples de editar)"]] },
    ],
    async run(ctx) {
      if (ctx.opts.mode !== "layout") return convertTo("docxtexto", { ocr: true })(ctx);
      const results = [];
      const notes = [];
      for (const [i, f] of ctx.files.entries()) {
        const tag = ctx.files.length > 1 ? `(${i + 1}/${ctx.files.length}) ` : "";
        ctx.progress(`${tag}lendo ${f.file.name}…`);
        const r = await pdfToWordLayout(f.file, (m) => ctx.progress(tag + m));
        if (r.scanned) notes.push(`${f.file.name}: escaneado, lido com OCR`);
        results.push(r);
      }
      const out = await bundle(results, "convertidos-docx.zip");
      return notes.length ? { ...out, info: notes.join(" · ") } : out;
    },
  },
  {
    id: "pdf-para-excel", cat: "de-pdf", icon: "sheet", title: "PDF para Excel",
    desc: "Leve o PDF para uma planilha: tabelas viram células, e textos e imagens ficam no lugar.",
    accept: PDF, multiple: true, workspace: "files", action: "Converter para Excel",
    options: [
      { id: "mode", label: "O que levar", type: "radio", default: "layout", choices: [
        ["layout", "A página inteira: textos, tabelas e imagens nas mesmas posições"],
        ["tabelas", "Só as tabelas, uma aba para cada"]] },
    ],
    async run(ctx) {
      const results = [];
      for (const f of ctx.files) {
        ctx.progress(`lendo ${f.file.name}…`);
        if (ctx.opts.mode === "layout") {
          results.push(await pdfToExcelLayout(f.file, ctx.progress));
        } else {
          const { markdownTables } = await import("./writers/document.js");
          const item = await readFile(f.file, ctx.progress);
          if (!(await markdownTables(item.markdown)).length) throw new Error(`Não encontrei tabelas em "${f.file.name}". Tente a opção "A página inteira".`);
          results.push(await produce(item, "xlsxtabelas", ctx.progress));
        }
      }
      return bundle(results, "planilhas.zip");
    },
  },
  {
    id: "pdf-para-jpg", cat: "de-pdf", icon: "image", title: "PDF para JPG",
    desc: "Transforme cada página do PDF em uma imagem.",
    accept: PDF, workspace: "files", action: "Converter em imagens",
    options: [
      { id: "format", label: "Formato", type: "select", default: "jpg", choices: [["jpg", "JPG"], ["png", "PNG"]] },
      { id: "quality", label: "Resolução", type: "select", default: "2", choices: [["1", "Normal (72 dpi)"], ["2", "Alta (144 dpi)"], ["3", "Muito alta (216 dpi)"]] },
    ],
    async run(ctx) {
      const { pdfToImages } = await import("./readers/pdf.js");
      const f = ctx.files[0], name = baseName(f.file.name), ext = ctx.opts.format;
      const images = await pdfToImages(f.buffer.slice(0), { scale: +ctx.opts.quality, type: ext === "jpg" ? "image/jpeg" : "image/png", onProgress: ctx.progress });
      const results = images.map((blob, i) => ({ blob, filename: `${name}-pagina-${String(i + 1).padStart(2, "0")}.${ext}` }));
      return { ...(await bundle(results, `${name}-imagens.zip`)), info: `${images.length} imagem(ns)` };
    },
  },
  {
    id: "pdf-para-texto", cat: "de-pdf", icon: "text", title: "PDF para texto",
    desc: "Extraia só o texto do PDF, sem formatação.",
    accept: PDF, multiple: true, workspace: "files", action: "Extrair texto", run: convertTo("txt"),
  },

  /* Editar --------------------------------------------------------------------------------------- */
  {
    id: "girar-pdf", cat: "editar", icon: "rotate", title: "Girar PDF",
    desc: "Gire todas as páginas, ou só as que estão de lado.",
    accept: PDF, workspace: "pages", pageControls: "rotate", action: "Salvar PDF",
    hint: "Clique em ↻ numa página para girar só ela, ou use os botões para girar todas.",
    bulkRotate: true,
    async run(ctx) {
      const pages = allPages(ctx);
      const blob = await assemble(buffersOf(ctx), pages, { onProgress: ctx.progress });
      return { blob, filename: `${baseName(ctx.files[0].file.name)}-girado.pdf` };
    },
  },
  {
    id: "numerar-paginas", cat: "editar", icon: "number", title: "Numerar páginas",
    desc: "Coloque números de página no PDF, na posição que preferir.",
    accept: PDF, workspace: "files", action: "Numerar páginas",
    options: [
      { id: "position", label: "Posição", type: "select", default: "bottom-center", choices: [
        ["bottom-center", "Embaixo, no centro"], ["bottom-right", "Embaixo, à direita"], ["bottom-left", "Embaixo, à esquerda"],
        ["top-center", "Em cima, no centro"], ["top-right", "Em cima, à direita"], ["top-left", "Em cima, à esquerda"]] },
      { id: "format", label: "Texto", type: "select", default: "n", choices: [["n", "1"], ["n-de-t", "1 / 10"], ["pagina-n-de-t", "Página 1 de 10"]] },
      { id: "start", label: "Começar do número", type: "number", default: 1, min: 0 },
      { id: "size", label: "Tamanho da letra", type: "number", default: 11, min: 6, max: 40 },
      { id: "skipFirst", label: "Não numerar a primeira página (capa)", type: "checkbox", default: false },
    ],
    async run(ctx) {
      const f = ctx.files[0];
      const blob = await addPageNumbers(f.buffer, ctx.opts, { onProgress: ctx.progress });
      return { blob, filename: `${baseName(f.file.name)}-numerado.pdf` };
    },
  },
  {
    id: "marca-dagua", cat: "editar", icon: "stamp", title: "Marca d'água",
    desc: "Escreva um texto por cima das páginas, como CONFIDENCIAL ou RASCUNHO.",
    accept: PDF, workspace: "files", action: "Aplicar marca d'água",
    options: [
      { id: "text", label: "Texto", type: "text", default: "CONFIDENCIAL" },
      { id: "angle", label: "Inclinação", type: "select", default: "45", choices: [["45", "Diagonal"], ["0", "Horizontal"], ["90", "Vertical"]] },
      { id: "opacity", label: "Transparência", type: "range", default: 25, min: 5, max: 100, unit: "%" },
      { id: "color", label: "Cor", type: "color", default: "#7f011f" },
      { id: "size", label: "Tamanho da letra (0 = automático)", type: "number", default: 0, min: 0, max: 300 },
    ],
    async run(ctx) {
      const f = ctx.files[0];
      const blob = await addWatermark(f.buffer, ctx.opts, { onProgress: ctx.progress });
      return { blob, filename: `${baseName(f.file.name)}-marca-dagua.pdf` };
    },
  },

  /* Segurança ------------------------------------------------------------------------------------ */
  {
    id: "proteger-pdf", cat: "seguranca", icon: "lock", title: "Proteger PDF",
    desc: "Coloque senha no PDF e, se quiser, bloqueie impressão, cópia e edição.",
    accept: PDF, multiple: true, workspace: "files", action: "Proteger PDF",
    options: [
      { id: "password", label: "Senha para abrir", type: "password", default: "", placeholder: "a senha que vai ser pedida" },
      { id: "confirm", label: "Repita a senha", type: "password", default: "", placeholder: "digite de novo" },
      { id: "print", label: "Permitir imprimir", type: "checkbox", default: true },
      { id: "copy", label: "Permitir copiar o texto", type: "checkbox", default: true },
      { id: "edit", label: "Permitir editar (anotar, preencher, mudar páginas)", type: "checkbox", default: true },
    ],
    note: "Criptografia AES-256, a mais forte do padrão PDF. Guarde a senha: sem ela não há como abrir o arquivo. Os bloqueios de impressão, cópia e edição valem nos leitores de PDF que respeitam o padrão (Acrobat, navegadores, celulares).",
    async run(ctx) {
      const { password, confirm } = ctx.opts;
      const allow = { print: !!ctx.opts.print, copy: !!ctx.opts.copy, edit: !!ctx.opts.edit };
      const restricted = !allow.print || !allow.copy || !allow.edit;
      if (!password && !restricted) throw new Error("Digite uma senha (ou desmarque algo para bloquear).");
      if (password !== confirm) throw new Error("As duas senhas não são iguais. Digite de novo.");
      const { protectPdf } = await import("./pdfsecurity.js");
      const results = [];
      for (const [i, f] of ctx.files.entries()) {
        ctx.progress(`${ctx.files.length > 1 ? `(${i + 1}/${ctx.files.length}) ` : ""}protegendo ${f.file.name}…`);
        try {
          results.push({ blob: await protectPdf(f.buffer, { password, allow }), filename: `${baseName(f.file.name)}-protegido.pdf` });
        } catch (err) { throw new Error(`${f.file.name}: ${err.message}`); }
      }
      const blocked = [!allow.print && "impressão", !allow.copy && "cópia", !allow.edit && "edição"].filter(Boolean);
      const info = [password ? "pede senha para abrir" : "abre sem senha", blocked.length && `bloqueado: ${blocked.join(", ")}`].filter(Boolean).join(" · ");
      return { ...(await bundle(results, "pdfs-protegidos.zip")), info };
    },
  },
  {
    id: "desbloquear-pdf", cat: "seguranca", icon: "unlock", title: "Desbloquear PDF",
    desc: "Tire a senha e os bloqueios de impressão, cópia e edição de um PDF seu.",
    accept: PDF, multiple: true, workspace: "files", action: "Desbloquear PDF", acceptsLocked: true,
    options: [
      { id: "password", label: "Senha do PDF (só se ele pedir senha para abrir)", type: "password", default: "", placeholder: "deixe vazio se ele abre sem senha" },
    ],
    note: "PDFs que só bloqueiam impressão, cópia ou edição são desbloqueados sem senha. Para os que pedem senha para abrir, é preciso saber a senha.",
    async run(ctx) {
      const { unlockPdf } = await import("./pdfsecurity.js");
      const results = [];
      const plain = [];
      for (const [i, f] of ctx.files.entries()) {
        ctx.progress(`${ctx.files.length > 1 ? `(${i + 1}/${ctx.files.length}) ` : ""}desbloqueando ${f.file.name}…`);
        let r;
        try { r = await unlockPdf(f.buffer, ctx.opts.password || ""); } catch (err) { throw new Error(`${f.file.name}: ${err.message}`); }
        if (!r.blob) { plain.push(f.file.name); continue; }
        results.push({ blob: r.blob, filename: `${baseName(f.file.name)}-desbloqueado.pdf` });
      }
      if (!results.length) throw new Error(plain.length === 1 ? `"${plain[0]}" não tem senha nem bloqueios: não há o que desbloquear.` : "Nenhum destes PDFs tem senha ou bloqueios: não há o que desbloquear.");
      const out = await bundle(results, "pdfs-desbloqueados.zip");
      return plain.length ? { ...out, info: `sem proteção (ficaram de fora): ${plain.join(", ")}` } : { ...out, info: "senha e bloqueios removidos" };
    },
  },

  /* Markdown ------------------------------------------------------------------------------------- */
  {
    id: "para-markdown", cat: "markdown", icon: "md", title: "Qualquer arquivo para Markdown",
    desc: "PDF, Word, PowerPoint, Excel, HTML e mais em Markdown (.md) limpo.",
    accept: DOCS, multiple: true, workspace: "files", action: "Converter para Markdown", run: convertTo("md"),
  },
  {
    id: "markdown-para-word", cat: "markdown", icon: "word", title: "Markdown para Word",
    desc: "Transforme arquivos .md em documentos Word formatados.",
    accept: TEXTS, multiple: true, workspace: "files", action: "Converter para Word", run: convertTo("docx"),
  },
  {
    id: "markdown-para-html", cat: "markdown", icon: "web", title: "Markdown para HTML",
    desc: "Gere uma página web pronta a partir de um .md.",
    accept: TEXTS, multiple: true, workspace: "files", action: "Converter para HTML", run: convertTo("html"),
  },
  {
    id: "converter", cat: "markdown", icon: "convert", title: "Conversor universal",
    desc: "Qualquer arquivo para qualquer formato, com prévia e edição do texto.",
    custom: "converter",
  },

  /* Imagens -------------------------------------------------------------------------------------- */
  {
    id: "converter-imagem", cat: "imagens", icon: "image", title: "Converter imagem",
    desc: "Converta entre JPG, PNG e WebP.",
    accept: IMAGES, multiple: true, workspace: "files", action: "Converter imagens",
    options: [
      { id: "format", label: "Converter para", type: "select", default: "jpg", choices: [["jpg", "JPG"], ["png", "PNG"], ["webp", "WebP"]] },
    ],
    async run(ctx) {
      const ext = ctx.opts.format, type = ext === "jpg" ? "image/jpeg" : `image/${ext}`;
      const results = [];
      for (const f of ctx.files) results.push({ blob: await canvasToBlob(f.canvas, type, 0.92), filename: `${baseName(f.file.name)}.${ext}` });
      return bundle(results, `imagens-${ext}.zip`);
    },
  },
  {
    id: "comprimir-imagem", cat: "imagens", icon: "compress", title: "Comprimir imagem",
    desc: "Diminua o tamanho de fotos mantendo uma boa qualidade.",
    accept: IMAGES, multiple: true, workspace: "files", action: "Comprimir imagens",
    options: [
      { id: "quality", label: "Qualidade", type: "range", default: 70, min: 20, max: 95, unit: "%" },
      { id: "maxSide", label: "Lado maior no máximo", type: "select", default: "1920", choices: [["0", "Manter o tamanho"], ["2560", "2560 px"], ["1920", "1920 px (Full HD)"], ["1280", "1280 px"], ["800", "800 px"]] },
    ],
    async run(ctx) {
      const results = [];
      let before = 0, after = 0;
      for (const f of ctx.files) {
        const canvas = resizeCanvas(f.canvas, +ctx.opts.maxSide);
        let blob = await canvasToBlob(canvas, "image/jpeg", +ctx.opts.quality / 100);
        let ext = "jpg";
        if (blob.size >= f.file.size) { blob = f.file; ext = f.file.name.split(".").pop(); }
        before += f.file.size; after += blob.size;
        results.push({ blob, filename: `${baseName(f.file.name)}-comprimida.${ext}` });
      }
      const saved = Math.round((1 - after / before) * 100);
      return { ...(await bundle(results, "imagens-comprimidas.zip")), info: saved > 0 ? `${formatSize(before)} → ${formatSize(after)} (${saved}% menor)` : "As imagens já estavam bem compactadas." };
    },
  },
  {
    id: "redimensionar-imagem", cat: "imagens", icon: "resize", title: "Redimensionar imagem",
    desc: "Mude a largura e a altura das imagens, em pixels ou porcentagem.",
    accept: IMAGES, multiple: true, workspace: "files", action: "Redimensionar",
    options: [
      { id: "mode", label: "Como", type: "radio", default: "percent", choices: [["percent", "Porcentagem"], ["width", "Largura em pixels"]] },
      { id: "percent", label: "Tamanho", type: "range", default: 50, min: 5, max: 200, unit: "%", showIf: { mode: "percent" } },
      { id: "width", label: "Largura (a altura acompanha)", type: "number", default: 1200, min: 1, showIf: { mode: "width" } },
    ],
    async run(ctx) {
      const results = [];
      for (const f of ctx.files) {
        const c = f.canvas;
        const k = ctx.opts.mode === "width" ? (+ctx.opts.width || c.width) / c.width : (+ctx.opts.percent || 100) / 100;
        const out = document.createElement("canvas");
        out.width = Math.max(1, Math.round(c.width * k)); out.height = Math.max(1, Math.round(c.height * k));
        const g = out.getContext("2d"); g.imageSmoothingQuality = "high"; g.drawImage(c, 0, 0, out.width, out.height);
        const ext = /\.png$/i.test(f.file.name) ? "png" : "jpg";
        results.push({ blob: await canvasToBlob(out, ext === "png" ? "image/png" : "image/jpeg", 0.92), filename: `${baseName(f.file.name)}-${out.width}x${out.height}.${ext}` });
      }
      return bundle(results, "imagens-redimensionadas.zip");
    },
  },
];

function resizeCanvas(canvas, maxSide) {
  const side = Math.max(canvas.width, canvas.height);
  if (!maxSide || side <= maxSide) return canvas;
  const k = maxSide / side;
  const out = document.createElement("canvas");
  out.width = Math.round(canvas.width * k); out.height = Math.round(canvas.height * k);
  const g = out.getContext("2d"); g.imageSmoothingQuality = "high"; g.drawImage(canvas, 0, 0, out.width, out.height);
  return out;
}

export const toolById = (id) => TOOLS.find((t) => t.id === id);

/** Sugestões de próximos passos na tela de "pronto" (só as que aceitam o arquivo gerado). */
const NEXT = ["comprimir-pdf", "numerar-paginas", "marca-dagua", "juntar-pdf", "pdf-para-word", "para-markdown",
  "jpg-para-pdf", "comprimir-imagem", "redimensionar-imagem", "converter-imagem", "markdown-para-pdf", "markdown-para-word"];
export function nextTools(tool, filename) {
  const ext = "." + filename.split(".").pop().toLowerCase();
  return NEXT.filter((id) => id !== tool.id).map(toolById).filter((t) => t.accept.split(",").includes(ext)).slice(0, 4);
}
