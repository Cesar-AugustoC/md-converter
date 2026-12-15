"""DOCX -> HTML (mammoth) -> Markdown (markdownify), como no site.

O mammoth entende os estilos do Word (Título 1, listas, negrito, tabelas...). Muitos documentos,
porém, são formatados "na mão": título feito com fonte 18 em negrito, código com Consolas... em
vez de usar os estilos. Antes de converter, olhamos as fontes e tamanhos de cada parágrafo e
marcamos esses casos com estilos próprios (Md*), que o mapa de estilos converte.
"""

from __future__ import annotations

import io
import re
import zipfile
from pathlib import Path

import mammoth

from .html import html_to_markdown

STYLE_MAP = """
p[style-name='Title'] => h1:fresh
p[style-name='Subtitle'] => p > em:fresh
p[style-name='Quote'] => blockquote > p:fresh
p[style-name='Intense Quote'] => blockquote > p:fresh
p[style-name='Code'] => pre:separator('\\n')
p[style-name='HTML Preformatted'] => pre:separator('\\n')
p[style-name='Source Code'] => pre:separator('\\n')
p[style-name='MdCode'] => pre:separator('\\n')
p[style-name='MdH1'] => h1:fresh
p[style-name='MdH2'] => h2:fresh
p[style-name='MdH3'] => h3:fresh
p[style-name='MdH4'] => h4:fresh
r[style-name='MdCodeChar'] => code
r[style-name='HTML Code'] => code
r[style-name='Source Code Char'] => code
r[style-name='Verbatim Char'] => code
strike => del
"""

W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
MONO_FONTS = re.compile(r"mono|courier|consol|menlo|inconsolata|source code|fira code|lucida console|cascadia|jetbrains", re.I)


def _w(tag: str) -> str:
    return f"{{{W}}}{tag}"


def _val(el, default=None):
    return el.get(_w("val"), default) if el is not None else default


def mark_formatting(data: bytes) -> tuple[bytes, int]:
    """Devolve o .docx com os títulos e códigos "feitos à mão" marcados, e quantos trechos mudaram."""
    from lxml import etree

    zin = zipfile.ZipFile(io.BytesIO(data))
    names = zin.namelist()
    if "word/document.xml" not in names:
        return data, 0
    doc = etree.fromstring(zin.read("word/document.xml"))
    styles = etree.fromstring(zin.read("word/styles.xml")) if "word/styles.xml" in names else None

    # tamanho padrão do texto (em meios-pontos) e estilos de parágrafo que já são título/código/lista
    default_size = 22  # 11 pt
    special: set[str] = set()
    if styles is not None:
        sz = styles.find(f"{_w('docDefaults')}//{_w('sz')}")
        default_size = int(_val(sz, default_size) or default_size)
        for st in styles.iter(_w("style")):
            name = (_val(st.find(_w("name")), "") or "").lower()
            if re.search(r"heading|title|subtitle|toc|caption|list|quote|code|preformatted", name):
                special.add(st.get(_w("styleId")))
            if st.get(_w("type")) == "paragraph" and st.get(_w("default")) == "1":
                sz = st.find(f".//{_w('sz')}")
                if sz is not None:
                    default_size = int(_val(sz) or default_size)

    def run_info(r) -> dict:
        rpr = r.find(_w("rPr"))
        fonts = (rpr if rpr is not None else r).find(_w("rFonts"))
        font = " ".join(v for v in (fonts.get(_w(k)) for k in ("ascii", "hAnsi", "cs")) if v) if fonts is not None else ""
        b = rpr.find(_w("b")) if rpr is not None else None
        sz = rpr.find(_w("sz")) if rpr is not None else None
        return {
            "text": "".join(t.text or "" for t in r.iter(_w("t"))),
            "size": int(_val(sz)) if sz is not None and (_val(sz) or "").isdigit() else None,
            "bold": b is not None and not re.match(r"^(0|false)$", _val(b, "") or ""),
            "mono": bool(MONO_FONTS.search(font)),
            "rpr": rpr,
        }

    paragraphs = []
    for p in doc.iter(_w("p")):
        if any(a.tag == _w("tc") for a in p.iterancestors()):
            continue
        ppr = p.find(_w("pPr"))
        if ppr is not None and ppr.find(_w("numPr")) is not None:
            continue  # item de lista
        runs = [i for i in map(run_info, p.iter(_w("r"))) if i["text"].strip()]
        if runs:
            paragraphs.append({"p": p, "ppr": ppr, "style": _val(ppr.find(_w("pStyle"))) if ppr is not None else None,
                               "runs": runs, "text": "".join(r["text"] for r in runs)})

    # tamanho do texto normal = o mais usado (por quantidade de letras)
    count: dict[int, int] = {}
    for para in paragraphs:
        for r in para["runs"]:
            s = r["size"] or default_size
            count[s] = count.get(s, 0) + len(r["text"])
    body = max(count.items(), key=lambda kv: kv[1])[0] if count else default_size

    def set_run_style(rpr, style_id: str) -> None:
        if rpr is None:
            return
        rs = rpr.find(_w("rStyle"))
        if rs is None:
            rs = etree.Element(_w("rStyle"))
            rpr.insert(0, rs)
        rs.set(_w("val"), style_id)

    candidates = []
    changed = 0
    for para in paragraphs:
        if para["style"] and para["style"] in special:
            continue
        size = max(r["size"] or default_size for r in para["runs"])
        text = para["text"].strip()
        short = len(text) <= 120 and not re.search(r"[.,;:]$", text)
        if all(r["mono"] for r in para["runs"]):
            candidates.append((para, "code", size))
        elif short and size >= body * 1.15:
            candidates.append((para, "big", size))
        elif short and len(text) < 80 and all(r["bold"] for r in para["runs"]):
            candidates.append((para, "bold", size))
        else:  # trechos em fonte de código no meio do texto
            for r in para["runs"]:
                if r["mono"]:
                    set_run_style(r["rpr"], "MdCodeChar")
                    changed += 1
    sizes = sorted({s for _, kind, s in candidates if kind == "big"}, reverse=True)
    for para, kind, size in candidates:
        level = min(sizes.index(size) + 1, 4) if kind == "big" else min(len(sizes) + 1, 4)
        ppr = para["ppr"]
        if ppr is None:
            ppr = etree.Element(_w("pPr"))
            para["p"].insert(0, ppr)
        ps = ppr.find(_w("pStyle"))
        if ps is None:
            ps = etree.Element(_w("pStyle"))
            ppr.insert(0, ps)
        ps.set(_w("val"), "MdCode" if kind == "code" else f"MdH{level}")
        changed += 1
    if not changed:
        return data, 0

    if styles is not None:
        for style_id, kind in (("MdCode", "paragraph"), ("MdH1", "paragraph"), ("MdH2", "paragraph"),
                               ("MdH3", "paragraph"), ("MdH4", "paragraph"), ("MdCodeChar", "character")):
            st = etree.SubElement(styles, _w("style"), {_w("type"): kind, _w("styleId"): style_id})
            etree.SubElement(st, _w("name"), {_w("val"): style_id})
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as zout:
        for info in zin.infolist():
            if info.filename == "word/document.xml":
                zout.writestr(info, etree.tostring(doc, xml_declaration=True, encoding="UTF-8", standalone=True))
            elif info.filename == "word/styles.xml" and styles is not None:
                zout.writestr(info, etree.tostring(styles, xml_declaration=True, encoding="UTF-8", standalone=True))
            else:
                zout.writestr(info, zin.read(info.filename))
    return out.getvalue(), changed


def convert_with_notes(path: Path) -> tuple[str, list[str]]:
    data = path.read_bytes()
    notes = []
    try:
        data, changed = mark_formatting(data)
        if changed:
            notes.append(f"{changed} trecho(s) reconhecido(s) pela fonte (títulos ou código formatados à mão)")
    except Exception:  # documento fora do padrão: converte sem essa análise
        pass
    # Imagens são ignoradas: devolver um atributo vazio evita base64 gigante no .md
    result = mammoth.convert_to_html(io.BytesIO(data), style_map=STYLE_MAP,
                                     convert_image=mammoth.images.img_element(lambda image: {}))
    return html_to_markdown(result.value), notes


def convert(path: Path) -> str:
    return convert_with_notes(path)[0]
