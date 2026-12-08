"""Formatos antigos/alternativos (.doc, .odt, .rtf).

Usa o LibreOffice em modo "headless" para transformar o arquivo em .docx
e depois reaproveita o conversor de DOCX.
"""

import shutil
import subprocess
import tempfile
from pathlib import Path

from . import docx


def _find_libreoffice() -> str:
    for name in ("soffice", "libreoffice"):
        found = shutil.which(name)
        if found:
            return found
    raise RuntimeError(
        "Para converter .doc, .odt ou .rtf é preciso ter o LibreOffice instalado "
        "(comando 'soffice' no PATH). Baixe em https://www.libreoffice.org/"
    )


def convert(path: Path) -> str:
    soffice = _find_libreoffice()
    with tempfile.TemporaryDirectory() as tmp:
        subprocess.run(
            [soffice, "--headless", "--convert-to", "docx", "--outdir", tmp, str(path)],
            check=True,
            capture_output=True,
            timeout=120,
        )
        converted = Path(tmp) / f"{path.stem}.docx"
        if not converted.exists():
            raise RuntimeError(f"O LibreOffice não conseguiu converter {path.name}")
        return docx.convert(converted)
