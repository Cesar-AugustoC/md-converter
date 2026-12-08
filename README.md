# md-converter

Converte documentos para **Markdown (`.md`)**: arraste os arquivos no navegador ou use pela linha de comando.

### 👉 [Usar online](https://cesar-augustoc.github.io/md-converter/)

Não precisa instalar nada. A conversão acontece no seu navegador, e os arquivos não são enviados para nenhum servidor.

![Interface web do md-converter](docs/screenshot.png)

| | Online | Versão para computador (Python) |
|---|---|---|
| PDF, DOCX, HTML, TXT | ✅ | ✅ |
| DOC, ODT, RTF | ❌ (salve como .docx) | ✅ (com LibreOffice) |
| Instalação | nenhuma | `pip install .` |

| Formato | Como é convertido |
|---|---|
| `.pdf` | [pdfplumber](https://github.com/jsvine/pdfplumber) + heurísticas para títulos, parágrafos e listas |
| `.docx` | [mammoth](https://github.com/mwilliamson/python-mammoth) → HTML → Markdown (mantém títulos, negrito, itálico, listas e tabelas) |
| `.doc`, `.odt`, `.rtf` | LibreOffice converte para `.docx` e depois segue o caminho acima |
| `.html`, `.htm` | [markdownify](https://github.com/matthewwithanm/python-markdownify) |
| `.txt`, `.md` | lidos como texto (detecta UTF-8 / Windows-1252 / Latin-1) |

## Versão para computador

### Instalação

Requer Python 3.10+.

```bash
git clone https://github.com/<seu-usuario>/md-converter.git
cd md-converter
pip install .
```

Para `.doc`, `.odt` e `.rtf` também é preciso o [LibreOffice](https://www.libreoffice.org/) instalado (comando `soffice` no PATH).

### Uso

#### Interface web local

```bash
mdconv-web
```

O navegador abre em `http://127.0.0.1:8000`. Arraste um ou vários arquivos, confira a visualização, edite o Markdown se quiser e clique em **Baixar .md** (ou **Baixar todos (.zip)**). Tudo roda no seu computador: nada é enviado para a internet.

Opções: `--port 9000` muda a porta e `--no-browser` não abre o navegador sozinho.

#### Linha de comando

```bash
# gera relatorio.md ao lado do arquivo original
mdconv relatorio.pdf

# escolhe o nome do arquivo de saída
mdconv contrato.docx -o contrato.md

# converte vários arquivos (ou uma pasta inteira) para outra pasta
mdconv documentos/ -o markdown/

# só mostra o resultado no terminal
mdconv pagina.html --stdout
```

Opções:

| Opção | Descrição |
|---|---|
| `-o`, `--output` | arquivo `.md` de saída ou pasta de saída |
| `--stdout` | imprime o Markdown em vez de salvar |
| `-f`, `--force` | sobrescreve `.md` que já existem |
| `--version` | mostra a versão |

Também dá para usar como biblioteca:

```python
from mdconverter import convert_file

markdown = convert_file("relatorio.pdf")
```

## Como funciona a conversão de PDF

Um PDF não guarda "títulos" ou "parágrafos", só letras posicionadas na página. Por isso o conversor usa algumas regras:

- **Títulos**: a fonte mais comum do documento é o texto normal. Linhas com fonte maior viram títulos: a maior vira `#`, a segunda `##`, e assim por diante. Linhas curtas todas em negrito também viram título.
- **Parágrafos**: linhas próximas são juntadas; um espaço vertical maior começa um parágrafo novo.
- **Listas**: linhas que começam com `•`, `▪`, `–` etc. viram `- item`.
- **Hifenização**: palavras quebradas no fim da linha (`conver-` / `são`) são juntadas.

## Limitações

- PDFs escaneados (imagem) não têm texto: seria preciso OCR.
- Tabelas e imagens de PDF ainda não são extraídas; imagens de DOCX são ignoradas.
- Layouts com várias colunas podem sair com a ordem do texto misturada.

## Desenvolvimento

```bash
python -m venv .venv
source .venv/bin/activate      # no Windows: .venv\Scripts\activate
pip install -e ".[dev]"
pytest
```

Os testes criam PDFs e DOCX de exemplo na hora, então não há arquivos binários no repositório.

## Estrutura

```
site/                   # versão online (HTML + JavaScript, publicada no GitHub Pages)
├── js/                 # conversores em JS: mesmas regras da versão Python
└── vendor/             # pdf.js, mammoth, turndown, marked (veja vendor/README.md)
src/mdconverter/
├── cli.py              # comando `mdconv`
├── web/                # comando `mdconv-web` (Flask + página em static/index.html)
├── core.py             # escolhe o conversor pela extensão e limpa o resultado
└── converters/
    ├── pdf.py
    ├── docx.py
    ├── office.py       # .doc / .odt / .rtf via LibreOffice
    ├── html.py
    └── text.py
tests/
```

## Licença

[MIT](LICENSE)
