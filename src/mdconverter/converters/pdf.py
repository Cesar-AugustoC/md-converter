"""PDF -> Markdown.

PDF não guarda "títulos" ou "parágrafos", só letras em posições da página.
Então usamos algumas heurísticas simples:

- **Títulos**: linhas com fonte maior que a do texto normal viram títulos; o maior
  tamanho do documento vira ``#``, o segundo ``##`` e assim por diante (até ``####``).
- **Parágrafos**: um espaço vertical maior entre linhas indica parágrafo novo.
- **Listas**: linhas que começam com •, ▪, – etc. viram ``- item``.
- **Hifenização**: "conver-\\nsão" no fim da linha vira "conversão".
"""

from __future__ import annotations

import re
from collections import Counter
from dataclasses import dataclass
from pathlib import Path

import pdfplumber

# inclui os marcadores da fonte Symbol/Wingdings do Word (\uf0b7, \uf0a7...)
BULLET_CHARS = "•◦▪▫●○■□–—·*-\uf0b7\uf0a7\uf076\uf0d8\uf0fc"
BULLET_RE = re.compile(rf"^[{re.escape(BULLET_CHARS)}]\s+")
NUMBERED_RE = re.compile(r"^\(?\d{1,3}[.)]\s+")
# Fontes sem mapeamento de caracteres aparecem como "(cid:127)". O 127 costuma ser o marcador "•".
CID_RE = re.compile(r"\(cid:(\d+)\)")


def _fix_cid(text: str) -> str:
    return CID_RE.sub(lambda m: "•" if m.group(1) == "127" else "", text)


@dataclass
class Line:
    text: str
    size: float  # tamanho da fonte (o maior da linha)
    top: float
    bottom: float
    bold: bool


def _group_lines(words: list[dict]) -> list[Line]:
    """Junta as palavras que estão na mesma altura da página em linhas."""
    lines: list[list[dict]] = []
    for word in sorted(words, key=lambda w: (round(w["top"]), w["x0"])):
        if lines and abs(word["top"] - lines[-1][0]["top"]) <= 2:
            lines[-1].append(word)
        else:
            lines.append([word])

    result = []
    for group in lines:
        group.sort(key=lambda w: w["x0"])
        result.append(
            Line(
                text=_fix_cid(" ".join(w["text"] for w in group)),
                size=max(w["size"] for w in group),
                top=min(w["top"] for w in group),
                bottom=max(w["bottom"] for w in group),
                bold=all("bold" in w["fontname"].lower() for w in group),
            )
        )
    return result


def _body_size(lines: list[Line]) -> float:
    """Tamanho de fonte mais comum (ponderado pela quantidade de texto) = texto normal."""
    counter: Counter[float] = Counter()
    for line in lines:
        counter[round(line.size, 1)] += len(line.text)
    return counter.most_common(1)[0][0] if counter else 0.0


MAX_LEVEL = 4


class Headings:
    """Decide se uma linha é título e de qual nível, olhando o documento inteiro."""

    def __init__(self, lines: list[Line]):
        self.body = _body_size(lines)
        sizes = sorted(
            {round(line.size) for line in lines if self._is_big(line)}, reverse=True
        )
        # maior fonte -> nível 1, a segunda -> nível 2...
        self.levels = {size: min(i + 1, MAX_LEVEL) for i, size in enumerate(sizes)}
        # títulos em negrito no tamanho do texto normal ficam um nível abaixo dos outros
        self.bold_level = min(len(sizes) + 1, MAX_LEVEL)

    def _is_big(self, line: Line) -> bool:
        return bool(self.body) and len(line.text) <= 120 and line.size / self.body >= 1.12

    def __call__(self, line: Line) -> int:
        if self._is_big(line):
            return self.levels[round(line.size)]
        text = line.text.strip()
        if line.bold and len(text) < 80 and not text.endswith((".", ":", ",")) \
                and not BULLET_RE.match(text):
            return self.bold_level
        return 0


def _join(paragraph: list[str]) -> str:
    """Junta as linhas de um parágrafo, desfazendo hifenização de fim de linha."""
    text = ""
    for part in paragraph:
        if text.endswith("-") and part[:1].islower():
            text = text[:-1] + part
        else:
            text = f"{text} {part}" if text else part
    return text


def _page_to_markdown(lines: list[Line], heading_level: Headings) -> list[str]:
    blocks: list[str] = []
    paragraph: list[str] = []
    prev: Line | None = None

    def flush() -> None:
        if paragraph:
            blocks.append(_join(paragraph))
            paragraph.clear()

    for line in lines:
        text = line.text.strip()
        if not text:
            continue

        level = heading_level(line)
        if level:
            flush()
            # título quebrado em duas linhas seguidas com o mesmo tamanho
            if blocks and prev and blocks[-1].startswith("#" * level + " ") \
                    and heading_level(prev) == level and line.top - prev.bottom < line.size:
                blocks[-1] += " " + text
            else:
                blocks.append(f"{'#' * level} {text}")
        elif BULLET_RE.match(text):
            flush()
            blocks.append("- " + BULLET_RE.sub("", text))
        elif NUMBERED_RE.match(text):
            flush()
            blocks.append(text)
        else:
            gap = line.top - prev.bottom if prev else 0
            is_new_paragraph = prev is None or gap > line.size * 0.8 or heading_level(prev)
            # continuação de um item de lista (linha seguinte sem marcador)
            if not is_new_paragraph and not paragraph and blocks and blocks[-1].startswith("- "):
                blocks[-1] = _join([blocks[-1], text])
            else:
                if is_new_paragraph:
                    flush()
                paragraph.append(text)
        prev = line

    flush()
    return blocks


def convert(path: Path) -> str:
    with pdfplumber.open(path) as pdf:
        pages = [
            _group_lines(page.extract_words(extra_attrs=["size", "fontname"]))
            for page in pdf.pages
        ]

    headings = Headings([line for page in pages for line in page])
    blocks = [block for page in pages for block in _page_to_markdown(page, headings)]

    # Itens de lista seguidos ficam juntos; o resto é separado por linha em branco.
    out: list[str] = []
    for block in blocks:
        if out and block.startswith("- ") and out[-1].startswith("- "):
            out.append(block)
        else:
            if out:
                out.append("")
            out.append(block)
    return "\n".join(out)
