"""OCR (texto de imagem) com o Tesseract, para PDFs escaneados e fotos.

É opcional: precisa do programa ``tesseract`` instalado e dos pacotes do grupo ``ocr``
(``pip install ".[ocr]"``). Sem eles, as páginas escaneadas ficam de fora, com um aviso.

Antes de ler, a imagem é preparada como no site (site/js/readers/ocr.js), como um scanner faria:

1. tira sombra, papel amarelado e fundo escuro em volta da folha (fica preto no branco);
2. mede a inclinação das linhas de texto e endireita a página (foto torta ou deitada);
3. recorta na área do texto e apaga o que sobrou da borda da folha;
4. se a leitura vier fraca, tenta a imagem original e as outras orientações, e fica com a melhor.
"""

from __future__ import annotations

import math
import re
import shutil
from functools import lru_cache

MAX_SIDE = 3200  # o leitor não ganha nada com imagens maiores, só fica lento
GOOD_CONFIDENCE = 70


@lru_cache(maxsize=1)
def _engine():
    try:
        import numpy  # noqa: F401
        import pytesseract
    except ImportError:
        return None
    if not shutil.which("tesseract") and not getattr(pytesseract.pytesseract, "tesseract_cmd", None):
        return None
    try:
        pytesseract.get_tesseract_version()
    except Exception:
        return None
    return pytesseract


def available() -> bool:
    return _engine() is not None


def missing_reason() -> str:
    try:
        import numpy  # noqa: F401
        import pytesseract  # noqa: F401
    except ImportError:
        return 'para ler, instale o OCR: pip install ".[ocr]" e o programa Tesseract'
    return "para ler, instale o programa Tesseract (https://tesseract-ocr.github.io)"


@lru_cache(maxsize=1)
def _languages() -> str:
    try:
        langs = set(_engine().get_languages(config=""))
    except Exception:
        langs = set()
    return "+".join(l for l in ("por", "eng") if l in langs) or "eng"


# ---------------------------------------------------------------------------------------------
# Preparo da imagem
# ---------------------------------------------------------------------------------------------

def flatten(image):
    """Tons de cinza com a iluminação corrigida: cada pixel dividido pelo "papel" em volta dele."""
    import numpy as np
    from PIL import Image

    image = image.convert("RGBA")
    white = Image.new("RGBA", image.size, "white")  # imagens com transparência
    image = Image.alpha_composite(white, image).convert("L")
    scale = min(1, MAX_SIDE / max(image.size))
    if scale < 1:
        image = image.resize((round(image.width * scale), round(image.height * scale)), Image.LANCZOS)
    gray = np.asarray(image, dtype=np.float32)
    H, W = gray.shape

    # "papel": o tom mais claro de cada quadradinho (percentil 90: ignora ruído claro)
    cell = max(16, round(max(W, H) / 40))
    gw, gh = math.ceil(W / cell), math.ceil(H / cell)
    padded = np.full((gh * cell, gw * cell), np.nan, dtype=np.float32)
    padded[:H, :W] = gray
    blocks = padded.reshape(gh, cell, gw, cell)[:, ::2, :, ::2].transpose(0, 2, 1, 3).reshape(gh, gw, -1)
    paper = np.nan_to_num(np.nanpercentile(blocks, 90, axis=2, method="lower"), nan=255)
    # o papel nunca é mais escuro que o dos vizinhos: maior entre os vizinhos, suavizado
    p = np.pad(paper, 1, mode="edge")
    stack = np.stack([p[dy:dy + gh, dx:dx + gw] for dy in range(3) for dx in range(3)])
    smooth = 0.5 * stack.max(axis=0) + 0.5 * stack.mean(axis=0)
    # interpolação bilinear entre os centros dos quadradinhos
    fx = np.clip(np.arange(W) / cell - 0.5, 0, gw - 1)
    fy = np.clip(np.arange(H) / cell - 0.5, 0, gh - 1)
    x0, y0 = np.floor(fx).astype(int), np.floor(fy).astype(int)
    x1, y1 = np.minimum(gw - 1, x0 + 1), np.minimum(gh - 1, y0 + 1)
    tx, ty = (fx - x0)[None, :], (fy - y0)[:, None]
    a = smooth[y0][:, x0] * (1 - tx) + smooth[y0][:, x1] * tx
    b = smooth[y1][:, x0] * (1 - tx) + smooth[y1][:, x1] * tx
    bg = np.maximum(40, a * (1 - ty) + b * ty)
    return np.minimum(255, gray / bg * 255).astype(np.float32)


def _box_sum(m, k: int):
    """Soma de cada janela (2k+1)x(2k+1) em volta de cada ponto (recortada na borda)."""
    import numpy as np

    h, w = m.shape
    integral = np.zeros((h + 1, w + 1), dtype=np.int64)
    integral[1:, 1:] = m.astype(np.int64).cumsum(0).cumsum(1)
    ys, xs = np.arange(h), np.arange(w)
    y0, y1 = np.clip(ys - k, 0, h), np.clip(ys + k + 1, 0, h)
    x0, x1 = np.clip(xs - k, 0, w), np.clip(xs + k + 1, 0, w)
    return (integral[y1][:, x1] - integral[y0][:, x1] - integral[y1][:, x0] + integral[y0][:, x0])


def text_points(gray):
    """Pontos de texto: os pixels escuros, tirando as áreas escuras grossas (borda da folha, faixa
    de sombra, foto, caixa preta), porque o traço de uma letra é fino."""
    import numpy as np

    H, W = gray.shape
    step = max(1, round(max(W, H) / 900))
    dark = gray[::step, ::step] < 150
    k = max(2, round(max(W, H) / 150 / step))
    thick = dark & (_box_sum(dark, k) >= (2 * k + 1) ** 2 * 0.9)
    thick[:k, :] = thick[-k:, :] = False
    thick[:, :k] = thick[:, -k:] = False
    keep = dark & (_box_sum(thick, 2 * k) == 0)  # a borda de uma sombra é esfumada: folga dobrada
    ys, xs = np.nonzero(keep)
    return np.stack([xs * step, ys * step], axis=1).astype(np.float64), step


def skew_angle(pts, step: int, W: int, H: int) -> tuple[float, float]:
    """Inclinação do texto (graus): o ângulo em que os pontos escuros formam as linhas mais
    "nítidas". Testa também 90°, para foto deitada. Devolve o mais provável e a alternativa."""
    import numpy as np

    if len(pts) < 100 or len(pts) > (W / step) * (H / step) * 0.5:
        return 0.0, 90.0  # vazio ou quase tudo escuro (foto)
    cx, cy, R = W / 2, H / 2, math.hypot(W, H) / 2
    bin_ = max(2, max(W, H) / 250)  # ~1/3 da altura de uma linha de texto comum
    nb = math.ceil(2 * R / bin_) + 2
    dx, dy = pts[:, 0] - cx, pts[:, 1] - cy

    def score(deg: float) -> float:
        t = math.radians(deg)
        idx = ((-dx * math.sin(t) + dy * math.cos(t) + R) / bin_).astype(int)
        hist = np.bincount(idx, minlength=nb).astype(np.float64)
        # uma faixa muito cheia é uma borda reta, não uma linha de texto: limita o peso de cada faixa
        filled = np.sort(hist[hist > 0])
        cap = (filled[int(len(filled) * 0.9)] if len(filled) else 1) * 1.5
        v = np.minimum(hist, cap)
        return float(np.sum(np.diff(np.concatenate([[0.0], v])) ** 2))

    def search(lo: float, hi: float, by: float) -> tuple[float, float]:
        best, best_score = lo, -1.0
        for a in np.arange(lo, hi + 1e-9, by):
            s = score(a)
            if s > best_score:
                best, best_score = float(a), s
        return best, best_score

    def refine(coarse: tuple[float, float]) -> tuple[float, float]:
        a, s = search(coarse[0] - 1, coarse[0] + 1, 0.1)
        return (0.0 if abs(a) < 0.3 else round(a, 1)), s

    flat, side = refine(search(-20, 20, 1)), refine(search(70, 110, 1))
    # deitada só com folga: letras altas e estreitas também formam "colunas" bem marcadas
    return (side[0], flat[0]) if side[1] > flat[1] * 1.5 else (flat[0], side[0])


def _clear_edges(arr):
    """Pinta de branco o escuro que encosta na borda da imagem (o que sobrou da borda da folha)."""
    import numpy as np

    dark = arr < 170
    reach = np.zeros_like(dark)
    reach[0, :], reach[-1, :], reach[:, 0], reach[:, -1] = dark[0, :], dark[-1, :], dark[:, 0], dark[:, -1]
    if not reach.any():
        return arr
    for _ in range(4000):  # espalha pelo escuro ligado à borda, até parar de crescer
        grown = reach.copy()
        grown[1:, :] |= reach[:-1, :]
        grown[:-1, :] |= reach[1:, :]
        grown[:, 1:] |= reach[:, :-1]
        grown[:, :-1] |= reach[:, 1:]
        grown &= dark
        if (grown == reach).all():
            break
        reach = grown
    out = arr.copy()
    out[reach] = 255
    return out


def _straightened(gray, pts, deg: float):
    """Página girada (graus, anti-horário) e recortada na área do texto, com uma margem."""
    import numpy as np
    from PIL import Image

    H, W = gray.shape
    image = Image.fromarray(gray.astype(np.uint8), "L")
    if deg:
        image = image.rotate(deg, resample=Image.BICUBIC, expand=True, fillcolor=255)
    if len(pts) < 100:
        return image
    t = math.radians(deg)
    dx, dy = pts[:, 0] - W / 2, pts[:, 1] - H / 2
    x = dx * math.cos(t) + dy * math.sin(t) + image.width / 2
    y = -dx * math.sin(t) + dy * math.cos(t) + image.height / 2
    m = max(image.size) * 0.025
    x0, y0 = max(0, math.floor(x.min() - m)), max(0, math.floor(y.min() - m))
    x1, y1 = min(image.width, math.ceil(x.max() + m)), min(image.height, math.ceil(y.max() + m))
    if (x1 - x0) * (y1 - y0) > image.width * image.height * 0.95:
        return image
    cropped = np.asarray(image.crop((x0, y0, x1, y1)), dtype=np.uint8)
    return Image.fromarray(_clear_edges(cropped).astype(np.uint8), "L")


def prepare(image):
    """Imagem pronta para o OCR e uma função para as outras orientações prováveis (``make(i)``:
    0 = a melhor; 1 = a alternativa; 2 e 3 = as mesmas de cabeça para baixo)."""
    gray = flatten(image)
    pts, step = text_points(gray)
    best, alt = skew_angle(pts, step, gray.shape[1], gray.shape[0])
    angles = [best, alt, best + 180, alt + 180]
    return lambda i: _straightened(gray, pts, angles[i])


# ---------------------------------------------------------------------------------------------
# Leitura
# ---------------------------------------------------------------------------------------------

def _read(image) -> tuple[str, float]:
    """Texto (linhas e parágrafos) e confiança média do Tesseract (0-100)."""
    engine = _engine()
    data = engine.image_to_data(image, lang=_languages(), output_type=engine.Output.DICT)
    paragraphs: dict[tuple, dict[tuple, list[str]]] = {}
    confs, weights = 0.0, 0
    for i, word in enumerate(data["text"]):
        conf = float(data["conf"][i])
        if conf < 0 or not word.strip():
            continue
        par = (data["page_num"][i], data["block_num"][i], data["par_num"][i])
        line = (*par, data["line_num"][i])
        paragraphs.setdefault(par, {}).setdefault(line, []).append(word)
        confs += conf * len(word)
        weights += len(word)
    text = "\n\n".join("\n".join(" ".join(words) for words in lines.values()) for lines in paragraphs.values())
    return text, (confs / weights if weights else 0.0)


def image_text(image) -> str | None:
    """Markdown com o texto da imagem (PIL), ou None se o OCR não estiver instalado."""
    if _engine() is None:
        return None
    make = prepare(image)
    best = _read(make(0))
    # leitura ruim: a preparação pode ter atrapalhado (texto claro em caixa escura, desenho
    # colorido), ou a página está deitada ou de cabeça para baixo. Tenta as outras.
    for attempt in (lambda: image.convert("L"), lambda: make(2), lambda: make(1), lambda: make(3)):
        if best[1] >= GOOD_CONFIDENCE:
            break
        result = _read(attempt())
        if result[1] > best[1]:
            best = result
    return ocr_text_to_markdown(best[0])


def page_text(page, resolution: int = 180) -> str | None:
    """Texto de uma página de PDF (pdfplumber) desenhada como imagem."""
    if not available():
        return None
    return image_text(page.to_image(resolution=resolution).original)


def ocr_text_to_markdown(text: str) -> str:
    """Linhas longas seguidas formam um parágrafo; linhas curtas (formulários, listas, endereços)
    ficam separadas, como no original."""
    out: list[str] = []
    for chunk in re.split(r"\n\s*\n", text):
        lines = [l.strip() for l in chunk.split("\n") if l.strip()]
        if not lines:
            continue
        longest = max(len(l) for l in lines)
        current = ""
        for i, line in enumerate(lines):
            prev = lines[i - 1] if i else None
            joinable = prev is not None and len(prev) >= longest * 0.7 and longest > 40 and not re.search(r"[.!?:]$", prev)
            if joinable:
                if re.search(r"[^\W\d_]-$", current) and line[:1].islower():
                    current = current[:-1] + line
                else:
                    current = f"{current} {line}"
            else:
                if current:
                    out.append(current)
                current = line
        if current:
            out.append(current)
    return "\n\n".join(re.sub(r"^[•◦▪●■]\s*", "- ", p) for p in out)
