"""HTML -> Markdown usando a biblioteca markdownify."""

from pathlib import Path

from bs4 import BeautifulSoup
from markdownify import MarkdownConverter

from . import text


def html_to_markdown(html: str) -> str:
    soup = BeautifulSoup(html, "html.parser")
    # remove o que não é conteúdo (código, estilos, menus etc.) junto com o texto de dentro
    for tag in soup(["script", "style", "noscript", "head", "img"]):
        tag.decompose()
    return MarkdownConverter(
        heading_style="ATX",          # títulos com '#'
        bullets="-",                  # listas com '-'
        table_infer_header=True,      # usa a 1ª linha da tabela como cabeçalho
    ).convert_soup(soup)


def convert(path: Path) -> str:
    return html_to_markdown(text.convert(path))
