"""DOCX -> HTML (mammoth) -> Markdown (markdownify).

O mammoth entende os estilos do Word (Título 1, listas, negrito, tabelas...),
então o resultado preserva a estrutura do documento.
"""

from pathlib import Path

import mammoth

from .html import html_to_markdown

# O mammoth já entende "Título 1", "Título 2"... mas não o estilo "Título" (Title) do Word.
STYLE_MAP = """
p[style-name='Title'] => h1:fresh
p[style-name='Subtitle'] => p > em:fresh
"""


def convert(path: Path) -> str:
    with path.open("rb") as file:
        # Imagens são ignoradas: devolver um atributo vazio evita base64 gigante no .md
        result = mammoth.convert_to_html(
            file,
            style_map=STYLE_MAP,
            convert_image=mammoth.images.img_element(lambda image: {})
        )
    return html_to_markdown(result.value)
