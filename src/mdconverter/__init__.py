"""md-converter: converte documentos (PDF, Word, PowerPoint, planilhas, EPUB, imagens...) para Markdown."""

from .core import SUPPORTED_EXTENSIONS, Result, UnsupportedFormatError, convert, convert_file

__all__ = ["convert", "convert_file", "Result", "SUPPORTED_EXTENSIONS", "UnsupportedFormatError"]
__version__ = "0.2.0"
