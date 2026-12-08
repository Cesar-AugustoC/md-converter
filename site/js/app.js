// Interface: arrastar arquivos, mostrar prévia, copiar e baixar.

import { convertFile, EXTENSIONS, NEEDS_DESKTOP } from "./convert.js";
import { makeZip } from "./zip.js";

const $ = (sel, el = document) => el.querySelector(sel);
const drop = $("#drop"), picker = $("#picker"), results = $("#results");
const items = []; // { name, markdown, card, ok }

picker.accept = [...EXTENSIONS, ...NEEDS_DESKTOP].join(",");

const PREVIEW_CSS = `<style>
  body{font:15px/1.6 system-ui,sans-serif;color:#302a2a;background:#fffaf0;margin:16px 20px;max-width:760px}
  a{color:#7f011f}h1,h2,h3,h4{color:#7f011f}
  table{border-collapse:collapse}td,th{border:1px solid #e2d5b3;padding:4px 8px}th{background:#f5ebd0}
  code,pre{background:#f5ebd0;border-radius:4px}pre{padding:10px;overflow:auto}
  h1,h2,h3{line-height:1.25}</style>`;

function addFiles(fileList) {
  for (const file of fileList) convert(file);
  picker.value = "";
}

async function convert(file) {
  const card = $("#card-tpl").content.firstElementChild.cloneNode(true);
  $(".name", card).textContent = file.name;
  results.prepend(card);
  const item = { name: file.name.replace(/\.[^.]+$/, "") + ".md", markdown: "", card, ok: false };
  items.push(item);
  refreshToolbar();

  const status = $(".status", card);
  try {
    const markdown = await convertFile(file);
    Object.assign(item, { markdown, ok: true });
    status.className = "status ok"; status.textContent = "✓ convertido";
    $(".actions", card).hidden = false; $(".body", card).hidden = false;
    $("textarea", card).value = markdown;
    renderPreview(card, markdown);
  } catch (err) {
    console.warn(err);
    status.className = "status err"; status.textContent = "erro";
    const p = $(".error-msg", card);
    p.textContent = err?.message || "Não foi possível converter este arquivo.";
    p.hidden = false;
    $(".actions", card).hidden = false;
    card.querySelectorAll('[data-act="copy"],[data-act="download"]').forEach((b) => (b.hidden = true));
  }
  refreshToolbar();
}

function renderPreview(card, markdown) {
  // iframe com sandbox: o HTML da prévia não consegue rodar scripts
  $("iframe", card).srcdoc = PREVIEW_CSS + marked.parse(markdown);
}

function download(name, blob) {
  const url = URL.createObjectURL(blob);
  Object.assign(document.createElement("a"), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function refreshToolbar() {
  const done = items.filter((i) => i.ok).length;
  $("#toolbar").hidden = items.length === 0;
  $("#count").textContent = `${items.length} arquivo(s) · ${done} convertido(s)`;
  $("#zip").disabled = done < 2;
}

results.addEventListener("click", (ev) => {
  const btn = ev.target.closest("button"); if (!btn) return;
  const card = btn.closest(".card"); const item = items.find((i) => i.card === card);
  if (btn.dataset.tab) {
    card.querySelectorAll("[data-tab]").forEach((b) => b.setAttribute("aria-selected", b === btn));
    card.querySelectorAll(".view").forEach((v) => v.classList.toggle("active", v.dataset.view === btn.dataset.tab));
    if (btn.dataset.tab === "preview") renderPreview(card, item.markdown);
  } else if (btn.dataset.act === "copy") {
    navigator.clipboard.writeText(item.markdown).then(() => {
      btn.textContent = "Copiado!"; setTimeout(() => (btn.textContent = "Copiar"), 1500);
    });
  } else if (btn.dataset.act === "download") {
    download(item.name, new Blob([item.markdown], { type: "text/markdown;charset=utf-8" }));
  } else if (btn.dataset.act === "remove") {
    items.splice(items.indexOf(item), 1); card.remove(); refreshToolbar();
  }
});

// edições feitas na aba "Markdown" valem para copiar/baixar e para a prévia
results.addEventListener("input", (ev) => {
  if (ev.target.tagName !== "TEXTAREA") return;
  items.find((i) => i.card === ev.target.closest(".card")).markdown = ev.target.value;
});

$("#clear").onclick = () => { items.splice(0).forEach((i) => i.card.remove()); refreshToolbar(); };
$("#zip").onclick = () =>
  download("markdown.zip", makeZip(items.filter((i) => i.ok).map((i) => ({ name: i.name, text: i.markdown }))));

picker.addEventListener("change", () => addFiles(picker.files));
["dragenter", "dragover"].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.add("over"); }));
["dragleave", "drop"].forEach((t) => drop.addEventListener(t, (e) => { e.preventDefault(); drop.classList.remove("over"); }));
drop.addEventListener("drop", (e) => addFiles(e.dataTransfer.files));
// soltar fora da área não deve abrir o arquivo no navegador
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => e.preventDefault());
