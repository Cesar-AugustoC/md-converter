"""Imagens (foto de documento, print, TIFF de scanner) -> Markdown com o texto lido por OCR.

Precisa do OCR instalado (veja ``ocr.py``). Fotos HEIC do iPhone precisam também do pacote
``pillow-heif`` (já incluído em ``pip install ".[ocr]"``). TIFF com várias páginas: cada página é
lida e separada por ``---``.
"""

from __future__ import annotations

from pathlib import Path

from . import ocr


def _open(path: Path):
    from PIL import Image

    if path.suffix.lower() in (".heic", ".heif"):
        try:
            from pillow_heif import register_heif_opener
        except ImportError as exc:
            raise RuntimeError('Para ler fotos HEIC, instale: pip install ".[ocr]"') from exc
        register_heif_opener()
    try:
        return Image.open(path)
    except Exception as exc:
        raise RuntimeError(f"{path.name} não parece ser uma imagem válida") from exc


def frames(path: Path) -> list:
    from PIL import ImageOps, ImageSequence

    with _open(path) as image:
        # foto de celular: a orientação vem numa etiqueta (EXIF), não nos pixels
        return [ImageOps.exif_transpose(frame.copy()) for frame in ImageSequence.Iterator(image)]


def convert_with_notes(path: Path) -> tuple[str, list[str]]:
    pages = frames(path)
    if not ocr.available():
        raise RuntimeError(f"Imagens são lidas com OCR: {ocr.missing_reason()}")
    texts = [ocr.image_text(page) or "" for page in pages]
    notes = ["texto lido por OCR (imagem): confira o resultado"]
    if len(pages) > 1:
        notes.append(f"{len(pages)} páginas")
    return "\n\n---\n\n".join(t for t in texts if t.strip()), notes


def convert(path: Path) -> str:
    return convert_with_notes(path)[0]
