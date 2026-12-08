"""Testes: criam documentos de exemplo na hora e conferem o Markdown gerado."""

import shutil

import pytest

from mdconverter import UnsupportedFormatError, convert_file
from mdconverter.cli import main


@pytest.fixture
def sample_docx(tmp_path):
    from docx import Document

    doc = Document()
    doc.add_heading("Relatório Mensal", level=0)  # estilo "Título"
    doc.add_heading("Resumo", level=2)
    p = doc.add_paragraph("As vendas ")
    p.add_run("cresceram").bold = True
    p.add_run(" neste mês.")
    doc.add_paragraph("Primeiro item", style="List Bullet")
    doc.add_paragraph("Segundo item", style="List Bullet")
    table = doc.add_table(rows=2, cols=2)
    table.cell(0, 0).text, table.cell(0, 1).text = "Produto", "Total"
    table.cell(1, 0).text, table.cell(1, 1).text = "Café", "42"
    path = tmp_path / "relatorio.docx"
    doc.save(path)
    return path


@pytest.fixture
def sample_pdf(tmp_path):
    from reportlab.lib.pagesizes import A4
    from reportlab.pdfgen import canvas

    path = tmp_path / "artigo.pdf"
    c = canvas.Canvas(str(path), pagesize=A4)
    y = 780

    def write(text, size=11, font="Helvetica", gap=16):
        nonlocal y
        c.setFont(font, size)
        c.drawString(72, y, text)
        y -= gap

    write("Guia de Markdown", size=22, font="Helvetica-Bold", gap=36)
    write("Introdução", size=15, font="Helvetica-Bold", gap=24)
    write("Markdown é uma linguagem simples para escrever textos for-")
    write("matados usando apenas caracteres comuns.", gap=30)
    write("Este é um segundo parágrafo.", gap=30)
    write("• Fácil de ler")
    write("• Fácil de escrever")
    c.save()
    return path


def test_docx(sample_docx):
    md = convert_file(sample_docx)
    assert "# Relatório Mensal" in md
    assert "## Resumo" in md
    assert "As vendas **cresceram** neste mês." in md
    assert "- Primeiro item" in md
    assert "| Produto | Total |" in md
    assert "| Café | 42 |" in md


def test_pdf(sample_pdf):
    md = convert_file(sample_pdf)
    assert md.startswith("# Guia de Markdown\n")
    assert "## Introdução" in md
    # linhas juntadas no mesmo parágrafo e hifenização desfeita
    assert "textos formatados usando apenas caracteres comuns." in md
    assert "\n\nEste é um segundo parágrafo.\n\n" in md
    assert "- Fácil de ler\n- Fácil de escrever" in md


def test_html(tmp_path):
    path = tmp_path / "pagina.html"
    path.write_text(
        "<html><head><style>p{}</style></head><body>"
        "<h1>Olá</h1><p>Um <a href='https://exemplo.com'>link</a>.</p>"
        "<ul><li>a</li><li>b</li></ul></body></html>",
        encoding="utf-8",
    )
    md = convert_file(path)
    assert "# Olá" in md
    assert "[link](https://exemplo.com)" in md
    assert "- a\n- b" in md
    assert "p{}" not in md


def test_txt_latin1(tmp_path):
    path = tmp_path / "antigo.txt"
    path.write_bytes("Atenção: acentuação\n\n\n\nfim   \n".encode("latin-1"))
    assert convert_file(path) == "Atenção: acentuação\n\nfim\n"


@pytest.mark.skipif(not shutil.which("soffice"), reason="LibreOffice não instalado")
def test_odt_via_libreoffice(sample_docx, tmp_path):
    import subprocess

    subprocess.run(
        ["soffice", "--headless", "--convert-to", "odt", "--outdir", str(tmp_path), str(sample_docx)],
        check=True, capture_output=True, timeout=120,
    )
    md = convert_file(tmp_path / "relatorio.odt")
    assert "Relatório Mensal" in md
    assert "Primeiro item" in md


def test_unsupported(tmp_path):
    path = tmp_path / "foto.png"
    path.write_bytes(b"\x89PNG")
    with pytest.raises(UnsupportedFormatError):
        convert_file(path)


def test_missing_file(tmp_path):
    with pytest.raises(FileNotFoundError):
        convert_file(tmp_path / "nao_existe.pdf")


def test_cli_writes_next_to_input(sample_docx, capsys):
    assert main([str(sample_docx)]) == 0
    out = sample_docx.with_suffix(".md")
    assert out.read_text(encoding="utf-8").startswith("# Relatório Mensal")
    # sem --force não sobrescreve
    assert main([str(sample_docx)]) == 1
    assert main([str(sample_docx), "--force"]) == 0


def test_cli_folder_to_output_dir(sample_docx, sample_pdf, tmp_path):
    out_dir = tmp_path / "saida"
    assert main([str(tmp_path), "-o", str(out_dir)]) == 0
    assert sorted(p.name for p in out_dir.iterdir()) == ["artigo.md", "relatorio.md"]


def test_cli_stdout(sample_pdf, capsys):
    assert main([str(sample_pdf), "--stdout"]) == 0
    assert capsys.readouterr().out.startswith("# Guia de Markdown")
