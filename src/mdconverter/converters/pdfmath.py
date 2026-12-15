"""Fórmulas em PDF (equações do Word/PowerPoint e do LaTeX).

Mesmas regras do site (site/js/readers/pdf.js):

- o Office grava cada letra de fórmula duas vezes no PDF ("𝑓𝑓𝑥𝑥" para "𝑓𝑥"): desfaz;
- símbolos grandes do LaTeX (somatório, integral, raiz) vêm como letras ("P", "p"): traduz;
- acentos de fórmula (o "^" de f̂, a barra de x̄) vêm soltos: vão para depois da letra certa;
- fração pequena empilhada (1 sobre n) vira "1/n";
- subscritos e sobrescritos (xᵢ, x², limites do somatório) ficam na mesma linha, marcados como
  "sub"/"sup";
- parênteses, colchetes e barras que o Office grava só como desenho são reconhecidos pela forma.
"""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass, replace


@dataclass(eq=False)
class Item:
    """Um pedaço de texto da página, com posição (de cima para baixo) e estilo."""

    str: str
    x: float
    baseline: float
    size: float
    width: float
    family: str = ""
    bold: bool = False
    italic: bool = False
    mono: bool = False
    link: str | None = None
    script: str | None = None
    cmex: bool = False
    fraction: bool = False


def nfc(text: str) -> str:
    return unicodedata.normalize("NFC", text)


def is_math_alnum(c: str) -> bool:
    """Letras matemáticas (𝑓, 𝑥, 𝛿...: itálico, negrito, grego de fórmula)."""
    return 0x1D400 <= ord(c) <= 0x1D7FF


def plain_math(text: str) -> str:
    """Letras de fórmula viram letras comuns: dá para ler e pesquisar."""
    return nfc("".join(unicodedata.normalize("NFKC", c) if is_math_alnum(c) else c for c in text))


def _is_mark(c: str) -> bool:
    return unicodedata.category(c).startswith("M")


def _combining_only(text: str) -> bool:
    t = text.strip()
    return bool(t) and all(_is_mark(c) for c in t)


def _has_alnum(text: str) -> bool:
    return any(c.isalnum() for c in text)


# acentos "soltos" (desenhados em cima da letra) -> acento que combina com a letra
SPACING_ACCENT = {"ˆ": "̂", "^": "̂", "˜": "̃", "~": "̃", "¯": "̄", "ˉ": "̄", "˙": "̇",
                  "¨": "̈", "´": "́", "`": "̀", "ˇ": "̌", "˘": "̆", "→": "⃗", "⃗": "⃗"}
# fonte de símbolos grandes do LaTeX (cmex): não diz o que cada desenho é, então a tabela é daqui
CMEX = {"P": "∑", "X": "∑", "Q": "∏", "Y": "∏", "R": "∫", "Z": "∫", "H": "∮", "I": "∮", "S": "⋃", "[": "⋃", "T": "⋂",
        "\\": "⋂", "V": "⋀", "^": "⋀", "W": "⋁", "_": "⋁", "p": "√", "q": "√", "r": "√", "s": "√", "t": "√",
        "\x00": "(", "\x10": "(", "\x12": "(", "\x20": "(", "\x01": ")", "\x11": ")", "\x13": ")", "!": ")",
        "\x02": "[", "\x14": "[", '"': "[", "h": "[", "\x03": "]", "\x15": "]", "#": "]", "i": "]",
        "\x08": "{", "\x1A": "{", "(": "{", "n": "{", "\x09": "}", "\x1B": "}", ")": "}", "o": "}", "\x0C": "|", "\x0D": "‖"}
# fontes do TeX com a codificação antiga (OT1): o acento vem antes da letra, como um caractere
# separado ("Regress˜ao", "observa¸c˜ao")
TEX_FONT = re.compile(r"^(cm|lm|ec|tc|sf|bx)[a-z]*\d*$|^LMRoman|^LMSans", re.I)
TEX_ACCENT = {"˜": "̃", "ˆ": "̂", "¨": "̈", "´": "́", "`": "̀", "¸": "̧", "ˇ": "̌",
              "˘": "̆", "¯": "̄", "˙": "̇", "˚": "̊"}
TEX_ACCENT_RE = re.compile(r"([˜ˆ¨´`¸ˇ˘¯˙˚])\s?([^\W\d_])")
MATH_FONT = re.compile(r"math", re.I)


def _overlap_x(a: Item, b: Item) -> float:
    return max(0.0, min(a.x + a.width, b.x + b.width) - max(a.x, b.x))


def fix_math(items: list[Item]) -> None:
    for it in items:
        if TEX_FONT.search(it.family) and TEX_ACCENT_RE.search(it.str):
            it.str = nfc(TEX_ACCENT_RE.sub(lambda m: ("i" if m[2] == "ı" else m[2]) + TEX_ACCENT[m[1]], it.str))

    # acento no fim de um pedaço, desenhado em cima da primeira letra do pedaço seguinte
    for it in items:
        chars = list(it.str)
        if not chars:
            continue
        comb = TEX_ACCENT.get(chars[-1]) or SPACING_ACCENT.get(chars[-1])
        if not comb or (len(chars) < 2 and not TEX_FONT.search(it.family)):
            continue
        w = it.width / len(chars)
        a0, a1 = it.x + it.width - w, it.x + it.width
        nxt = next((b for b in items if b is not it and b.str[:1].isalpha() and abs(b.baseline - it.baseline) < it.size * 0.6
                    and a0 - it.size * 0.6 < b.x < a1 - w * 0.2), None)
        if nxt is None:
            continue
        it.str = "".join(chars[:-1])  # a largura fica: o pedaço seguinte começa por baixo do acento
        nc = list(nxt.str)
        nc[0] = ("i" if nc[0] == "ı" else nc[0]) + comb
        nxt.str = nfc("".join(nc))

    for it in items:
        if re.search("cmex", it.family, re.I) and len(it.str) == 1 and it.str in CMEX:
            it.str, it.cmex = CMEX[it.str], True
            continue
        if not any(is_math_alnum(c) for c in it.str):
            continue
        # duplicação: toda sequência de letras matemáticas iguais tem tamanho par
        runs: list[list] = []
        for c in it.str:
            if runs and runs[-1][0] == c:
                runs[-1][1] += 1
            else:
                runs.append([c, 1])
        if all(n % 2 == 0 for c, n in runs if is_math_alnum(c)):
            it.str = "".join(c * (n // 2 if is_math_alnum(c) else n) for c, n in runs)

    # acentos soltos: entram depois da letra que fica embaixo deles
    for i in range(len(items) - 1, -1, -1):
        mark = items[i]
        t = mark.str.strip()
        combining = _combining_only(mark.str)
        spacing = not combining and t in SPACING_ACCENT and mark.width < mark.size
        if not combining and not spacing:
            continue
        x = mark.x + mark.width / 2
        base = next((b for b in items if b is not mark and _has_alnum(b.str) and b.x - 1 <= x <= b.x + b.width + 1
                     and abs(b.baseline - mark.baseline) < max(b.size, mark.size) * 0.6
                     and (combining or _overlap_x(b, mark) > min(b.width, mark.width) * 0.4)), None)
        if base is None:
            if combining:
                mark.str = t
            continue
        chars = list(base.str)
        k = min(len(chars) - 1, max(0, int((x - base.x) / (base.width or 1) * len(chars))))
        while k > 0 and not chars[k].strip():  # nunca em cima de um espaço
            k -= 1
        chars[k] += t if combining else SPACING_ACCENT[t]
        base.str = nfc("".join(chars))
        del items[i]

    def row_at(y: float, x: float, min_size: float) -> Item | None:
        """A linha de texto normal mais próxima de uma altura y (perto de x)."""
        best = None
        for m in items:
            if m.cmex or m.size < min_size or not m.str.strip() or abs(m.x - x) > m.size * 15:
                continue
            if best is None or abs(m.baseline - y) < abs(best.baseline - y):
                best = m
        return best if best is not None and abs(best.baseline - y) < best.size * 0.6 else None

    def has_base(x: float, size: float) -> bool:
        """Há uma letra maior colada à esquerda? (então o que está em cima e embaixo são índices)"""
        return any(m.size > size * 1.15 and m.str.strip() and abs(m.x + m.width - x) < 1.5 for m in items)

    # fração empilhada: um pedaço pequeno acima e outro abaixo da linha, na mesma posição
    i = 0
    while i < len(items):
        a = items[i]
        if not a.str.strip() or a.cmex:
            i += 1
            continue
        j = next((k for k, b in enumerate(items) if b is not a and b.str.strip() and not b.cmex
                  and max(a.size, b.size) * 0.5 < b.baseline - a.baseline < max(a.size, b.size) * 2
                  and _overlap_x(a, b) > min(a.width, b.width) * 0.6), -1)
        if j < 0:
            i += 1
            continue
        b = items[j]
        ref = row_at((a.baseline + b.baseline) / 2, a.x, max(a.size, b.size) * 1.1)
        if (ref is None or a.baseline > ref.baseline - ref.size * 0.15 or b.baseline < ref.baseline + ref.size * 0.05
                or has_base(min(a.x, b.x), max(a.size, b.size))):
            i += 1
            continue

        def wrap(t: str) -> str:
            t = t.strip()
            return t if re.fullmatch(r"[\w.]+", t) and "_" not in t else f"({t})"

        x0 = min(a.x, b.x)
        a.str = f"{wrap(a.str)}/{wrap(b.str)}"
        a.width = max(a.x + a.width, b.x + b.width) - x0
        a.x, a.baseline, a.size, a.fraction = x0, ref.baseline, ref.size, True
        del items[j]
        if j < i:
            i -= 1
        i += 1

    # símbolo grande (somatório, raiz): o desenho fica pendurado abaixo da linha de base; volta para
    # a linha de texto mais próxima do centro dele
    for it in items:
        if it.cmex:
            ref = row_at(it.baseline + it.size * 0.5, it.x, it.size * 0.9)
            if ref is not None:
                it.baseline = ref.baseline

    # subscrito/sobrescrito: letra menor logo depois de uma maior (ou de um somatório), um pouco
    # abaixo/acima da linha; o que vem colado num subscrito, do mesmo tamanho e altura, também é
    original = {id(it): it.baseline for it in items}
    ordered = sorted((it for it in items if it.str.strip()), key=lambda it: it.x)
    for it in ordered:
        main = next((m for m in ordered if m is not it and not m.script and not m.fraction
                     and m.size * 0.45 <= it.size <= m.size * 0.85
                     and abs(original[id(it)] - m.baseline) < m.size * 0.75
                     and m.x + m.width - m.size * 0.15 <= it.x <= m.x + m.width + m.size * 0.4), None)
        if main is not None:
            shift = original[id(it)] - main.baseline
            if shift > main.size * 0.1:
                it.script = "sub"
            elif shift < -main.size * 0.2:
                it.script = "sup"
            if it.script:
                it.baseline = main.baseline
                continue
        prev = next((p for p in ordered if p.script and abs(p.x + p.width - it.x) < 1 and abs(p.size - it.size) < 0.5
                     and abs(original[id(p)] - original[id(it)]) < 1), None)
        if prev is not None:
            it.script, it.baseline = prev.script, prev.baseline


# ---------------------------------------------------------------------------------------------
# Parênteses, colchetes e barras desenhados (fórmulas do Office)
# ---------------------------------------------------------------------------------------------

def has_math_font(items: list[Item]) -> bool:
    return any(MATH_FONT.search(it.family) for it in items)


def fix_delimiters(image, scale: float, items: list[Item]) -> None:
    """``image``: a página desenhada (PIL, RGB) na escala ``scale``."""
    math = sorted((it for it in items if MATH_FONT.search(it.family) and not it.script), key=lambda it: (it.baseline, it.x))
    bands: list[dict] = []
    for it in math:
        b = next((g for g in bands if abs(g["baseline"] - it.baseline) < it.size * 0.3
                  and it.x < g["x1"] + it.size * 3 and it.x + it.width > g["x0"] - it.size * 3), None)
        if b:
            b["x0"], b["x1"], b["size"] = min(b["x0"], it.x), max(b["x1"], it.x + it.width), max(b["size"], it.size)
        else:
            bands.append({"baseline": it.baseline, "size": it.size, "x0": it.x, "x1": it.x + it.width})

    done: set[tuple[int, int]] = set()  # traço já usado (as faixas de linhas vizinhas se sobrepõem)
    for band in bands:
        s = band["size"]
        X0, X1 = max(0, int((band["x0"] - s) * scale)), min(image.width, int((band["x1"] + s) * scale) + 1)
        Y0, Y1 = max(0, int((band["baseline"] - s * 1.6) * scale)), min(image.height, int((band["baseline"] + s * 0.8) * scale) + 1)
        W, H = X1 - X0, Y1 - Y0
        if W < 4 or H < 4:
            continue
        data = list(image.crop((X0, Y0, X1, Y1)).getdata())
        # fundo: o tom mais comum; tinta: o que é bem diferente dele
        counts: dict[int, int] = {}
        for px in data[::4]:
            k = (px[0] >> 4) << 8 | (px[1] >> 4) << 4 | px[2] >> 4
            counts[k] = counts.get(k, 0) + 1
        top = max(counts, key=counts.get)
        bg = ((top >> 8) * 16 + 8, ((top >> 4) & 15) * 16 + 8, (top & 15) * 16 + 8)
        ink = bytearray(1 if ((p[0] - bg[0]) ** 2 + (p[1] - bg[1]) ** 2 + (p[2] - bg[2]) ** 2) > 110 ** 2 else 0 for p in data)
        seen = bytearray(W * H)
        for p0 in range(W * H):
            if not ink[p0] or seen[p0]:
                continue
            stack, pixels = [p0], []
            seen[p0] = 1
            while stack:
                p = stack.pop()
                pixels.append(p)
                x, y = p % W, p // W
                for dy in (-1, 0, 1):
                    for dx in (-1, 0, 1):
                        nx, ny = x + dx, y + dy
                        if 0 <= nx < W and 0 <= ny < H:
                            q = ny * W + nx
                            if ink[q] and not seen[q]:
                                seen[q] = 1
                                stack.append(q)
            xs = [p % W for p in pixels]
            ys = [p // W for p in pixels]
            min_x, max_x, min_y, max_y = min(xs), max(xs), min(ys), max(ys)
            w, h = max_x - min_x + 1, max_y - min_y + 1
            if h < s * scale * 0.85 or w > s * scale * 0.4 or h / w < 2.5:
                continue  # não é alto e fino
            if min_y == 0 or max_y == H - 1:
                continue  # cortado pela faixa: é de outra linha
            cy = Y0 / scale + (min_y + max_y) / 2 / scale
            if not band["baseline"] - s * 0.8 <= cy <= band["baseline"] + s * 0.2:
                continue  # centro fora desta linha
            key = (X0 + min_x, Y0 + min_y)
            if key in done:
                continue
            sym = _delimiter_shape(pixels, W, min_x, min_y, w, h)
            if not sym:
                continue
            done.add(key)
            _place_delimiter(items, sym, (X0 + min_x) / scale, w / scale, band)


def _delimiter_shape(pixels: list[int], W: int, min_x: int, min_y: int, w: int, h: int) -> str | None:
    """"(", ")", "[", "]" ou "|" pela forma do traço; None se não parecer nenhum."""

    def zone(lo_f: float, hi_f: float):
        # nas linhas da faixa (topo, meio, base): a parte mais larga da tinta
        lo: dict[int, int] = {}
        hi: dict[int, int] = {}
        for p in pixels:
            x, y = p % W, p // W - min_y
            if y < lo_f * h or y > hi_f * h:
                continue
            lo[y] = min(lo.get(y, x), x)
            hi[y] = max(hi.get(y, x), x)
        best = None
        for y, left in lo.items():
            span = hi[y] - left + 1
            if best is None or span > best[0]:
                best = (span, (left + hi[y]) / 2 - min_x)
        return best

    t, m, b = zone(0, 0.15), zone(0.45, 0.55), zone(0.85, 1)
    if not t or not m or not b:
        return None
    if w <= max(3, h * 0.12) and abs(t[1] - b[1]) <= max(1.5, w * 0.5):
        return "|"
    # colchete: pontas retas em cima e embaixo, haste de um lado só
    if t[0] >= w * 0.7 and b[0] >= w * 0.7 and m[0] <= w * 0.5:
        return "[" if m[1] < w / 2 else "]"
    # parêntese: o meio fica para um lado das pontas
    tol = w * 0.18
    if m[1] < t[1] - tol and m[1] < b[1] - tol:
        return "("
    if m[1] > t[1] + tol and m[1] > b[1] + tol:
        return ")"
    return None


def _place_delimiter(items: list[Item], sym: str, x0: float, width: float, band: dict) -> None:
    """Põe o símbolo no lugar do espaço que está naquela posição, ou cria um pedaço novo."""
    x = x0 + width / 2
    best, best_dist = None, band["size"] * 0.35
    for it in items:
        if not MATH_FONT.search(it.family) or abs(it.baseline - band["baseline"]) > band["size"] * 0.6:
            continue
        w = (it.width or 0) / max(1, len(it.str))
        for k, c in enumerate(it.str):
            if c == " ":
                d = abs(it.x + w * (k + 0.5) - x)
                if d < best_dist:
                    best_dist, best = d, (it, k)
    if best:
        it, k = best
        it.str = it.str[:k] + sym + it.str[k + 1:]
        if len(it.str) == 1:  # o pedaço era só o "espaço": fica com a posição do desenho e o tamanho da fórmula
            it.x, it.width, it.baseline, it.size, it.script = x0, width, band["baseline"], band["size"], None
        return
    ref = next((it for it in items if MATH_FONT.search(it.family) and abs(it.baseline - band["baseline"]) < band["size"] * 0.3), None)
    new = replace(ref, str=sym) if ref else Item(sym, x0, band["baseline"], band["size"], width)
    new.x, new.width, new.baseline, new.size, new.script, new.link = x0, width, band["baseline"], band["size"], None, None
    new.cmex = new.fraction = False
    items.append(new)
