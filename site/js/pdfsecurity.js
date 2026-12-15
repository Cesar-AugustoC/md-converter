// Proteger e desbloquear PDF com o qpdf (o mesmo programa de código aberto usado por muitos
// serviços profissionais), compilado para WebAssembly. O arquivo não sai do computador.
//
// Proteger: criptografia AES-256 (a mais forte do padrão PDF), com senha para abrir e, se pedido,
// bloqueio de impressão, cópia e edição. Desbloquear: tira a senha (é preciso saber qual é) e os
// bloqueios, gerando uma cópia comum do PDF.

const BASE = new URL("../vendor/qpdf/", import.meta.url);

let lib = null; // Promise<{ factory, wasmUrl }>

function loadQpdf() {
  lib ??= (async () => {
    const [code, wasm] = await Promise.all([
      fetch(new URL("qpdf.js", BASE)).then((r) => { if (!r.ok) throw new Error(r.status); return r.text(); }),
      fetch(new URL("qpdf.wasm", BASE)).then((r) => { if (!r.ok) throw new Error(r.status); return r.arrayBuffer(); }),
    ]);
    // o script do qpdf cria uma variável "Module": roda isolado, sem sujar o escopo global
    const factory = new Function("module", "exports", "define", `${code}\nreturn Module;`)();
    // esta versão não aceita o wasm já baixado: recebe o endereço dele (um blob, sem baixar de novo)
    return { factory, wasmUrl: URL.createObjectURL(new Blob([wasm], { type: "application/wasm" })) };
  })().catch((err) => {
    lib = null;
    throw new Error(`Não foi possível carregar o qpdf (${err.message}). Verifique a internet e tente de novo.`);
  });
  return lib;
}

/** Roda o qpdf com `args` sobre o PDF (gravado como /in.pdf). Devolve { code, log, output }. */
async function qpdf(args, bytes) {
  const { factory, wasmUrl } = await loadQpdf();
  const log = [];
  const q = await factory({ noInitialRun: true, locateFile: () => wasmUrl, print: (t) => log.push(t), printErr: (t) => log.push(t) });
  q.FS.writeFile("/in.pdf", new Uint8Array(bytes));
  let code;
  try { code = q.callMain(args); } catch (err) { code = err?.status ?? 2; if (err?.status === undefined) log.push(String(err?.message || err)); }
  let output = null;
  try { output = q.FS.readFile("/out.pdf"); } catch { /* não gerou */ }
  return { code, log: log.join("\n"), output };
}

/** O arquivo tem um dicionário /Encrypt? (para separar "pede senha" de "arquivo estragado") */
function hasEncrypt(bytes) {
  const text = new TextDecoder("latin1").decode(new Uint8Array(bytes));
  return text.includes("/Encrypt");
}

/**
 * Como o PDF está protegido: "nenhuma" (comum), "bloqueios" (abre sem senha, mas bloqueia
 * impressão/cópia/edição) ou "senha" (pede senha para abrir). O qpdf escreve as mensagens de erro
 * direto no console, então a decisão é pelos códigos de saída (0 = deu certo, 2 = erro).
 */
export async function pdfProtection(bytes) {
  const open = await qpdf(["--decrypt", "/in.pdf", "/out.pdf"], bytes);
  if (open.code === 2) {
    if (hasEncrypt(bytes)) return "senha";
    throw new Error("Este arquivo não parece ser um PDF válido.");
  }
  const enc = await qpdf(["--is-encrypted", "/in.pdf"], bytes);
  return enc.code === 0 ? "bloqueios" : "nenhuma";
}

/** Gera uma senha de dono aleatória (os bloqueios só valem se ninguém souber essa senha). */
function randomSecret() {
  const a = new Uint8Array(24);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Protege com AES-256. `password` é a senha para abrir (pode ser vazia, se só quiser bloquear).
 * `allow` = { print, copy, edit }: o que continua permitido.
 */
export async function protectPdf(bytes, { password = "", allow = { print: true, copy: true, edit: true } } = {}) {
  const state = await pdfProtection(bytes);
  if (state !== "nenhuma") throw new Error("Este PDF já está protegido. Desbloqueie primeiro (ferramenta \"Desbloquear PDF\") e proteja de novo.");
  const restrict = [
    `--print=${allow.print ? "full" : "none"}`,
    `--extract=${allow.copy ? "y" : "n"}`,
    `--modify=${allow.edit ? "all" : "none"}`,
    `--annotate=${allow.edit ? "y" : "n"}`,
    `--form=${allow.edit ? "y" : "n"}`,
    `--assemble=${allow.edit ? "y" : "n"}`,
  ];
  const r = await qpdf(["--encrypt", password, randomSecret(), "256", ...restrict, "--", "/in.pdf", "/out.pdf"], bytes);
  if (!r.output || r.code === 2) throw new Error(`O qpdf não conseguiu proteger o PDF${r.log.trim() ? ` (${r.log.trim()})` : ""}.`);
  return new Blob([r.output], { type: "application/pdf" });
}

/**
 * Tira a senha e os bloqueios. Para PDF que pede senha para abrir, `password` precisa estar certa.
 * Devolve { blob, state } com o tipo de proteção que havia.
 */
export async function unlockPdf(bytes, password = "") {
  const state = await pdfProtection(bytes);
  if (state === "nenhuma") return { blob: null, state };
  if (state === "senha" && !password) throw Object.assign(new Error("Este PDF pede senha para abrir. Digite a senha no campo “Senha do PDF” e tente de novo."), { needsPassword: true });
  // só os PDFs que pedem senha recebem a senha (nos outros, uma senha a mais faz o qpdf recusar)
  const r = await qpdf(["--decrypt", ...(state === "senha" ? [`--password=${password}`] : []), "/in.pdf", "/out.pdf"], bytes);
  if (state === "senha" && r.code === 2) throw Object.assign(new Error("Senha incorreta. Confira maiúsculas e minúsculas e tente de novo."), { needsPassword: true });
  if (!r.output || r.code === 2) throw new Error(`O qpdf não conseguiu desbloquear o PDF${r.log.trim() ? ` (${r.log.trim()})` : ""}.`);
  return { blob: new Blob([r.output], { type: "application/pdf" }), state };
}
