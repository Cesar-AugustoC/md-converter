"""Testes dos formatos e recursos novos: PDF com layout (colunas, tabela, fórmulas), PowerPoint,
planilhas, EPUB, JSON, código, Word formatado à mão e OCR. Os arquivos são criados na hora."""

import datetime as dt
import zipfile

import pytest

from mdconverter import convert, convert_file
from mdconverter.cli import main
from mdconverter.converters import ocr

LOREM = ("o texto desta coluna continua por varias linhas seguidas para formar um paragrafo "
         "comprido o bastante para ocupar a largura inteira da coluna").split()


def _wrap(words, width):
    lines, cur = [], ""
    for w in words:
        if len(cur) + len(w) + 1 > width:
            lines.append(cur)
            cur = w
        else:
            cur = f"{cur} {w}".strip()
    return lines + [cur]


@pytest.fixture
def layout_pdf(tmp_path):
    """3 páginas com cabeçalho e número de página; a 1ª tem negrito, link, código e tabela; a 2ª
    tem duas colunas."""
    from reportlab.lib.pagesizes import A4
    from reportlab.pdfgen import canvas

    path = tmp_path / "relatorio.pdf"
    c = canvas.Canvas(str(path), pagesize=A4)
    for n in (1, 2, 3):
        c.setFont("Helvetica", 9)
        c.drawString(72, 810, "Empresa Exemplo · Relatório")
        c.drawString(290, 30, str(n))
        if n == 1:
            c.setFont("Helvetica-Bold", 20)
            c.drawString(72, 740, "Resultados")
            c.setFont("Helvetica", 11)
            c.drawString(72, 710, "Os números mostram")
            c.setFont("Helvetica-Bold", 11)
            c.drawString(72 + c.stringWidth("Os números mostram ", "Helvetica", 11), 710, "aumento de 18%")
            c.setFont("Helvetica", 11)
            c.drawString(72, 680, "Veja o site.")
            c.linkURL("https://exemplo.com", (72, 676, 130, 690))
            c.setFont("Courier", 10)
            c.drawString(72, 650, "python gerar.py --ano 2026")
            c.setFont("Helvetica-Bold", 11)
            for x, t in zip((72, 200, 320), ("Região", "Vendas", "Meta")):
                c.drawString(x, 610, t)
            c.setFont("Helvetica", 11)
            for y, row in ((594, ("Sul", "1.200", "1.000")), (578, ("Norte", "800", "900"))):
                for x, t in zip((72, 200, 320), row):
                    c.drawString(x, y, t)
        elif n == 2:
            c.setFont("Helvetica", 10)
            left = _wrap(["Esquerda:", *LOREM * 4], 38)
            right = _wrap(["Direita:", *LOREM * 4], 38)
            for i, (a, b) in enumerate(zip(left, right)):
                c.drawString(72, 760 - i * 14, a)
                c.drawString(320, 760 - i * 14, b)
        else:
            c.setFont("Helvetica", 11)
            c.drawString(72, 760, "Fim do relatório.")
        c.showPage()
    c.save()
    return path


def test_pdf_layout(layout_pdf):
    result = convert(layout_pdf)
    md = result.markdown
    assert md.startswith("# Resultados\n")
    assert "Os números mostram **aumento de 18%**" in md
    assert "[Veja o site.](https://exemplo.com)" in md
    assert "```\npython gerar.py --ano 2026\n```" in md
    assert "| Região | Vendas | Meta |\n| --- | --- | --- |\n| Sul | 1.200 | 1.000 |" in md
    # duas colunas: a esquerda inteira antes da direita
    assert md.index("Esquerda:") < md.index("Direita:")
    assert "Esquerda: o texto desta coluna continua" in md
    # cabeçalho e número de página repetidos saem
    assert "Empresa Exemplo" not in md
    assert any("cabeçalho" in n for n in result.notes)


def test_pdf_sub_and_superscript(tmp_path):
    from reportlab.pdfgen import canvas

    path = tmp_path / "formula.pdf"
    c = canvas.Canvas(str(path))
    c.setFont("Times-Roman", 12)
    c.drawString(72, 700, "A energia é E = mc")
    x = 72 + c.stringWidth("A energia é E = mc", "Times-Roman", 12)
    c.setFont("Times-Roman", 8)
    c.drawString(x, 705, "2")
    c.setFont("Times-Roman", 12)
    c.drawString(72, 680, "e o valor x")
    x = 72 + c.stringWidth("e o valor x", "Times-Roman", 12)
    c.setFont("Times-Roman", 8)
    c.drawString(x, 677, "i")
    c.save()
    md = convert_file(path)
    assert "E = mc²" in md
    assert "valor xᵢ" in md


def test_pptx(tmp_path):
    from pptx import Presentation
    from pptx.util import Inches

    prs = Presentation()
    s1 = prs.slides.add_slide(prs.slide_layouts[0])
    s1.shapes.title.text = "Planejamento"
    s1.placeholders[1].text = "Reunião de diretoria"
    s2 = prs.slides.add_slide(prs.slide_layouts[1])
    s2.shapes.title.text = "Metas"
    body = s2.placeholders[1].text_frame
    body.text = "Crescer 20%"
    sub = body.add_paragraph()
    sub.text, sub.level = "Novos mercados", 1
    table = s2.shapes.add_table(2, 2, Inches(1), Inches(4), Inches(4), Inches(1)).table
    for (r, col), t in {(0, 0): "Item", (0, 1): "Valor", (1, 0): "A", (1, 1): "10"}.items():
        table.cell(r, col).text = t
    s2.notes_slide.notes_text_frame.text = "Citar o orçamento."
    path = tmp_path / "apresentacao.pptx"
    prs.save(path)

    md = convert_file(path)
    assert md.startswith("## Slide 1 — Planejamento\n\n*Reunião de diretoria*\n\n---\n\n## Slide 2 — Metas")
    assert "- Crescer 20%\n  - Novos mercados" in md
    assert "| Item | Valor |\n| --- | --- |\n| A | 10 |" in md
    assert "> **Notas:** Citar o orçamento." in md


def test_xlsx_and_csv(tmp_path):
    from openpyxl import Workbook

    wb = Workbook()
    ws = wb.active
    ws.title = "Vendas"
    ws.append(["Produto", "Qtd", "Data"])
    ws.append(["Café", 10, dt.datetime(2026, 3, 1)])
    wb.create_sheet("Resumo").append(["Total", 10])
    path = tmp_path / "vendas.xlsx"
    wb.save(path)
    md = convert_file(path)
    assert "## Vendas\n\n| Produto | Qtd | Data |\n| --- | --- | --- |\n| Café | 10 | 01/03/2026 |" in md
    assert "## Resumo" in md

    csv_path = tmp_path / "dados.csv"
    csv_path.write_text("nome;cidade\nAna;São Paulo\n", encoding="utf-8")
    assert convert_file(csv_path) == "| nome | cidade |\n| --- | --- |\n| Ana | São Paulo |\n"


def test_epub(tmp_path):
    path = tmp_path / "livro.epub"
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("mimetype", "application/epub+zip")
        z.writestr("META-INF/container.xml", '<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container">'
                   '<rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>')
        z.writestr("OEBPS/content.opf", '<?xml version="1.0"?><package xmlns="http://www.idpf.org/2007/opf" '
                   'xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>Meu Livro</dc:title></metadata>'
                   '<manifest><item id="c1" href="cap1.xhtml"/><item id="c2" href="cap2.xhtml"/></manifest>'
                   '<spine><itemref idref="c1"/><itemref idref="c2"/></spine></package>')
        z.writestr("OEBPS/cap1.xhtml", '<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><body>'
                   "<h2>Capítulo 1</h2><p>Era uma vez.</p></body></html>")
        z.writestr("OEBPS/cap2.xhtml", '<html><body><h2>Capítulo 2</h2><p><em>Fim</em>.</p></body></html>')
    assert convert_file(path) == "# Meu Livro\n\n## Capítulo 1\n\nEra uma vez.\n\n## Capítulo 2\n\n*Fim*.\n"


def test_json_and_code(tmp_path):
    data = tmp_path / "dados.json"
    data.write_text('[{"id": 1, "nome": "Ana"}, {"id": 2, "nome": "Bruno"}]', encoding="utf-8")
    assert convert_file(data) == "| id | nome |\n| --- | --- |\n| 1 | Ana |\n| 2 | Bruno |\n"
    code = tmp_path / "ola.py"
    code.write_text("print('olá')\n", encoding="utf-8")
    assert convert_file(code) == "```python\nprint('olá')\n```\n"


def test_docx_hand_formatted(tmp_path):
    from docx import Document
    from docx.shared import Pt

    doc = Document()
    title = doc.add_paragraph().add_run("Manual do Usuário")
    title.bold, title.font.size = True, Pt(20)
    doc.add_paragraph().add_run("Instalação").bold = True
    p = doc.add_paragraph("Execute ")
    p.add_run("npm install").font.name = "Consolas"
    p.add_run(" no terminal.")
    path = tmp_path / "manual.docx"
    doc.save(path)
    result = convert(path)
    assert result.markdown == "# Manual do Usuário\n\n## Instalação\n\nExecute `npm install` no terminal.\n"
    assert any("formatados à mão" in n for n in result.notes)


@pytest.mark.skipif(not ocr.available(), reason="OCR (Tesseract) não instalado")
def test_image_ocr_rotated(tmp_path):
    from PIL import Image, ImageDraw, ImageFont

    image = Image.new("RGB", (1400, 500), "white")
    draw = ImageDraw.Draw(image)
    font = ImageFont.load_default(size=48)
    for i, line in enumerate(["Nota fiscal de servico", "Cliente: Maria da Silva", "Valor total: R$ 1.250,00"]):
        draw.text((60, 60 + i * 120), line, fill="black", font=font)
    path = tmp_path / "foto.png"
    image.rotate(90, expand=True).save(path)  # foto deitada
    result = convert(path)
    assert "Maria da Silva" in result.markdown
    assert "1.250,00" in result.markdown


def test_cli_notes_and_quiet(layout_pdf, capsys):
    assert main([str(layout_pdf), "--stdout", "--no-ocr"]) == 0
    captured = capsys.readouterr()
    assert captured.out.startswith("# Resultados")
    assert "cabeçalho" in captured.err
    assert main([str(layout_pdf), "--stdout", "-q"]) == 0
    assert capsys.readouterr().err == ""


def test_cli_same_name_different_formats(tmp_path):
    (tmp_path / "nota.txt").write_text("texto", encoding="utf-8")
    (tmp_path / "nota.html").write_text("<p>html</p>", encoding="utf-8")
    out = tmp_path / "saida"
    assert main([str(tmp_path), "-o", str(out), "-q"]) == 0
    assert sorted(p.name for p in out.iterdir()) == ["nota (html).md", "nota (txt).md"]
