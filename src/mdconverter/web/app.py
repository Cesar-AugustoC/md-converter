"""Servidor web local do md-converter (Flask).

Rode ``mdconv-web`` e o navegador abre em http://127.0.0.1:8000.
Tudo roda no seu computador: nenhum arquivo é enviado para a internet.
"""

from __future__ import annotations

import argparse
import io
import tempfile
import threading
import webbrowser
import zipfile
from pathlib import Path, PurePath

import markdown as md_lib
from flask import Flask, jsonify, request, send_file, send_from_directory

from ..core import SUPPORTED_EXTENSIONS, UnsupportedFormatError, convert as convert_path

STATIC_DIR = Path(__file__).parent / "static"
MAX_UPLOAD_MB = 50
FORMATS_LABEL = "PDF (até escaneado), Word, PowerPoint, Excel/CSV, EPUB, HTML, imagens, texto e código"


def _md_name(filename: str) -> str:
    stem = PurePath(filename.replace("\\", "/")).stem or "documento"
    return f"{stem}.md"


def create_app() -> Flask:
    app = Flask(__name__, static_folder=None)
    app.config["MAX_CONTENT_LENGTH"] = MAX_UPLOAD_MB * 1024 * 1024

    @app.get("/")
    def index():
        return send_from_directory(STATIC_DIR, "index.html")

    @app.get("/api/formats")
    def formats():
        return jsonify(extensions=[e for e in SUPPORTED_EXTENSIONS if e != ".md"], label=FORMATS_LABEL,
                       max_upload_mb=MAX_UPLOAD_MB)

    @app.post("/api/convert")
    def convert():
        upload = request.files.get("file")
        if upload is None or not upload.filename:
            return jsonify(error="Nenhum arquivo enviado."), 400

        suffix = PurePath(upload.filename).suffix.lower()
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / f"entrada{suffix}"
            upload.save(path)
            try:
                result = convert_path(path)
            except (UnsupportedFormatError, RuntimeError) as exc:
                return jsonify(error=str(exc)), 422
            except Exception as exc:  # arquivo corrompido, protegido por senha etc.
                return jsonify(error=f"Não foi possível converter: {type(exc).__name__}: {exc}"), 422

        markdown = result.markdown
        html = md_lib.markdown(markdown, extensions=["tables", "fenced_code", "sane_lists"])
        return jsonify(name=_md_name(upload.filename), markdown=markdown, html=html, notes=result.notes)

    @app.post("/api/zip")
    def make_zip():
        files = (request.get_json(silent=True) or {}).get("files", [])
        buffer = io.BytesIO()
        used: set[str] = set()
        with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as zf:
            for item in files:
                name = _md_name(str(item.get("name", "documento.md")))
                base, n = name[:-3], 2
                while name in used:  # evita nomes repetidos dentro do zip
                    name, n = f"{base} ({n}).md", n + 1
                used.add(name)
                zf.writestr(name, str(item.get("markdown", "")))
        buffer.seek(0)
        return send_file(buffer, mimetype="application/zip", as_attachment=True,
                         download_name="markdown.zip")

    @app.errorhandler(413)
    def too_large(_):
        return jsonify(error=f"Arquivo maior que {MAX_UPLOAD_MB} MB."), 413

    return app


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="mdconv-web", description="Abre a interface web do md-converter.")
    parser.add_argument("--port", type=int, default=8000, help="porta (padrão: 8000)")
    parser.add_argument("--no-browser", action="store_true", help="não abre o navegador automaticamente")
    args = parser.parse_args(argv)

    url = f"http://127.0.0.1:{args.port}"
    print(f"md-converter rodando em {url}  (Ctrl+C para sair)")
    if not args.no_browser:
        threading.Timer(1.0, webbrowser.open, args=[url]).start()
    create_app().run(host="127.0.0.1", port=args.port)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
