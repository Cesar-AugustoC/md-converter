"""Interface de linha de comando: ``mdconv arquivo.pdf``."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from . import __version__
from .core import SUPPORTED_EXTENSIONS, UnsupportedFormatError, convert_file


def _collect(inputs: list[str]) -> list[Path]:
    """Expande pastas para os arquivos suportados que estão dentro delas."""
    files: list[Path] = []
    for item in map(Path, inputs):
        if item.is_dir():
            files.extend(
                p for p in sorted(item.rglob("*"))
                if p.is_file() and p.suffix.lower() in SUPPORTED_EXTENSIONS and p.suffix.lower() != ".md"
            )
        else:
            files.append(item)
    return files


def _output_path(src: Path, output: Path | None, many: bool) -> Path:
    if output is None:
        return src.with_suffix(".md")
    if many or output.is_dir() or output.suffix.lower() != ".md":
        return output / f"{src.stem}.md"
    return output


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="mdconv",
        description="Converte documentos (PDF, DOCX, DOC, ODT, RTF, HTML, TXT) para Markdown.",
    )
    parser.add_argument("inputs", nargs="+", help="arquivo(s) ou pasta(s) para converter")
    parser.add_argument(
        "-o", "--output",
        help="arquivo .md de saída (para um arquivo só) ou pasta de saída. "
             "Padrão: ao lado do original, com extensão .md",
    )
    parser.add_argument("--stdout", action="store_true", help="mostra o resultado no terminal em vez de salvar")
    parser.add_argument("-f", "--force", action="store_true", help="sobrescreve arquivos .md que já existem")
    parser.add_argument("--version", action="version", version=f"%(prog)s {__version__}")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    files = _collect(args.inputs)
    if not files:
        print("Nenhum arquivo suportado encontrado.", file=sys.stderr)
        return 1

    output = Path(args.output) if args.output else None
    many = len(files) > 1
    if output and (many or output.suffix.lower() != ".md"):
        output.mkdir(parents=True, exist_ok=True)

    errors = 0
    for src in files:
        try:
            markdown = convert_file(src)
        except (FileNotFoundError, UnsupportedFormatError, RuntimeError) as exc:
            print(f"✗ {src}: {exc}", file=sys.stderr)
            errors += 1
            continue
        except Exception as exc:  # arquivo corrompido, protegido por senha etc.
            print(f"✗ {src}: erro ao converter ({type(exc).__name__}: {exc})", file=sys.stderr)
            errors += 1
            continue

        if args.stdout:
            sys.stdout.write(markdown)
            continue

        dest = _output_path(src, output, many)
        if dest.exists() and not args.force:
            print(f"✗ {dest} já existe (use --force para sobrescrever)", file=sys.stderr)
            errors += 1
            continue
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_text(markdown, encoding="utf-8")
        print(f"✓ {src} -> {dest}")

    return 1 if errors else 0


if __name__ == "__main__":
    raise SystemExit(main())
