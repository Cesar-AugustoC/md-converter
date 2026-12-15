"""Arquivos de texto: TXT, Markdown, JSON, XML e código-fonte (como no site)."""

from __future__ import annotations

import json
import re
from pathlib import Path

from .mdutil import code_block, markdown_table

CODE_LANGS = {
    "js": "javascript", "mjs": "javascript", "cjs": "javascript", "jsx": "jsx", "ts": "typescript", "tsx": "tsx",
    "py": "python", "java": "java", "c": "c", "h": "c", "cpp": "cpp", "hpp": "cpp", "cc": "cpp", "cs": "csharp",
    "go": "go", "rs": "rust", "rb": "ruby", "php": "php", "swift": "swift", "kt": "kotlin", "scala": "scala",
    "sql": "sql", "sh": "bash", "bash": "bash", "zsh": "bash", "ps1": "powershell", "bat": "bat", "cmd": "bat",
    "css": "css", "scss": "scss", "less": "less", "yaml": "yaml", "yml": "yaml", "toml": "toml", "ini": "ini",
    "cfg": "ini", "conf": "ini", "r": "r", "lua": "lua", "dart": "dart", "vue": "vue", "svelte": "svelte", "pl": "perl",
    "graphql": "graphql", "proto": "protobuf", "log": "",
}


def decode(raw: bytes) -> str:
    """Lê bytes como texto: UTF-8 (com ou sem BOM), UTF-16 ou Windows-1252 (arquivos antigos)."""
    if raw[:2] == b"\xff\xfe":
        return raw[2:].decode("utf-16-le", errors="replace")
    if raw[:2] == b"\xfe\xff":
        return raw[2:].decode("utf-16-be", errors="replace")
    try:
        return raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        return raw.decode("cp1252", errors="replace")


def read(path: Path) -> str:
    return decode(path.read_bytes())


def plain_text_to_markdown(text: str) -> str:
    """Texto puro: mantém o conteúdo, mas reconhece listas e títulos "sublinhados"."""
    text = re.sub(r"^(.+)\n={3,}[ \t]*$", r"# \1", text, flags=re.M)
    text = re.sub(r"^(.+)\n-{3,}[ \t]*$", r"## \1", text, flags=re.M)
    return re.sub(r"^(\s*)[•◦▪●■]\s+", r"\1- ", text, flags=re.M)


def json_to_markdown(text: str) -> str:
    try:
        data = json.loads(text)
    except ValueError:
        return code_block(text, "json")
    # lista de objetos simples vira tabela
    if isinstance(data, list) and data and all(isinstance(r, dict) for r in data):
        keys = list(dict.fromkeys(k for r in data for k in r))
        flat = all(not isinstance(v, (dict, list)) for r in data for v in r.values())
        if flat and len(keys) <= 20:
            def show(v):
                return "" if v is None else str(v).lower() if isinstance(v, bool) else str(v)

            return markdown_table([keys, *[[show(r.get(k)) for k in keys] for r in data]])
    return code_block(json.dumps(data, indent=2, ensure_ascii=False), "json")


def convert(path: Path) -> str:
    ext = path.suffix.lower().lstrip(".")
    content = read(path)
    if ext in ("md", "markdown"):
        return content
    if ext == "json":
        return json_to_markdown(content)
    if ext == "xml":
        return code_block(content, "xml")
    if ext in CODE_LANGS:
        return code_block(content, CODE_LANGS[ext])
    if path.name.lower() in ("dockerfile", "makefile"):
        return code_block(content, path.name.lower())
    return plain_text_to_markdown(content)
