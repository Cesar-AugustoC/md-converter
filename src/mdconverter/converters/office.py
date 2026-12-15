"""Formatos antigos/alternativos (.doc, .odt, .rtf, .ppt, .odp, .xls, .ods).

Usa o LibreOffice em modo "headless" para passar o arquivo para o formato novo do Office
(.docx, .pptx ou .xlsx) e depois reaproveita o conversor desse formato, como o site faz.
"""

from __future__ import annotations

import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Callable

# extensão antiga -> formato novo
TARGET = {".doc": "docx", ".odt": "docx", ".rtf": "docx", ".ppt": "pptx", ".odp": "pptx", ".xls": "xlsx", ".ods": "xlsx"}


def find_libreoffice() -> str:
    for name in ("soffice", "libreoffice"):
        found = shutil.which(name)
        if found:
            return found
    raise RuntimeError(
        "Para converter .doc, .odt, .rtf, .ppt, .odp, .xls ou .ods é preciso ter o LibreOffice instalado "
        "(comando 'soffice' no PATH). Baixe em https://www.libreoffice.org/"
    )


def via_libreoffice(path: Path, then: Callable[[Path], tuple[str, list[str]]]) -> tuple[str, list[str]]:
    target = TARGET[path.suffix.lower()]
    soffice = find_libreoffice()
    with tempfile.TemporaryDirectory() as tmp:
        subprocess.run(
            [soffice, "--headless", f"-env:UserInstallation=file://{Path(tmp).as_posix()}/perfil",
             "--convert-to", target, "--outdir", tmp, str(path)],
            check=True, capture_output=True, timeout=180,
        )
        converted = Path(tmp) / f"{path.stem}.{target}"
        if not converted.exists():
            raise RuntimeError(f"O LibreOffice não conseguiu converter {path.name}")
        markdown, notes = then(converted)
    return markdown, [f"{path.suffix.lower()} aberto com o LibreOffice", *notes]
