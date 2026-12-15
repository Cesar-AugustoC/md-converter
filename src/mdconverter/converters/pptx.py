"""PowerPoint (.pptx) -> Markdown, como no site.

Cada slide vira ``## Slide N — título``; caixas de texto viram parágrafos e listas (com o nível do
marcador), tabelas viram tabelas Markdown e as anotações do apresentador entram como citação.
Os slides são separados por ``---``. Os formatos antigos (.ppt, .odp) passam antes pelo LibreOffice.
"""

from __future__ import annotations

import re
from pathlib import Path

from pptx import Presentation

from .mdutil import markdown_table

A = "{http://schemas.openxmlformats.org/drawingml/2006/main}"
P = "{http://schemas.openxmlformats.org/presentationml/2006/main}"
R = "{http://schemas.openxmlformats.org/officeDocument/2006/relationships}"
MONO_FONTS = re.compile(r"mono|courier|consol|menlo|inconsolata|source code|fira code|lucida console|cascadia|jetbrains", re.I)


def inline_md(text: str, bold: bool, italic: bool, mono: bool, link: str | None) -> str:
    lead = text[: len(text) - len(text.lstrip())]
    trail = text[len(text.rstrip()):]
    core = text.strip()
    if not core:
        return text
    if mono:
        core = f"`{core}`"
    else:
        core = re.sub(r"([*_`\\])", r"\\\1", core)
        mark = "***" if bold and italic else "**" if bold else "*" if italic else ""
        core = mark + core + mark
    if link:
        core = f"[{core}]({link})"
    return lead + core + trail


def _links(part) -> dict[str, str]:
    return {rid: rel.target_ref for rid, rel in part.rels.items() if rel.is_external}


def paragraphs(tx_body, links: dict[str, str], is_body: bool) -> list[dict]:
    out = []
    for p in tx_body.iter(f"{A}p"):
        ppr = p.find(f"{A}pPr")
        level = int(ppr.get("lvl", 0)) if ppr is not None else 0
        no_bullet = ppr is not None and ppr.find(f"{A}buNone") is not None
        numbered = ppr is not None and ppr.find(f"{A}buAutoNum") is not None
        has_bullet = ppr is not None and (ppr.find(f"{A}buChar") is not None or numbered)
        text = ""
        for n in p:
            if n.tag in (f"{A}r", f"{A}fld"):
                rpr = n.find(f"{A}rPr")
                t = n.findtext(f"{A}t") or ""
                latin = rpr.find(f"{A}latin") if rpr is not None else None
                font = latin.get("typeface", "") if latin is not None else ""
                click = rpr.find(f"{A}hlinkClick") if rpr is not None else None
                link = links.get(click.get(f"{R}id")) if click is not None else None
                text += inline_md(t, rpr is not None and rpr.get("b") == "1", rpr is not None and rpr.get("i") == "1",
                                  bool(MONO_FONTS.search(font)), link)
            elif n.tag == f"{A}br":
                text += " "
        text = re.sub(r"\s+", " ", text).strip()
        if text:
            out.append({"text": text, "level": level, "bullet": not no_bullet and (has_bullet or is_body), "numbered": numbered})
    return out


def shapes(container, links: dict[str, str]) -> list[dict]:
    blocks: list[dict] = []
    for node in container:
        if node.tag == f"{P}grpSp":
            blocks.extend(shapes(node, links))
            continue
        if node.tag == f"{P}graphicFrame":
            tbl = next(node.iter(f"{A}tbl"), None)
            if tbl is not None:
                rows = [[" ".join(p["text"] for p in paragraphs(tc.find(f"{A}txBody") if tc.find(f"{A}txBody") is not None else tc, links, False))
                         for tc in tr.iter(f"{A}tc")] for tr in tbl.iter(f"{A}tr")]
                blocks.append({"type": "table", "rows": rows})
            continue
        if node.tag != f"{P}sp":
            continue
        ph = next(node.iter(f"{P}ph"), None)
        ph_type = ph.get("type") if ph is not None else None
        tx_body = node.find(f"{P}txBody")
        if tx_body is None or ph_type in ("sldNum", "dt", "ftr", "hdr"):
            continue
        is_body = ph is not None and ph_type in (None, "body", "obj")
        paras = paragraphs(tx_body, links, is_body)
        if not paras:
            continue
        if ph_type in ("title", "ctrTitle"):
            blocks.append({"type": "title", "text": " ".join(p["text"] for p in paras)})
        elif ph_type == "subTitle":
            blocks.append({"type": "subtitle", "text": " ".join(p["text"] for p in paras)})
        else:
            blocks.append({"type": "text", "paragraphs": paras})
    return blocks


def convert_with_notes(path: Path) -> tuple[str, list[str]]:
    prs = Presentation(str(path))
    parts = []
    for n, slide in enumerate(prs.slides, start=1):
        links = _links(slide.part)
        blocks = shapes(slide.shapes._spTree, links)
        title = next((b["text"] for b in blocks if b["type"] == "title"), None)
        md = [f"## Slide {n}" + (f" — {title}" if title else "")]
        for b in blocks:
            if b["type"] == "subtitle":
                md.append(f"*{b['text']}*")
            elif b["type"] == "table":
                md.append(markdown_table(b["rows"]))
            elif b["type"] == "text":
                # linhas soltas (sem marcador) viram parágrafos; marcadores ficam juntos em lista
                buf: list[str] = []
                for p in b["paragraphs"]:
                    if p["bullet"]:
                        buf.append(f"{'  ' * p['level']}{'1.' if p['numbered'] else '-'} {p['text']}")
                    else:
                        if buf:
                            md.append("\n".join(buf))
                            buf = []
                        md.append(p["text"])
                if buf:
                    md.append("\n".join(buf))
        # anotações do apresentador
        if slide.has_notes_slide:
            notes = slide.notes_slide
            body = [p["text"] for sp in notes.shapes._spTree.iter(f"{P}sp")
                    if (ph := next(sp.iter(f"{P}ph"), None)) is not None and ph.get("type") == "body"
                    and sp.find(f"{P}txBody") is not None
                    for p in paragraphs(sp.find(f"{P}txBody"), {}, False)]
            if body:
                md.append(f"> **Notas:** {' '.join(body)}")
        parts.append("\n\n".join(md))
    return "\n\n---\n\n".join(parts), [f"{len(prs.slides)} slide(s)"]


def convert(path: Path) -> str:
    return convert_with_notes(path)[0]
