"""DOCX -> HTML (mammoth) -> Markdown (markdownify).

O mammoth entende os estilos do Word (Título 1, listas, negrito, tabelas...),
então o resultado preserva a estrutura do documento.
"""

from pathlib import Path

import mammoth

from .html import html_to_markdown


def convert(path: Path) -> str:
    with path.open("rb") as file:
        # Imagens são ignoradas: devolver um atributo vazio evita base64 gigante no .md
        result = mammoth.convert_to_html(
            file, convert_image=mammoth.images.img_element(lambda image: {})
        )
    return html_to_markdown(result.value)
