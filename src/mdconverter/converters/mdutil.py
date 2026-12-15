"""Utilidades de Markdown usadas por vários conversores (tabelas e blocos de código)."""

from __future__ import annotations

import re


def markdown_table(rows: list[list[str]]) -> str:
    """Monta uma tabela Markdown. A primeira linha vira o cabeçalho."""
    rows = [r for r in rows if any(str(c if c is not None else "").strip() for c in r)]
    if not rows:
        return ""
    width = max(len(r) for r in rows)

    def cell(c) -> str:
        text = re.sub(r"\s*\n\s*", " ", str(c if c is not None else ""))
        return text.replace("|", "\\|").strip()

    def line(r) -> str:
        return "| " + " | ".join(cell(r[i] if i < len(r) else "") for i in range(width)) + " |"

    return "\n".join([line(rows[0]), "| " + " | ".join(["---"] * width) + " |", *map(line, rows[1:])])


def code_block(code: str, lang: str = "") -> str:
    """Bloco de código cercado, com cerca maior que qualquer sequência de ``` dentro do texto."""
    longest = max([2, *(len(m) for m in re.findall(r"`+", code))])
    fence = "`" * (longest + 1)
    return f"{fence}{lang}\n{code.rstrip(chr(10))}\n{fence}"
