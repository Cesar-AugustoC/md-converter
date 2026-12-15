"""PDF -> Markdown.

Um PDF só guarda letras soltas em posições da página. Este leitor reconstrói a estrutura, com as
mesmas regras do site (site/js/readers/pdf.js):

- fontes: negrito, itálico e fonte de código (monoespaçada) viram ``**``, ``*`` e `` `código` ``;
- títulos: fontes maiores que o texto normal viram ``#``, ``##`` ... (a maior = ``#``);
- colunas: texto em duas colunas é lido coluna por coluna, não linha por linha;
- tabelas: linhas com blocos de texto alinhados verticalmente viram tabela Markdown;
- listas (com níveis pelo recuo), blocos de código, citações e links;
- cabeçalho, rodapé e número de página que se repetem são removidos;
- parágrafos são remontados (inclusive entre páginas) e a hifenização é desfeita;
- fórmulas: índices (xᵢ, x²), acentos (f̂), parênteses desenhados e símbolos do LaTeX;
- páginas escaneadas (só imagem) são lidas com OCR, se o Tesseract estiver instalado.
"""

from __future__ import annotations

import math
import re
from pathlib import Path

import pdfplumber

from . import ocr
from .mdutil import code_block, markdown_table
from .pdfmath import Item, fix_delimiters, fix_math, has_math_font, plain_math

BULLETS = "•◦▪▫●○■□►▸‣⁃–—·*\\-"
BULLET_RE = re.compile(rf"^[{BULLETS}](?=\s|$)")
NUMBER_RE = re.compile(r"^(\(?\d{1,3}[.)]|\(?[a-zA-Z][.)]|\(?[ivxIVX]{1,4}[.)])(?=\s)")
PAGE_NUMBER_RE = re.compile(r"^((p[áa]g(ina)?|page)\.?\s*)?\d{1,4}(\s*(de|of|/)\s*\d{1,4})?$", re.I)
SENTENCE_END_RE = re.compile(r"[.!?:;\"”»)]$")
MAX_HEADING = 4
# Fontes sem mapeamento de caracteres aparecem como "(cid:127)". O 127 costuma ser o marcador "•".
CID_RE = re.compile(r"\(cid:(\d+)\)")


def jsround(x: float) -> int:
    """Arredonda como o JavaScript (0,5 sobe), para as regras ficarem iguais às do site."""
    return math.floor(x + 0.5)


def _starts_lower(text: str) -> bool:
    return bool(text) and text[0].islower()


# ---------------------------------------------------------------------------------------------
# 1. Ler os pedaços de texto de cada página, com fonte, tamanho, posição e link
# ---------------------------------------------------------------------------------------------

def font_style(name: str) -> dict:
    n = name.lower()
    style = {
        "bold": bool(re.search(r"bold|black|heavy|semibold|demibold|extrabold|\bdemi\b|,b\b|-b\b", n)),
        "italic": bool(re.search(r"italic|oblique|\bit\b|-it\b|,i\b", n)),
        "mono": bool(re.search(r"mono|courier|consol|menlo|inconsolata|code|typewriter|fixed|lucida console", n)),
    }
    if re.search(r"math|cmmi|cmsy|cmex|cmr\d", n):
        style["mono"] = False  # fonte de fórmula não é código
    return style


KNOWN_FAMILIES = {"TimesNewRoman": "Times New Roman", "CourierNew": "Courier New", "ArialNarrow": "Arial Narrow",
                  "SegoeUI": "Segoe UI", "TrebuchetMS": "Trebuchet MS", "ComicSansMS": "Comic Sans MS",
                  "CenturyGothic": "Century Gothic", "BookAntiqua": "Book Antiqua"}


def clean_family(name: str) -> str:
    """"BUHODG+Calibri-Bold" -> "Calibri", "TimesNewRomanPSMT" -> "Times New Roman"."""
    n = re.split(r"[-,]", re.sub(r"^[A-Z]{6}\+", "", name))[0]
    n = re.sub(r"(PS)?MT$|PS$", "", n)
    n = KNOWN_FAMILIES.get(n) or re.sub(r"([a-z])([A-Z])", r"\1 \2", n)
    return "" if not n or re.match(r"^(g_d|T\d|F\d|sans-serif|serif|monospace)", n, re.I) else n


def read_page(page, ocr_scale: float = 2.5) -> dict:
    """Pedaços de texto da página (letras vizinhas com a mesma fonte ficam juntas)."""
    links = [
        {"url": h.get("uri"), "x0": h["x0"], "x1": h["x1"], "top": h["top"], "bottom": h["bottom"]}
        for h in page.hyperlinks if h.get("uri")
    ]
    styles: dict[str, dict] = {}
    items: list[Item] = []
    for c in page.chars:
        if not c.get("upright", True):
            continue  # texto vertical/girado (marcas laterais)
        font = c.get("fontname", "")
        # símbolos grandes do LaTeX (fonte cmex) vêm como código: o código é a letra da tabela CMEX
        cmex = re.search("cmex", font, re.I)
        text = CID_RE.sub(lambda m: chr(int(m[1])) if cmex else "•" if m[1] == "127" else "", c["text"])
        if not text:
            continue
        if font not in styles:
            styles[font] = {**font_style(font), "family": clean_family(font)}
        style = styles[font]
        size = c.get("size") or 10
        matrix = c.get("matrix")
        baseline = c["top"] + (c["y1"] - matrix[5]) if matrix else c["bottom"] - size * 0.2
        last = items[-1] if items else None
        if (last is not None and last.family == style["family"] and font == last._font and abs(last.size - size) < 0.01
                and abs(last.baseline - baseline) < 0.5 and last.x + last.width - size * 0.3 <= c["x0"] <= last.x + last.width + size * 0.15):
            last.str += text
            if text.strip():  # espaço não estica o pedaço: um vão largo depois dele ainda separa colunas
                last.width = c["x1"] - last.x
            continue
        if not text.strip():
            continue  # espaço no começo de um pedaço: a posição da primeira letra é que conta (recuo)
        item = Item(text, c["x0"], baseline, size, c["x1"] - c["x0"], style["family"], style["bold"], style["italic"], style["mono"])
        item._font = font
        items.append(item)

    for it in items:
        cx, cy = it.x + it.width / 2, it.baseline - it.size / 3
        it.link = next((l["url"] for l in links if l["x0"] <= cx <= l["x1"] and l["top"] - 2 <= cy <= l["bottom"] + 2), None)

    fix_math(items)
    if has_math_font(items):
        try:
            image = page.to_image(resolution=72 * ocr_scale).original.convert("RGB")
            fix_delimiters(image, ocr_scale, items)
        except Exception:  # sem conseguir desenhar a página, as fórmulas só ficam sem os parênteses
            pass
    return {"width": page.width, "height": page.height, "items": items, "has_images": bool(page.images)}


# ---------------------------------------------------------------------------------------------
# 2. Montar linhas e "segmentos" (blocos de texto separados por um vão grande na linha)
# ---------------------------------------------------------------------------------------------

def _style(x) -> tuple:
    if isinstance(x, Item):
        return (x.bold, x.italic, x.mono, x.link, x.script)
    return (x["bold"], x["italic"], x["mono"], x["link"], x.get("script"))


def _run(text: str, style: tuple) -> dict:
    bold, italic, mono, link, script = style
    return {"text": text, "bold": bold, "italic": italic, "mono": mono, "link": link, "script": script}


def _push_run(runs: list[dict], text: str, style: tuple) -> None:
    if runs and _style(runs[-1]) == style:
        runs[-1]["text"] += text
    else:
        runs.append(_run(text, style))


def make_segment(items: list[Item]) -> dict:
    runs: list[dict] = []
    end = None
    for it in items:
        gap = 0 if end is None else it.x - end
        prev_text = runs[-1]["text"] if runs else ""
        if runs and gap > it.size * 0.18 and not prev_text[-1:].isspace() and not it.str[:1].isspace():
            _push_run(runs, " ", _style(runs[-1]))  # espaço com o estilo do texto anterior
        _push_run(runs, it.str, _style(it))
        end = it.x + it.width
    for r in runs:
        r["text"] = re.sub(r"\s+", " ", r["text"])
    return {
        "runs": runs, "text": "".join(r["text"] for r in runs).strip(), "items": items,
        "x0": items[0].x, "x1": max(i.x + i.width for i in items), "size": max(i.size for i in items),
    }


def line_from(segments: list[dict], baseline: float) -> dict:
    size = max(s["size"] for s in segments)
    return {
        "segments": segments, "baseline": baseline, "size": size,
        "top": baseline - size, "bottom": baseline + size * 0.25,
        "x0": min(s["x0"] for s in segments), "x1": max(s["x1"] for s in segments),
        "text": " ".join(s["text"] for s in segments),
    }


def build_lines(page: dict) -> list[dict]:
    items = sorted((i for i in page["items"] if i.str.strip() or i.str == " "), key=lambda i: (i.baseline, i.x))
    rows: list[dict] = []
    for it in items:
        row = next((r for r in rows if abs(r["baseline"] - it.baseline) < min(r["size"], it.size) * 0.45), None)
        if row:
            row["items"].append(it)
            row["size"] = max(row["size"], it.size)
        else:
            rows.append({"baseline": it.baseline, "size": it.size, "items": [it]})

    lines = []
    for row in rows:
        its = sorted((i for i in row["items"] if i.str.strip()), key=lambda i: i.x)
        if not its:
            continue
        # divide a linha onde há um vão grande (colunas de tabela ou de página); o vão é medido pelo
        # tamanho das letras vizinhas, e uma coluna começa depois de 1,5 letra de vão (entre palavras
        # o vão é ~0,3; em letra de código o espaço é largo)
        groups = [[its[0]]]
        for it in its[1:]:
            prev = groups[-1]
            end = max(i.x + i.width for i in prev)
            near = max(prev[-1].size, it.size)
            factor = 1.8 if prev[-1].mono or it.mono else 1.5
            if it.x - end > max(near * factor, 9):
                groups.append([it])
            else:
                prev.append(it)
        segments = [s for s in map(make_segment, groups) if s["text"]]
        # "•" ou "1." separados do texto do item não são uma coluna: junta com o próximo
        k = 0
        while k < len(segments) - 1:
            a, b = segments[k], segments[k + 1]
            if (BULLET_RE.match(a["text"]) and len(a["text"]) <= 2) or re.fullmatch(r"\(?[A-Za-z0-9_]{1,3}[.)]", a["text"]):
                merged = {**b, "runs": [*a["runs"], {**a["runs"][0], "text": " "}, *b["runs"]], "items": [*a["items"], *b["items"]],
                          "text": f"{a['text']} {b['text']}", "x0": a["x0"]}
                segments[k:k + 2] = [merged]
            k += 1
        if segments:
            lines.append(line_from(segments, row["baseline"]))
    return sorted(lines, key=lambda l: l["baseline"])


# ---------------------------------------------------------------------------------------------
# 3. Remover cabeçalho, rodapé e números de página
# ---------------------------------------------------------------------------------------------

def remove_headers_footers(pages: list[dict]) -> int:
    def key(t: str) -> str:
        return re.sub(r"\s+", " ", re.sub(r"\d+", "#", t.lower())).strip()

    def in_margin(line, page) -> bool:
        return line["top"] < page["height"] * 0.1 or line["bottom"] > page["height"] * 0.9

    counts: dict[str, int] = {}
    for page in pages:
        for k in {key(l["text"]) for l in page["lines"] if in_margin(l, page)}:
            counts[k] = counts.get(k, 0) + 1
    min_repeat = max(2, math.ceil(len(pages) * 0.5))
    removed = 0
    for page in pages:
        kept = []
        for l in page["lines"]:
            drop = in_margin(l, page) and (
                PAGE_NUMBER_RE.match(l["text"].strip()) or (len(pages) >= 3 and counts.get(key(l["text"]), 0) >= min_repeat))
            if drop:
                removed += 1
            else:
                kept.append(l)
        page["lines"] = kept
    return removed


# ---------------------------------------------------------------------------------------------
# 4. Colunas: em páginas com duas colunas de texto, lê a da esquerda e depois a da direita
# ---------------------------------------------------------------------------------------------

def find_gutter(lines: list[dict]) -> dict | None:
    if len(lines) < 12:
        return None
    left, right = min(l["x0"] for l in lines), max(l["x1"] for l in lines)
    width = right - left
    if width < 200:
        return None
    step = 2
    bins = [0] * (math.ceil(width / step) + 1)
    for l in lines:
        for s in l["segments"]:
            for b in range(math.floor((s["x0"] - left) / step), math.floor((s["x1"] - left) / step) + 1):
                bins[b] += 1
    limit = max(1, len(lines) * 0.04)
    best = None
    b = math.floor(len(bins) * 0.3)
    while b < len(bins) * 0.7:
        if bins[b] > limit:
            b += 1
            continue
        e = b
        while e + 1 < len(bins) and bins[e + 1] <= limit:
            e += 1
        if best is None or e - b > best[1] - best[0]:
            best = (b, e)
        b = e + 1
    if best is None or (best[1] - best[0] + 1) * step < 10:
        return None
    gutter = {"x0": left + best[0] * step, "x1": left + (best[1] + 1) * step}

    # os dois lados precisam ter texto corrido (linhas longas), senão é só uma tabela
    def long(s) -> bool:
        return s["x1"] - s["x0"] > width * 0.25

    left_count = sum(1 for l in lines if any(s["x1"] <= gutter["x0"] + 1 and long(s) for s in l["segments"]))
    right_count = sum(1 for l in lines if any(s["x0"] >= gutter["x1"] - 1 and long(s) for s in l["segments"]))
    if min(left_count, right_count) < 5 or left_count < len(lines) * 0.25 or right_count < len(lines) * 0.25:
        return None
    return gutter


def order_by_columns(lines: list[dict]) -> list[list[dict]]:
    gutter = find_gutter(lines)
    if gutter is None:
        return [lines]
    mid = (gutter["x0"] + gutter["x1"]) / 2
    flows: list[list[dict]] = []
    left_col: list[dict] = []
    right_col: list[dict] = []

    def flush() -> None:
        nonlocal left_col, right_col
        if left_col:
            flows.append(left_col)
        if right_col:
            flows.append(right_col)
        left_col, right_col = [], []

    for line in lines:
        if any(s["x0"] < gutter["x0"] - 1 and s["x1"] > gutter["x1"] + 1 for s in line["segments"]):
            flush()
            flows.append([line])  # título ou figura que ocupa a largura toda
            continue
        l = [s for s in line["segments"] if s["x1"] <= mid]
        r = [s for s in line["segments"] if s["x1"] > mid]
        if l:
            left_col.append(line_from(l, line["baseline"]))
        if r:
            right_col.append(line_from(r, line["baseline"]))
    flush()
    return flows


# ---------------------------------------------------------------------------------------------
# 5. Tabelas
# ---------------------------------------------------------------------------------------------

def detect_table(lines: list[dict], start: int) -> dict | None:
    first = lines[start]
    if len(first["segments"]) < 2:
        return None
    anchors = [{"x0": s["x0"], "x1": s["x1"]} for s in first["segments"]]
    tol = first["size"] * 1.5

    def match_col(s) -> int:
        return next((k for k, a in enumerate(anchors) if abs(s["x0"] - a["x0"]) <= tol or (s["x0"] < a["x1"] and s["x1"] > a["x0"])), -1)

    rows = [first]
    j = start + 1
    while j < len(lines):
        line, prev = lines[j], lines[j - 1]
        if line["top"] - prev["bottom"] > max(line["size"], prev["size"]) * 2.2:
            break
        if len(line["segments"]) >= 2:
            matched = sum(1 for s in line["segments"] if match_col(s) >= 0)
            if matched < len(line["segments"]) - 1 or matched < 1:
                break
            for s in line["segments"]:
                k = match_col(s)
                if k >= 0:
                    anchors[k]["x0"], anchors[k]["x1"] = min(anchors[k]["x0"], s["x0"]), max(anchors[k]["x1"], s["x1"])
                elif len(anchors) < 12:
                    anchors.append({"x0": s["x0"], "x1": s["x1"]})
            rows.append(line)
        elif line["x0"] > anchors[0]["x1"] + 2 and match_col(line["segments"][0]) > 0:
            rows.append(line)  # continuação de uma célula que quebrou de linha
        else:
            break
        j += 1
    if sum(1 for r in rows if len(r["segments"]) >= 2) < 2 or len(anchors) < 2:
        return None

    anchors.sort(key=lambda a: a["x0"])

    def col_of(s) -> int:
        k = next((i for i, a in enumerate(anchors) if s["x0"] < a["x1"] and s["x1"] > a["x0"]), -1)
        if k < 0:
            k = min(range(len(anchors)), key=lambda i: abs(anchors[i]["x0"] - s["x0"]))
        return k

    table: list[list[list[dict]]] = []
    for line in rows:
        continuation = len(line["segments"]) == 1 and bool(table)
        cells = table[-1] if continuation else [[] for _ in anchors]
        for s in line["segments"]:
            cell = cells[col_of(s)]
            if cell:
                cell.append(_run(" ", (False, False, False, None, None)))
            cell.extend(s["runs"])
        if not continuation:
            table.append(cells)
    return {"end": j, "rows": table}


# ---------------------------------------------------------------------------------------------
# 6. Formatação de texto (negrito, itálico, código, links, índices)
# ---------------------------------------------------------------------------------------------

SUB = dict(zip("0123456789+-−=()aehijklmnoprstuvx", "₀₁₂₃₄₅₆₇₈₉₊₋₋₌₍₎ₐₑₕᵢⱼₖₗₘₙₒₚᵣₛₜᵤᵥₓ"))
SUP = dict(zip("0123456789+-−=()abcdefghijklmnoprstuvwxyzT", "⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁻⁼⁽⁾ᵃᵇᶜᵈᵉᶠᵍʰⁱʲᵏˡᵐⁿᵒᵖʳˢᵗᵘᵛʷˣʸᶻᵀ"))


def script_text(text: str, kind: str) -> str:
    """xᵢ, x²: com os caracteres Unicode quando existem para todas as letras; senão <sub>/<sup>."""
    table = SUB if kind == "sub" else SUP
    if all(c in table for c in text):
        return "".join(table[c] for c in text)
    return f"<{kind}>{text}</{kind}>"


def format_runs(runs: list[dict], plain_bold: bool = False, escape_start: bool = False) -> str:
    # espaços soltos herdam o estilo do vizinho, para não gerar "**a** **b**"
    merged: list[dict] = []
    for r in runs:
        if not r["text"]:
            continue
        if merged and (_style(merged[-1]) == _style(r) or (not r["text"].strip() and not r["link"])):
            merged[-1]["text"] += r["text"]
        else:
            merged.append(dict(r))
    out = ""
    for r in merged:
        text = r["text"]
        lead = text[: len(text) - len(text.lstrip())]
        trail = text[len(text.rstrip()):]
        core = plain_math(text.strip())
        if not core:
            out += text
            continue
        if r.get("script"):
            out += lead + script_text(core, r["script"]) + trail
            continue
        # marcador de lista sozinho ("•") numa fonte de largura fixa não é código
        if r["mono"] and not re.fullmatch(r"[•◦▪▫●○■□►▸‣⁃·\uf0b7\uf0a7\uf076\uf0d8\uf0fc\uf06c\uf0a8]+", core):
            ticks = "``" if "`" in core else "`"
            core = f"{ticks}{core}{ticks}"
        else:
            core = re.sub(r"([*_`\\])", r"\\\1", core)
            # no começo de um parágrafo, "1." ou "-" virariam lista: escapa
            if escape_start and not out:
                core = re.sub(r"^([#>+-]|\d+)(\.?)(?=\s)", lambda m: f"{m[1]}\\." if m[2] else f"\\{m[1]}", core)
            bold, italic = r["bold"] and not plain_bold, r["italic"]
            mark = "***" if bold and italic else "**" if bold else "*" if italic else ""
            core = mark + core + mark
        if r["link"]:
            core = f"[{core}]({r['link'].replace(')', '%29')})"
        out += lead + core + trail
    return re.sub(r"\s+", " ", out).strip()


def join_runs(lines: list[dict]) -> list[dict]:
    """Junta as linhas de um parágrafo, desfazendo a hifenização de fim de linha."""
    runs: list[dict] = []
    for line in lines:
        line_runs = [dict(r) for i, s in enumerate(line["segments"])
                     for r in ([{**s["runs"][0], "text": " "}] if i else []) + s["runs"]]
        if runs:
            last = runs[-1]
            first_text = line_runs[0]["text"].lstrip() if line_runs else ""
            if re.search(r"[^\W\d_]-$", last["text"].rstrip()) and _starts_lower(first_text):
                last["text"] = last["text"].rstrip()[:-1]
                line_runs[0]["text"] = first_text
            else:
                runs.append({**last, "text": " ", "link": None})
        runs.extend(line_runs)
    return runs


# ---------------------------------------------------------------------------------------------
# 7. Classificar linhas e montar os blocos
# ---------------------------------------------------------------------------------------------

def document_stats(pages: list[dict]) -> dict:
    all_lines = [l for p in pages for l in p["lines"]]
    by_size: dict[float, int] = {}
    for l in all_lines:
        k = jsround(l["size"] * 2) / 2
        by_size[k] = by_size.get(k, 0) + len(l["text"])
    body = max(by_size.items(), key=lambda kv: kv[1])[0] if by_size else 10

    # espaço normal entre linhas do texto (mediana)
    gaps = []
    for p in pages:
        for a, b in zip(p["lines"], p["lines"][1:]):
            d = b["baseline"] - a["baseline"]
            if abs(a["size"] - body) < 1 and abs(b["size"] - body) < 1 and 0 < d < body * 3:
                gaps.append(d)
    gaps.sort()
    leading = gaps[len(gaps) // 2] if gaps else body * 1.2

    def is_big(l) -> bool:
        return len(l["text"]) <= 150 and l["size"] / body >= 1.15

    sizes = sorted({jsround(l["size"]) for l in all_lines if is_big(l)}, reverse=True)
    levels = {s: min(i + 1, MAX_HEADING) for i, s in enumerate(sizes)}
    return {"body": body, "leading": leading, "is_big": is_big, "levels": levels, "bold_level": min(len(sizes) + 1, MAX_HEADING)}


def classify(line: dict, prev: dict | None, stats: dict, margin: float) -> dict:
    text = line["text"]
    runs = [r for s in line["segments"] for r in s["runs"] if r["text"].strip()]
    all_bold = bool(runs) and all(r["bold"] for r in runs)
    all_mono = bool(runs) and all(r["mono"] for r in runs)
    all_italic = bool(runs) and all(r["italic"] for r in runs)

    if all_mono and not stats["is_big"](line):
        return {"type": "code"}
    # "• texto" em letra grande (comum em slides) é item de lista, não título
    if re.match(r"[•◦▪●■►▸\uf0b7\uf0a7\uf076\uf0d8\uf0fc\uf06c\uf0a8]\s", text):
        return {"type": "list", "ordered": False}
    if stats["is_big"](line):
        return {"type": "heading", "level": stats["levels"][jsround(line["size"])]}
    if BULLET_RE.match(text):
        return {"type": "list", "ordered": False}
    if NUMBER_RE.match(text):
        # "1. Introdução" em negrito e curto é título numerado, não item de lista
        if all_bold and len(text) < 90 and not SENTENCE_END_RE.search(text):
            return {"type": "heading", "level": stats["bold_level"]}
        return {"type": "list", "ordered": True}
    gap_before = line["top"] - prev["bottom"] if prev else math.inf
    if all_bold and len(text) < 90 and not re.search(r"[.,;:]$", text) and (gap_before > stats["leading"] * 0.35 or not prev):
        return {"type": "heading", "level": stats["bold_level"]}
    if all_italic and line["x0"] > margin + stats["body"] * 1.8 and len(text) > 20:
        return {"type": "quote"}
    return {"type": "text"}


def starts_new_paragraph(line: dict, prev: dict, margin: float, right: float, stats: dict) -> bool:
    body = stats["body"]
    if abs(line["size"] - prev["size"]) > body * 0.15:
        return True
    indent, prev_indent = line["x0"] - margin, prev["x0"] - margin
    if indent > body * 0.8 and prev_indent < body * 0.4:
        return True  # recuo de primeira linha
    # linha anterior terminou bem antes da margem direita e com fim de frase
    return prev["x1"] < right - body * 5 and bool(SENTENCE_END_RE.search(prev["text"]))


def flow_to_blocks(lines: list[dict], stats: dict, page_right: float) -> list[dict]:
    blocks: list[dict] = []
    # margem esquerda do texto normal (posição mais comum de início de linha)
    starts: dict[int, int] = {}
    for l in lines:
        k = jsround(l["x0"] / 2) * 2
        starts[k] = starts.get(k, 0) + 1
    margin = sorted(starts.items(), key=lambda kv: (-kv[1], kv[0]))[0][0] if starts else 0
    right = max((l["x1"] for l in lines), default=0) or page_right

    prev = prev_kind = None
    i = 0
    while i < len(lines):
        table = detect_table(lines, i)
        if table:
            blocks.append({"type": "table", "rows": table["rows"]})
            i = table["end"]
            prev, prev_kind = lines[i - 1], {"type": "table"}
            continue
        line = lines[i]
        kind = classify(line, prev, stats, margin)
        last = blocks[-1] if blocks else None
        baseline_gap = line["baseline"] - prev["baseline"] if prev else math.inf
        close = prev is not None and 0 < baseline_gap <= stats["leading"] * 1.35 * (line["size"] / stats["body"])

        if kind["type"] == "heading":
            # título que quebrou em duas linhas
            if (last and last["type"] == "heading" and last["level"] == kind["level"] and prev_kind
                    and prev_kind["type"] == "heading" and close):
                last["lines"].append(line)
            else:
                blocks.append({"type": "heading", "level": kind["level"], "lines": [line]})
        elif kind["type"] == "code":
            if last and last["type"] == "code" and prev_kind and prev_kind["type"] == "code" and baseline_gap < stats["leading"] * 2.5:
                last["lines"].append(line)
            else:
                blocks.append({"type": "code", "lines": [line]})
        elif kind["type"] == "list":
            level = max(0, min(4, jsround((line["x0"] - margin) / (stats["body"] * 1.6))))
            blocks.append({"type": "list", "ordered": kind["ordered"], "level": level, "lines": [line], "x0": line["x0"]})
        else:
            def is_cont(t: str) -> bool:
                return bool(last) and last["type"] == t and close

            if last and last["type"] == "list" and close and line["x0"] > last["x0"] + stats["body"] * 0.4:
                last["lines"].append(line)  # continuação do item de lista (alinhada ao texto do item)
            elif kind["type"] == "quote" and is_cont("quote"):
                last["lines"].append(line)
            elif kind["type"] == "text" and is_cont("paragraph") and not starts_new_paragraph(line, prev, margin, right, stats):
                last["lines"].append(line)
            else:
                blocks.append({"type": "quote" if kind["type"] == "quote" else "paragraph", "lines": [line]})
        prev, prev_kind = line, kind
        i += 1
    return blocks


# ---------------------------------------------------------------------------------------------
# 8. Blocos -> Markdown
# ---------------------------------------------------------------------------------------------

def code_text(lines: list[dict], body: float) -> str:
    min_x = min(l["x0"] for l in lines)
    char_w = body * 0.6
    return "\n".join(" " * max(0, jsround((l["x0"] - min_x) / char_w)) + l["text"] for l in lines)


def block_to_markdown(block: dict, stats: dict) -> str:
    t = block["type"]
    if t == "heading":
        return "#" * block["level"] + " " + format_runs(join_runs(block["lines"]), plain_bold=True)
    if t == "code":
        return code_block(code_text(block["lines"], stats["body"]))
    if t == "table":
        return markdown_table([[format_runs(cell, plain_bold=i == 0) for cell in row] for i, row in enumerate(block["rows"])])
    if t == "list":
        text = format_runs(join_runs(block["lines"]))
        indent = "  " * block["level"]
        if block["ordered"]:
            m = re.match(r"^\\?\(?(\w{1,4})[.)]\s*", text)
            label = f"{m[1]}." if m and m[1].isdigit() else f"{m[1]})" if m else "1."
            if label[0].isdigit():
                return f"{indent}{label} {text[len(m[0]) if m else 0:]}"
            return f"{indent}- {text}"
        return f"{indent}- " + re.sub(rf"^\\?[{BULLETS}]\s*", "", text)
    if t == "quote":
        return "> " + format_runs(join_runs(block["lines"]))
    return format_runs(join_runs(block["lines"]), escape_start=True)


def blocks_to_markdown(blocks: list[dict], stats: dict) -> str:
    out: list[str] = []
    prev_type = None
    for block in blocks:
        md = block_to_markdown(block, stats)
        if not md.strip():
            continue
        if out:
            out.append("\n" if block["type"] == "list" and prev_type == "list" else "\n\n")
        out.append(md)
        prev_type = block["type"]
    return "".join(out)


# ---------------------------------------------------------------------------------------------
# 9. Tudo junto
# ---------------------------------------------------------------------------------------------

def convert_with_notes(path: Path, use_ocr: bool = True) -> tuple[str, list[str]]:
    notes: list[str] = []
    try:
        pdf = pdfplumber.open(path)
    except Exception as exc:
        if "password" in type(exc).__name__.lower() or "password" in repr(exc).lower():
            raise RuntimeError("PDF protegido por senha: abra com a senha e salve uma cópia sem proteção") from exc
        raise
    with pdf:
        pages = []
        for n, page in enumerate(pdf.pages, start=1):
            data = read_page(page)
            data["number"] = n
            data["lines"] = build_lines(data)
            data["page"] = page
            pages.append(data)

        removed = remove_headers_footers(pages)
        if removed:
            notes.append(f"{removed} linha(s) de cabeçalho, rodapé ou número de página removida(s)")
        stats = document_stats(pages)

        scanned: list[int] = []
        skipped: list[int] = []
        pieces: list[dict] = []
        for page in pages:
            chars = sum(len(l["text"]) for l in page["lines"])
            if chars < 15 and page["has_images"]:
                text = ocr.page_text(page["page"]) if use_ocr else None
                if text is not None:
                    scanned.append(page["number"])
                    if text.strip():
                        pieces.append({"md": text, "blocks": None})
                    continue
                if not chars:
                    skipped.append(page["number"])
                    continue
                # sem OCR: fica com o pouco texto que a página tem
            flows = order_by_columns(page["lines"])
            pieces.append({"blocks": [b for flow in flows for b in flow_to_blocks(flow, stats, page["width"])]})
    if scanned:
        notes.append(f"texto lido por OCR (imagem) na(s) página(s) {', '.join(map(str, scanned))}: confira o resultado")
    if skipped:
        why = "OCR desligado" if not use_ocr else ocr.missing_reason()
        notes.append(f"página(s) {', '.join(map(str, skipped))} parece(m) escaneada(s) e ficaram de fora ({why})")

    # parágrafo que continua na página seguinte: junta os dois
    all_blocks: list[dict] = []
    parts: list[str] = []
    for piece in pieces:
        if piece["blocks"] is None:
            if all_blocks:
                parts.append(blocks_to_markdown(all_blocks, stats))
                all_blocks = []
            parts.append(piece["md"])
            continue
        blocks = piece["blocks"]
        last = all_blocks[-1] if all_blocks else None
        first = blocks[0] if blocks else None
        if (first and last and last["type"] == "paragraph" and first["type"] == "paragraph"
                and not SENTENCE_END_RE.search(last["lines"][-1]["text"]) and _starts_lower(first["lines"][0]["text"])):
            last["lines"].extend(first["lines"])
            all_blocks.extend(blocks[1:])
        else:
            all_blocks.extend(blocks)
    if all_blocks:
        parts.append(blocks_to_markdown(all_blocks, stats))
    markdown = "\n\n".join(parts)
    if not markdown.strip():
        notes.append("nenhum texto encontrado no PDF")
    return markdown, notes


def convert(path: Path) -> str:
    return convert_with_notes(path)[0]


__all__ = ["convert", "convert_with_notes", "read_page", "build_lines"]
