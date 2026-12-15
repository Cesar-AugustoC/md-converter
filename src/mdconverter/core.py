"""Escolhe o conversor certo pela extensão do arquivo e limpa o resultado."""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable

from .converters import docx, epub, html, image, office, pdf, pptx, sheet, text


class UnsupportedFormatError(ValueError):
    """O formato do arquivo não é suportado."""


@dataclass
class Result:
    """Markdown gerado e avisos sobre a conversão (páginas lidas por OCR, cabeçalhos removidos...)."""

    markdown: str
    notes: list[str] = field(default_factory=list)


Converter = Callable[[Path], "tuple[str, list[str]]"]


def _plain(fn: Callable[[Path], str]) -> Converter:
    return lambda path: (fn(path), [])


def _legacy(then: Converter) -> Converter:
    return lambda path: office.via_libreoffice(path, then)


DOCX = docx.convert_with_notes
TEXT = _plain(text.convert)

# extensão -> função que recebe o caminho e devolve (Markdown, avisos)
CONVERTERS: dict[str, Converter] = {
    ".pdf": pdf.convert_with_notes,
    ".docx": DOCX, ".docm": DOCX,
    ".doc": _legacy(DOCX), ".odt": _legacy(DOCX), ".rtf": _legacy(DOCX),
    ".pptx": pptx.convert_with_notes,
    ".ppt": _legacy(pptx.convert_with_notes), ".odp": _legacy(pptx.convert_with_notes),
    ".xlsx": sheet.convert_with_notes, ".xlsm": sheet.convert_with_notes,
    ".csv": sheet.convert_with_notes, ".tsv": sheet.convert_with_notes,
    ".xls": _legacy(sheet.convert_with_notes), ".ods": _legacy(sheet.convert_with_notes),
    ".epub": epub.convert_with_notes,
    ".html": _plain(html.convert), ".htm": _plain(html.convert), ".xhtml": _plain(html.convert),
    **{f".{e}": TEXT for e in ("txt", "text", "md", "markdown", "json", "xml", *text.CODE_LANGS)},
    **{f".{e}": image.convert_with_notes for e in ("png", "jpg", "jpeg", "jfif", "webp", "gif", "bmp", "tif", "tiff", "heic", "heif")},
}

SUPPORTED_EXTENSIONS = tuple(sorted(CONVERTERS))
# o que a pasta inteira converte por padrão (código-fonte e Markdown ficam de fora)
DOCUMENT_EXTENSIONS = tuple(e for e in SUPPORTED_EXTENSIONS if e not in {f".{c}" for c in text.CODE_LANGS} | {".md", ".markdown"})


def convert(path: str | Path, ocr: bool = True) -> Result:
    """Converte o arquivo em ``path``. ``ocr=False`` não lê o texto de páginas escaneadas."""
    path = Path(path)
    if not path.is_file():
        raise FileNotFoundError(f"Arquivo não encontrado: {path}")

    ext = path.suffix.lower()
    if ext == ".pdf":
        markdown, notes = pdf.convert_with_notes(path, use_ocr=ocr)
    else:
        converter = CONVERTERS.get(ext)
        if converter is None:
            raise UnsupportedFormatError(
                f"Formato '{path.suffix or '(sem extensão)'}' não suportado. "
                "Formatos aceitos: documentos (PDF, Word, PowerPoint, EPUB...), planilhas, imagens e arquivos de texto."
            )
        markdown, notes = converter(path)
    markdown = tidy(markdown)
    if not markdown.strip() and not any("texto" in n for n in notes):
        notes.append("o arquivo não tem texto")
    return Result(markdown, notes)


def convert_file(path: str | Path) -> str:
    """Converte o arquivo em ``path`` e devolve o texto em Markdown."""
    return convert(path).markdown


def tidy(markdown: str) -> str:
    """Padroniza o Markdown: sem espaços no fim das linhas e no máximo uma linha em branco seguida."""
    lines = [line.rstrip() for line in markdown.replace("\r\n", "\n").split("\n")]
    result = re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()
    return result + "\n" if result else ""
