"""HTML -> Markdown usando a biblioteca markdownify (com os mesmos cuidados do site)."""

from pathlib import Path

from bs4 import BeautifulSoup, Comment, Declaration, Doctype, ProcessingInstruction
from markdownify import MarkdownConverter

from . import text


def html_to_markdown(html: str, keep_images: bool = False) -> str:
    soup = BeautifulSoup(html, "html.parser")
    # remove o que não é conteúdo (código, estilos, menus etc.) junto com o texto de dentro
    for tag in soup(["script", "style", "noscript", "head", "iframe", "object", "embed", "nav", "svg"]):
        tag.decompose()
    for node in soup.find_all(string=lambda n: isinstance(n, (Comment, Declaration, Doctype, ProcessingInstruction))):
        node.extract()  # <?xml ...?>, <!DOCTYPE>, comentários
    # imagens: só as que têm endereço na internet (base64 deixaria o .md gigante)
    for img in soup("img"):
        if not keep_images or not str(img.get("src", "")).lower().startswith(("http://", "https://")):
            img.decompose()
    # título já é destacado: negrito dentro dele só polui ("# **Título**")
    for tag in soup.select("h1 strong, h1 b, h2 strong, h2 b, h3 strong, h3 b, h4 strong, h4 b, h5 strong, h5 b, h6 strong, h6 b, th strong, th b"):
        tag.unwrap()
    return MarkdownConverter(
        heading_style="ATX",          # títulos com '#'
        bullets="-",                  # listas com '-'
        table_infer_header=True,      # usa a 1ª linha da tabela como cabeçalho
    ).convert_soup(soup)


def convert(path: Path) -> str:
    return html_to_markdown(text.read(path), keep_images=True)
