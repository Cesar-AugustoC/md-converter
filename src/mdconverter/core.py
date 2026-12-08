"""Escolhe o conversor certo pela extensão do arquivo e limpa o resultado."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Callable

from .converters import docx, html, office, pdf, text


class UnsupportedFormatError(ValueError):
    """O formato do arquivo não é suportado."""


# extensão -> função que recebe o caminho e devolve Markdown
CONVERTERS: dict[str, Callable[[Path], str]] = {
    ".pdf": pdf.convert,
    ".docx": docx.convert,
    ".doc": office.convert,
    ".odt": office.convert,
    ".rtf": office.convert,
    ".html": html.convert,
    ".htm": html.convert,
    ".txt": text.convert,
    ".md": text.convert,
}

SUPPORTED_EXTENSIONS = tuple(sorted(CONVERTERS))


def convert_file(path: str | Path) -> str:
    """Converte o arquivo em ``path`` e devolve o texto em Markdown."""
    path = Path(path)
    if not path.is_file():
        raise FileNotFoundError(f"Arquivo não encontrado: {path}")

    converter = CONVERTERS.get(path.suffix.lower())
    if converter is None:
        raise UnsupportedFormatError(
            f"Formato '{path.suffix or '(sem extensão)'}' não suportado. "
            f"Use um destes: {', '.join(SUPPORTED_EXTENSIONS)}"
        )
    return tidy(converter(path))


def tidy(markdown: str) -> str:
    """Padroniza o Markdown: sem espaços no fim das linhas e no máximo uma linha em branco seguida."""
    lines = [line.rstrip() for line in markdown.replace("\r\n", "\n").split("\n")]
    result = re.sub(r"\n{3,}", "\n\n", "\n".join(lines)).strip()
    return result + "\n" if result else ""
