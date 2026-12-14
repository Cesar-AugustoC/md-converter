// Conversor universal (tela #/converter): receber arquivos, mostrar prévia, escolher o formato e baixar.

import { ACCEPT, OUTPUTS, ensureText, needsText, outputsFor, produce, readFile } from "./formats.js";
import { DOCUMENT_CSS, markdownToHtmlBody } from "./writers/document.js";
import { makeZip } from "./zip.js";

const $ = (sel, el = document) => el.querySelector(sel);
const drop = $("#drop"), picker = $("#picker"), results = $("#results"), allFormat = $("#all-format");
const entries = []; // { card, item, outputs, busy }

picker.accept = ACCEPT + ",*/*";
for (const [id, o] of Object.entries(OUTPUTS)) allFormat.append(new Option(o.label, id));

/* Utilidades -------------------------------------------------------------------------------- */

function toast(msg) {
  const el = $("#conv-toast");
  el.textContent = msg; el.hidden = !msg;
  clearTimeout(toast.t);
  if (msg) toast.t = setTimeout(() => (el.hidden = true), 7000);
}

function download(filename, blob) {
  const url = URL.createObjectURL(blob);
  Object.assign(document.createElement("a"), { href: url, download: filename }).click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function setStatus(entry, text, kind = "busy") {
  const st = $(".status", entry.card);
  st.className = "status" + (kind === "ok" ? " ok" : kind === "err" ? " err" : "");
  st.innerHTML = kind === "busy" ? '<span class="spinner"></span><span class="status-text"></span>' : '<span class="status-text"></span>';
  $(".status-text", st).textContent = text;
}

function showError(entry, err) {
  console.warn(err);
  setStatus(entry, "erro", "err");
  const p = $(".error-msg", entry.card);
  p.textContent = err?.message || String(err);
  p.hidden = false;
}

function showTab(card, tab) {
  card.querySelectorAll("[data-tab]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tab === tab)));
  card.querySelectorAll(".view").forEach((v) => v.classList.toggle("active", v.dataset.view === tab));
}

const PREVIEW_CSS = `<style>${DOCUMENT_CSS} body{margin:16px 20px;font-size:15px;background:#fffaf0;color:#302a2a} h1,h2,h3,h4{color:#7f011f}</style>`;

async function renderText(entry) {
  const { card, item } = entry;
  const hasText = item.kind !== "image" || item.ocrDone;
  $('[data-tab="preview"]', card).hidden = !hasText;
  $('[data-tab="source"]', card).hidden = !hasText;
  $('[data-act="copy"]', card).hidden = !hasText;
  if (!hasText) return;
  $("textarea", card).value = item.markdown;
  $("iframe", card).srcdoc = PREVIEW_CSS + await markdownToHtmlBody(item.markdown);
}

function renderNotes(entry) {
  const p = $(".notes", entry.card);
  p.textContent = entry.item.notes.join(" · ");
  p.hidden = !entry.item.notes.length;
}

function refreshToolbar() {
  const ready = entries.filter((e) => e.item).length;
  $("#toolbar").hidden = entries.length === 0;
  $("#count").textContent = `${entries.length} arquivo(s) · ${ready} pronto(s)`;
  $("#zip").disabled = ready === 0;
}

/* Fluxo de cada arquivo --------------------------------------------------------------------- */

function addFiles(fileList) {
  const files = Array.from(fileList || []);
  if (!files.length) {
    toast("Nenhum arquivo recebido. Se você arrastou de um site, e-mail ou WhatsApp, salve o arquivo no computador e arraste de lá (ou clique para escolher).");
    return;
  }
  toast("");
  for (const file of files) addFile(file);
  picker.value = "";
}

async function addFile(file) {
  const card = $("#card-tpl").content.firstElementChild.cloneNode(true);
  $(".name", card).textContent = file.name;
  results.prepend(card);
  const entry = { card, item: null, outputs: [] };
  entries.push(entry);
  refreshToolbar();

  try {
    const item = await readFile(file, (msg) => setStatus(entry, msg));
    entry.item = item;
    entry.outputs = await outputsFor(item);

    const badge = $(".badge", card);
    badge.textContent = item.label; badge.hidden = false;
    const select = $(".format", card);
    for (const o of entry.outputs) {
      const ocr = needsText(item, o.id) ? " · texto da imagem (OCR)" : "";
      select.append(new Option(o.label + ocr, o.id));
    }
    if (allFormat.value && entry.outputs.some((o) => o.id === allFormat.value)) select.value = allFormat.value;

    if (item.kind === "image") {
      const img = $(".image-view img", card);
      img.src = item.canvas.toDataURL("image/png");
      $('[data-tab="image"]', card).hidden = false;
    }
    $(".card-controls", card).hidden = false;
    $(".body", card).hidden = false;
    renderNotes(entry);
    await renderText(entry);
    showTab(card, item.kind === "image" ? "image" : "preview");
    setStatus(entry, "✓ pronto", "ok");
    if (needsText(item, select.value)) await runOcr(entry);
  } catch (err) {
    showError(entry, err);
    $(".card-controls", card).hidden = false;
    $('[data-act="download"]', card).hidden = true;
    $('[data-act="copy"]', card).hidden = true;
    $(".format", card).closest("label").hidden = true;
  }
  refreshToolbar();
}

async function runOcr(entry) {
  if (entry.item.ocrDone) return;
  entry.busy = true;
  try {
    await ensureText(entry.item, (msg) => setStatus(entry, msg));
    renderNotes(entry);
    await renderText(entry);
    showTab(entry.card, "preview");
    setStatus(entry, "✓ pronto", "ok");
  } catch (err) {
    showError(entry, err);
  } finally {
    entry.busy = false;
  }
}

async function downloadEntry(entry, button) {
  const out = $(".format", entry.card).value;
  if (button) button.disabled = true;
  try {
    const { blob, filename } = await produce(entry.item, out, (msg) => setStatus(entry, msg));
    if (needsText(entry.item, out)) { renderNotes(entry); await renderText(entry); }
    setStatus(entry, "✓ pronto", "ok");
    download(filename, blob);
  } catch (err) {
    showError(entry, err);
  } finally {
    if (button) button.disabled = false;
  }
}

/* Eventos ----------------------------------------------------------------------------------- */

results.addEventListener("click", async (ev) => {
  const btn = ev.target.closest("button"); if (!btn) return;
  const card = btn.closest(".card"); const entry = entries.find((e) => e.card === card);
  if (!entry) return;
  if (btn.dataset.tab) {
    showTab(card, btn.dataset.tab);
    if (btn.dataset.tab === "preview" && entry.item) await renderText(entry);
  } else if (btn.dataset.act === "copy") {
    await navigator.clipboard.writeText(entry.item.markdown);
    btn.textContent = "Copiado!"; setTimeout(() => (btn.textContent = "Copiar Markdown"), 1500);
  } else if (btn.dataset.act === "download") {
    await downloadEntry(entry, btn);
  } else if (btn.dataset.act === "remove") {
    entries.splice(entries.indexOf(entry), 1); card.remove(); refreshToolbar();
  }
});

results.addEventListener("change", (ev) => {
  if (!ev.target.classList.contains("format")) return;
  const entry = entries.find((e) => e.card === ev.target.closest(".card"));
  if (entry?.item && needsText(entry.item, ev.target.value)) runOcr(entry);
});

// edições na aba "Markdown" valem para todos os formatos de saída
results.addEventListener("input", (ev) => {
  if (ev.target.tagName !== "TEXTAREA") return;
  const entry = entries.find((e) => e.card === ev.target.closest(".card"));
  if (entry?.item) entry.item.markdown = ev.target.value;
});

allFormat.addEventListener("change", () => {
  for (const e of entries) {
    if (!e.item || !e.outputs.some((o) => o.id === allFormat.value)) continue;
    $(".format", e.card).value = allFormat.value;
    if (needsText(e.item, allFormat.value)) runOcr(e);
  }
});

$("#clear").onclick = () => { entries.splice(0).forEach((e) => e.card.remove()); refreshToolbar(); };

$("#zip").onclick = async () => {
  const btn = $("#zip");
  btn.disabled = true;
  try {
    const files = [];
    for (const entry of entries.filter((e) => e.item)) {
      try {
        const { blob, filename } = await produce(entry.item, $(".format", entry.card).value, (msg) => setStatus(entry, msg));
        files.push({ name: filename, data: new Uint8Array(await blob.arrayBuffer()) });
        setStatus(entry, "✓ pronto", "ok");
      } catch (err) { showError(entry, err); }
    }
    if (files.length) download("convertidos.zip", makeZip(files));
  } finally {
    btn.disabled = false;
  }
};

picker.addEventListener("change", () => addFiles(picker.files));
["dragenter", "dragover"].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add("over"); }));
["dragleave", "drop"].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.remove("over"); }));
drop.addEventListener("drop", (e) => addFiles(e.dataTransfer.files));
// soltar fora da área também funciona (e não abre o arquivo no navegador)
const active = () => !document.getElementById("view-converter").hidden;
window.addEventListener("drop", (e) => { if (active() && !drop.contains(e.target)) addFiles(e.dataTransfer.files); });

// colar (Ctrl+V): arquivos, imagens copiadas, trechos de páginas web ou texto
document.addEventListener("paste", (e) => {
  if (!active()) return;
  if (e.target.closest?.("textarea, input")) return;
  const data = e.clipboardData;
  if (!data) return;
  if (data.files.length) { e.preventDefault(); addFiles(data.files); return; }
  const html = data.getData("text/html"), text = data.getData("text/plain");
  if (html) { e.preventDefault(); addFiles([new File([html], "colado.html", { type: "text/html" })]); }
  else if (text) { e.preventDefault(); addFiles([new File([text], "colado.txt", { type: "text/plain" })]); }
});

