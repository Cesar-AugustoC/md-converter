"""Livros digitais (.epub) -> Markdown: os capítulos na ordem de leitura, com o título do livro."""

from __future__ import annotations

import posixpath
import re
import zipfile
from pathlib import Path
from urllib.parse import unquote
from xml.etree import ElementTree as ET

from .html import html_to_markdown
from .text import decode


def _local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1]


def convert_with_notes(path: Path) -> tuple[str, list[str]]:
    with zipfile.ZipFile(path) as z:
        container = ET.fromstring(z.read("META-INF/container.xml"))
        opf_path = next(e.get("full-path") for e in container.iter() if _local(e.tag) == "rootfile")
        opf = ET.fromstring(z.read(opf_path))
        base = posixpath.dirname(opf_path)
        manifest = {e.get("id"): e.get("href") for e in opf.iter() if _local(e.tag) == "item"}
        spine = [manifest[e.get("idref")] for e in opf.iter() if _local(e.tag) == "itemref" and e.get("idref") in manifest]
        title = next((e.text or "" for e in opf.iter() if _local(e.tag) == "title"), "").strip()
        if re.match(r"^(unknown|untitled|sem título)", title, re.I):
            title = ""

        names = set(z.namelist())
        parts = [f"# {title}"] if title else []
        for href in spine:
            name = posixpath.normpath(posixpath.join(base, unquote(href.split("#")[0])))
            if name not in names:
                continue
            md = html_to_markdown(decode(z.read(name)))
            if md.strip():
                parts.append(md)
    return "\n\n".join(parts), [f"{len(spine)} capítulo(s)/seção(ões)"]


def convert(path: Path) -> str:
    return convert_with_notes(path)[0]
