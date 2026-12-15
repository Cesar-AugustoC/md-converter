"""Planilhas (.xlsx, .xlsm, .csv, .tsv) -> Markdown: uma tabela por aba, como no site.

Datas saem no formato brasileiro (31/12/2026). Os formatos antigos (.xls, .ods) passam antes pelo
LibreOffice.
"""

from __future__ import annotations

import csv
import datetime as dt
import io
from pathlib import Path

from . import text
from .mdutil import markdown_table


def _cell(value) -> str:
    if value is None:
        return ""
    if isinstance(value, dt.datetime):
        if value.time() == dt.time(0, 0):
            return value.strftime("%d/%m/%Y")
        return value.strftime("%d/%m/%Y %H:%M")
    if isinstance(value, dt.date):
        return value.strftime("%d/%m/%Y")
    if isinstance(value, dt.time):
        return value.strftime("%H:%M")
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    if isinstance(value, bool):
        return "VERDADEIRO" if value else "FALSO"
    return str(value)


def trim_rows(rows: list[list]) -> list[list[str]]:
    """Tira linhas e colunas vazias do fim e deixa todas as linhas com a mesma largura."""
    rows = [[_cell(c) for c in r] for r in rows]
    while rows and not any(c.strip() for c in rows[-1]):
        rows.pop()
    width = 0
    for r in rows:
        w = len(r)
        while w and not r[w - 1].strip():
            w -= 1
        width = max(width, w)
    return [(r + [""] * width)[:width] for r in rows]


def read_xlsx(path: Path) -> list[dict]:
    from openpyxl import load_workbook

    wb = load_workbook(path, read_only=True, data_only=True)
    try:
        return [{"name": ws.title, "rows": trim_rows([list(r) for r in ws.iter_rows(values_only=True)])} for ws in wb.worksheets]
    finally:
        wb.close()


def read_csv(path: Path) -> list[dict]:
    content = text.decode(path.read_bytes())
    if path.suffix.lower() == ".tsv":
        delimiter = "\t"
    else:
        try:
            delimiter = csv.Sniffer().sniff(content[:4096], delimiters=",;\t|").delimiter
        except csv.Error:
            delimiter = ";" if content[:4096].count(";") > content[:4096].count(",") else ","
    return [{"name": path.stem, "rows": trim_rows(list(csv.reader(io.StringIO(content), delimiter=delimiter)))}]


def sheets_to_markdown(sheets: list[dict]) -> str:
    parts = []
    for sheet in sheets:
        if not sheet["rows"]:
            continue
        if len(sheets) > 1:
            parts.append(f"## {sheet['name']}")
        parts.append(markdown_table(sheet["rows"]))
    return "\n\n".join(parts) + "\n"


def convert_with_notes(path: Path) -> tuple[str, list[str]]:
    sheets = read_csv(path) if path.suffix.lower() in (".csv", ".tsv") else read_xlsx(path)
    total = sum(max(0, len(s["rows"]) - 1) for s in sheets)
    return sheets_to_markdown(sheets), [f"{len(sheets)} aba(s), {total} linha(s) de dados"]


def convert(path: Path) -> str:
    return convert_with_notes(path)[0]
