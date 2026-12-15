"""Testes da interface web (API do Flask)."""

import io
import zipfile

import pytest

from mdconverter.web import create_app


@pytest.fixture
def client():
    return create_app().test_client()


def test_index(client):
    res = client.get("/")
    assert res.status_code == 200
    assert b"md-converter" in res.data


def test_convert_html(client):
    data = {"file": (io.BytesIO("<h1>Título</h1><p>Olá</p>".encode()), "pagina.html")}
    res = client.post("/api/convert", data=data, content_type="multipart/form-data")
    assert res.status_code == 200
    body = res.get_json()
    assert body["name"] == "pagina.md"
    assert body["markdown"] == "# Título\n\nOlá\n"
    assert "<h1>Título</h1>" in body["html"]
    assert body["notes"] == []


def test_convert_unsupported(client):
    data = {"file": (io.BytesIO(b"x"), "pacote.zip")}
    res = client.post("/api/convert", data=data, content_type="multipart/form-data")
    assert res.status_code == 422
    assert "não suportado" in res.get_json()["error"]


def test_convert_without_file(client):
    assert client.post("/api/convert").status_code == 400


def test_zip(client):
    files = [{"name": "a.md", "markdown": "# A"}, {"name": "a.md", "markdown": "# B"}]
    res = client.post("/api/zip", json={"files": files})
    names = zipfile.ZipFile(io.BytesIO(res.data)).namelist()
    assert names == ["a.md", "a (2).md"]
