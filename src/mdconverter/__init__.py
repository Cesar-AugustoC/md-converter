"""md-converter: converte documentos (PDF, DOCX, DOC, HTML, TXT...) para Markdown."""

from .core import SUPPORTED_EXTENSIONS, UnsupportedFormatError, convert_file

__all__ = ["convert_file", "SUPPORTED_EXTENSIONS", "UnsupportedFormatError"]
__version__ = "0.1.0"
