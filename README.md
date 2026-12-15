# md-converter

Um conjunto de **ferramentas para PDF e documentos** que roda inteiro no navegador: juntar, dividir, comprimir, organizar e converter PDF, Word, Excel, PowerPoint, imagens e **Markdown (`.md`)**. Também tem uma versão de linha de comando em Python.

### 👉 [Usar online](https://cesar-augustoc.github.io/md-converter/)

Não precisa instalar nada. A conversão acontece no seu navegador, e os arquivos não são enviados para nenhum servidor.

![Interface web do md-converter](docs/screenshot.png)

### Ferramentas

| Grupo | Ferramentas |
|---|---|
| Organizar PDF | Juntar PDF, Dividir PDF (página a página, por intervalos ou a cada N páginas), Remover páginas, Extrair páginas, Organizar PDF (arrastar, girar e apagar páginas, misturando vários PDFs) |
| Otimizar | Comprimir PDF (leve, recomendada, máxima), OCR de PDF escaneado e fotos |
| Converter para PDF | Word, PowerPoint, Excel, JPG/imagens, HTML e Markdown para PDF |
| Converter de PDF | PDF para Word e Excel (a página inteira, no layout original), JPG/PNG e texto |
| Editar PDF | Girar, Numerar páginas, Marca d'água |
| Markdown e texto | Qualquer arquivo para Markdown, Markdown para Word/HTML/PDF, Conversor universal (qualquer formato, com prévia e edição) |
| Imagens | Converter (JPG/PNG/WebP), Comprimir, Redimensionar |

Cada ferramenta segue o mesmo fluxo: escolher ou arrastar os arquivos → ver as miniaturas e ajustar as opções → baixar. Na tela final dá para **continuar com o arquivo gerado** em outra ferramenta (por exemplo, juntar e depois comprimir), sem baixar e enviar de novo.

### PDF para Excel "fiel"

Em vez de procurar só tabelas, o conversor entende a página como blocos posicionados e remonta tudo numa grade de células:

- cada parágrafo ou título vira uma célula (mesclada na largura e altura que ocupava), com **a mesma fonte, tamanho, negrito, itálico e cor**, inclusive trechos em negrito no meio do texto;
- caixas coloridas viram o fundo da célula (a cor é lida da própria página);
- tabelas de verdade (com números ou linhas de grade) viram uma célula por item, com números de verdade e bordas;
- imagens, gráficos e diagramas desenhados viram imagens na mesma posição, sem cobrir o texto;
- páginas com a mesma estrutura de colunas ficam na mesma aba.

### Word, Excel e PowerPoint para PDF "fiel"

Usa o **próprio LibreOffice, compilado para WebAssembly**, rodando dentro do navegador. O PDF sai com o mesmo layout do original (páginas, fontes, tabelas, imagens, slides), e o arquivo continua sem sair do computador. Aceita DOCX, DOC, ODT, RTF, PPTX, PPT, ODP, XLSX, XLS, ODS e CSV.

- O motor tem ~73 MB compactado. Ele só é baixado quando alguém usa uma dessas ferramentas, e fica guardado no navegador para as próximas vezes.
- O LibreOffice precisa do "modo isolado" do navegador (SharedArrayBuffer). O GitHub Pages não deixa configurar os cabeçalhos para isso, então o `coi-serviceworker.js` liga esse modo (a página recarrega uma vez na primeira visita).
- Se o motor travar no meio (acontece de vez em quando com essa versão em WebAssembly), ele é reiniciado sozinho e a conversão é tentada de novo.
- Se o navegador não consegue rodar o LibreOffice, a conversão cai no modo "Rápido" (monta o PDF a partir do conteúdo) e avisa.

A ideia veio da análise do ImageMagick: ele também não converte documentos do Office sozinho; o `delegates.xml` dele chama o LibreOffice (`soffice --convert-to pdf`).

### PDF para Word "fiel"

Usa a mesma leitura de layout, mas monta um documento que continua editável:

- cada página do PDF vira uma página do Word, do mesmo tamanho, e cada parágrafo começa na mesma altura e no mesmo recuo;
- o texto continua corrido (dá para editar e ele se reacomoda), com **a mesma fonte, tamanho, negrito, itálico, cor e espaço entre linhas**; código mantém as quebras de linha;
- colunas e textos lado a lado ficam numa tabela sem bordas; tabelas de verdade viram tabelas do Word (com bordas só se o PDF tiver);
- fotos, gráficos e diagramas viram imagens no mesmo lugar; o que é só desenho (fundo do slide, faixas, caixas atrás de títulos) vira um fundo atrás do texto;
- títulos usam os estilos "Título 1/2/3", então aparecem no painel de navegação do Word;
- rodapés e números de página ficam em quadros na posição exata;
- PDFs escaneados (sem texto) são lidos com OCR.

### O que o conversor universal converte

| Entrada | Pode virar |
|---|---|
| PDF (inclusive escaneado, com OCR) | Markdown, Word, HTML, TXT, Excel/CSV (tabelas), imagens PNG/JPG das páginas |
| Word (.docx), ODT, RTF, EPUB, PowerPoint (.pptx), ODP | Markdown, Word, PDF, HTML, TXT, Excel/CSV (tabelas) |
| Excel (.xlsx), ODS, CSV, TSV | Markdown, Excel, CSV, JSON, PDF, Word, HTML, TXT |
| HTML, TXT, JSON, XML, código-fonte | Markdown, Word, PDF, HTML, TXT |
| Imagens (PNG, JPG, WebP, GIF, BMP, SVG, AVIF) | PNG, JPG, WebP, PDF e — lendo o texto da imagem (OCR) — Markdown, Word, TXT |

Também dá para **colar** (Ctrl+V) um trecho de página web, um texto ou uma imagem copiada.

### Leitura "inteligente"

O conversor tenta reconstruir a estrutura do documento, não só o texto:

- **Fontes**: negrito, itálico e fonte de código (Courier, Consolas...) viram `**negrito**`, `*itálico*` e `` `código` ``.
- **Títulos**: fontes maiores que o texto normal viram `#`, `##`... (a maior = `#`). Também em Word/ODT formatados "na mão", sem usar os estilos de título.
- **Blocos**: listas com níveis (pelo recuo), tabelas (blocos de texto alinhados em colunas), blocos de código e citações.
- **Layout de PDF**: páginas em duas colunas são lidas na ordem certa; cabeçalho, rodapé e número de página repetidos são removidos; parágrafos são remontados (inclusive entre páginas) e palavras hifenizadas no fim da linha são juntadas; links continuam clicáveis.
- **Números brasileiros**: ao exportar tabelas para Excel, "1.200" e "1.250,50" viram números de verdade.

Formatos antigos (.doc, .xls, .ppt) não abrem no navegador: o site avisa e sugere salvar como .docx/.xlsx/.pptx.

| | Online | Versão para computador (Python) |
|---|---|---|
| Formatos de entrada | todos acima | PDF, DOCX, DOC, ODT, RTF, HTML, TXT |
| Formatos de saída | Markdown, Word, PDF, HTML, TXT, Excel, CSV, JSON, imagens | Markdown |
| Instalação | nenhuma | `pip install .` |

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

- **Site**: Word/PowerPoint/Excel para PDF baixam ~73 MB na primeira vez e precisam de um navegador atual com bastante memória (em celulares mais simples, ou em janelas anônimas, cai no modo rápido). Fontes que não vêm no motor são trocadas por parecidas. A compressão recomendada e a máxima transformam as páginas em imagem (o texto deixa de ser selecionável). PDFs protegidos por senha não são abertos.
- **Versão Python**: PDFs escaneados não são lidos (sem OCR); tabelas e imagens de PDF não são extraídas; layouts com várias colunas podem sair com a ordem misturada.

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
scripts/fetch-libreoffice.sh # baixa o LibreOffice WebAssembly para site/vendor/libreoffice (roda na publicação)
site/                   # versão online (HTML + JavaScript, publicada no GitHub Pages)
├── coi-serviceworker.js # liga o modo isolado (SharedArrayBuffer) no GitHub Pages
├── js/office.js        # Word/Excel/PowerPoint -> PDF com o LibreOffice no navegador
├── js/readers/         # leitores: pdf, office (docx/odt/pptx/odp/epub), planilhas, texto, imagens
├── js/writers/         # geradores: Word, PDF, HTML, TXT, Excel/CSV/JSON, imagens
├── js/main.js          # páginas: início com a grade de ferramentas e o fluxo de cada ferramenta
├── js/tools.js         # catálogo das ferramentas (opções e o que cada uma faz)
├── js/readers/pdflayout.js  # análise de layout do PDF (blocos, fontes, cores, figuras)
├── js/writers/layoutsheet.js # layout -> Excel com células mescladas, estilos e imagens
├── js/writers/layoutdoc.js  # layout -> Word com posições, estilos, tabelas, imagens e fundo
├── js/pdftools.js      # edição de PDF com pdf-lib: juntar, dividir, girar, comprimir, numerar, marca d'água
├── js/converter.js     # conversor universal
├── js/formats.js       # que entrada vira que saída
└── vendor/             # bibliotecas de terceiros (veja vendor/README.md)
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
