"""Interface de linha de comando: ``mdconv arquivo.pdf``."""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

from . import __version__
from .core import DOCUMENT_EXTENSIONS, UnsupportedFormatError, convert


def _collect(inputs: list[str]) -> list[Path]:
    """Expande pastas para os arquivos suportados que estão dentro delas."""
    files: list[Path] = []
    for item in map(Path, inputs):
        if item.is_dir():
            files.extend(
                p for p in sorted(item.rglob("*"))
                if p.is_file() and p.suffix.lower() in DOCUMENT_EXTENSIONS
            )
        else:
            files.append(item)
    return files


def _output_path(src: Path, output: Path | None, many: bool, clash: bool = False) -> Path:
    # dois arquivos com o mesmo nome (apresentacao.pptx e apresentacao.odp): o formato entra no nome
    name = f"{src.stem} ({src.suffix.lstrip('.').lower()}).md" if clash else f"{src.stem}.md"
    if output is None:
        return src.with_name(name)
    if many or output.is_dir() or output.suffix.lower() != ".md":
        return output / name
    return output


def _clashes(files: list[Path], output: Path | None) -> set[Path]:
    """Arquivos que iriam para o mesmo .md que outro da mesma leva."""
    seen: dict[Path, int] = {}
    for f in files:
        key = (f.parent if output is None else Path()) / f.stem.lower()
        seen[key] = seen.get(key, 0) + 1
    return {f for f in files if seen[(f.parent if output is None else Path()) / f.stem.lower()] > 1}


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="mdconv",
        description="Converte documentos para Markdown: PDF (inclusive escaneado, com OCR), Word, "
                    "PowerPoint, planilhas, EPUB, HTML, imagens e arquivos de texto.",
    )
    parser.add_argument("inputs", nargs="+", help="arquivo(s) ou pasta(s) para converter")
    parser.add_argument(
        "-o", "--output",
        help="arquivo .md de saída (para um arquivo só) ou pasta de saída. "
             "Padrão: ao lado do original, com extensão .md",
    )
    parser.add_argument("--stdout", action="store_true", help="mostra o resultado no terminal em vez de salvar")
    parser.add_argument("-f", "--force", action="store_true", help="sobrescreve arquivos .md que já existem")
    parser.add_argument("--no-ocr", "--sem-ocr", dest="ocr", action="store_false",
                        help="não lê o texto de páginas escaneadas (mais rápido)")
    parser.add_argument("-q", "--quiet", action="store_true", help="não mostra os avisos de cada arquivo")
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

    clash = _clashes(files, output)
    errors = 0
    for src in files:
        try:
            result = convert(src, ocr=args.ocr)
        except (FileNotFoundError, UnsupportedFormatError, RuntimeError) as exc:
            print(f"✗ {src}: {exc}", file=sys.stderr)
            errors += 1
            continue
        except Exception as exc:  # arquivo corrompido, protegido por senha etc.
            print(f"✗ {src}: erro ao converter ({type(exc).__name__}: {exc})", file=sys.stderr)
            errors += 1
            continue

        markdown = result.markdown
        if not args.quiet:
            for note in result.notes:
                print(f"  · {src.name}: {note}", file=sys.stderr)
        if args.stdout:
            sys.stdout.write(markdown)
            continue

        dest = _output_path(src, output, many, src in clash)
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
