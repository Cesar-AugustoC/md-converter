# md-converter

Um conjunto de **ferramentas para PDF e documentos** que roda inteiro no navegador: juntar, dividir, comprimir, organizar e converter PDF, Word, Excel, PowerPoint, imagens e **Markdown (`.md`)**. Também tem uma versão de linha de comando em Python.

### 👉 [Usar online](https://cesar-augustoc.github.io/md-converter/)

Não precisa instalar nada. A conversão acontece no seu navegador, e os arquivos não são enviados para nenhum servidor.

![Interface web do md-converter](docs/screenshot.png)

### Ferramentas

| Grupo | Ferramentas |
|---|---|
| Organizar PDF | Juntar PDF, Dividir PDF (página a página, por intervalos ou a cada N páginas), Remover páginas, Extrair páginas, Organizar PDF (arrastar, girar e apagar páginas, misturando vários PDFs) |
| Otimizar | Comprimir PDF (leve, recomendada, máxima, ou páginas como imagem), OCR de PDF escaneado e fotos |
| Converter para PDF | Word, PowerPoint, Excel, JPG/imagens, HTML e Markdown para PDF |
| Converter de PDF | PDF para Word, PowerPoint e Excel (a página inteira, no layout original), JPG/PNG e texto |
| Editar PDF | Girar, Numerar páginas, Marca d'água |
| Markdown e texto | Qualquer arquivo para Markdown, Markdown para Word/HTML/PDF, Conversor universal (qualquer formato, com prévia e edição) |
| Imagens | Converter (JPG/PNG/WebP), Comprimir, Redimensionar |

Cada ferramenta segue o mesmo fluxo: escolher ou arrastar os arquivos → ver as miniaturas e ajustar as opções → baixar. Na tela final dá para **continuar com o arquivo gerado** em outra ferramenta (por exemplo, juntar e depois comprimir), sem baixar e enviar de novo.

### PDF para PowerPoint

Cada página vira um slide editável, do tamanho da página (se o PDF misturar tamanhos, as outras páginas são encaixadas no slide).

- **Texto**: cada bloco vira uma caixa de texto no mesmo lugar, com a fonte, o tamanho, o negrito, o itálico, a cor, o alinhamento e o espaçamento entre linhas do PDF. Listas com "•" viram marcadores de verdade do PowerPoint, com o mesmo recuo.
- **Figuras** (fotos, gráficos, ícones) viram imagens soltas, que dá para mover e redimensionar. Imagens repetidas (o logo em todo slide) entram uma vez só no arquivo.
- **Fundo**: cores, faixas, caixas atrás de títulos e linhas de tabela ficam como fundo do slide, no lugar e sem atrapalhar a edição.
- **PDF escaneado**: a página entra como uma imagem só (para tirar o texto, use o OCR).

Código colorido (realce de sintaxe) mantém a cor de cada palavra, tanto aqui quanto no PDF para Word e no PDF para Excel: a cor de cada letra é medida na própria página.

### Fórmulas matemáticas

Fórmulas de PDFs do Word/PowerPoint (editor de equações) e do LaTeX saem legíveis no Markdown, no Word, no PowerPoint e no Excel:

- **Índices**: xᵢ, β₀ e x² viram subscrito e sobrescrito de verdade (no Markdown, com os caracteres ₀¹²ᵢⁿ, ou `<sub>`/`<sup>` quando não existe o caractere).
- **Acentos de fórmula**: f̂, ŷ, x̄ ficam com o acento em cima da letra certa (inclusive os acentos de texto do LaTeX, como em "Regressão").
- **Parênteses, colchetes e barras** que o Office grava como desenho (no texto do PDF eles nem existem) são reconhecidos pela forma e voltam a ser texto.
- **Somatório, produtório e integral** do LaTeX voltam para a linha, com os limites como índices (∑ⁿᵢ₌₁); frações simples empilhadas viram `a/b`.
- As letras matemáticas especiais (𝑓, 𝑥, 𝛿) viram letras comuns em itálico, que existem em qualquer fonte.

Limites: a raiz não mostra até onde vai (√x² + 1), e frações com várias partes em cima ou embaixo podem sair fora de ordem.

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

### Comprimir PDF sem estragar o texto

Funciona como o Ghostscript e o iLovePDF: só mexe nas **imagens** de dentro do PDF. O texto, as fontes e os desenhos continuam iguais, dá para selecionar e pesquisar.

- **Resolução real**: o compressor lê o conteúdo de cada página para saber o tamanho em que cada imagem aparece e reduz só o que passa da resolução escolhida (220, 150 ou 96 DPI). Uma foto de 4000 px mostrada num quadradinho fica do tamanho do quadradinho.
- **Foto ou gráfico**: fotos viram JPEG. Gráficos, logos e prints, com poucas cores, continuam sem perda, a não ser que o JPEG fique muito menor.
- **JPEG que já está leve fica como está**: a qualidade de cada JPEG é estimada pelas tabelas de quantização (o mesmo método do ImageMagick, `coders/jpeg.c`), para não recomprimir à toa.
- **Limpeza**: imagens repetidas (por exemplo, o logo em cada slide ou um PDF juntado com ele mesmo) viram uma só, objetos sem uso e miniaturas são removidos, e o que estava sem compressão é compactado.

| Arquivo de teste | Original | Recomendada | Ghostscript `/ebook` | Máxima | Ghostscript `/screen` |
|---|---|---|---|---|---|
| Slides (39 páginas) | 2,0 MB | 1,1 MB | 1,0 MB | 746 KB | 573 KB |
| Relatório com fotos | 1,6 MB | 302 KB | 331 KB | 125 KB | 103 KB |
| Escaneado 300 DPI | 8,4 MB | 413 KB | 347 KB | 125 KB | 135 KB |

Se ainda assim o arquivo ficar grande, a opção **"cada página vira uma imagem"** é o último recurso (o texto deixa de ser selecionável).

### PDF para Word "fiel"

Usa a mesma leitura de layout, mas monta um documento que continua editável:

- cada página do PDF vira uma página do Word, do mesmo tamanho, e cada parágrafo começa na mesma altura e no mesmo recuo;
- o texto continua corrido (dá para editar e ele se reacomoda), com **a mesma fonte, tamanho, negrito, itálico, cor e espaço entre linhas**; código mantém as quebras de linha;
- colunas e textos lado a lado ficam numa tabela sem bordas; tabelas de verdade viram tabelas do Word (com bordas só se o PDF tiver);
- fotos, gráficos e diagramas viram imagens no mesmo lugar; o que é só desenho (fundo do slide, faixas, caixas atrás de títulos) vira um fundo atrás do texto;
- títulos usam os estilos "Título 1/2/3", então aparecem no painel de navegação do Word;
- rodapés e números de página ficam em quadros na posição exata;
- PDFs escaneados (sem texto) são lidos com OCR.

### OCR de fotos e páginas escaneadas

Antes de ler o texto, a imagem é preparada como um scanner faria:

- **sombra e papel amarelado** somem: cada ponto é comparado com o papel em volta dele, e o texto fica preto no branco;
- **foto torta** é endireitada: o ângulo das linhas de texto é medido (até 20° para cada lado), e a borda da folha e o fundo em volta são cortados;
- **foto deitada ou de cabeça para baixo** é girada: se a leitura vier fraca, as outras posições são testadas e fica a mais confiável;
- se a preparação atrapalhar (texto claro num fundo escuro, desenho colorido), a imagem original também é lida, e fica a melhor das duas.

Nas fotos de teste (uma página fotografada torta, com sombra e papel amarelado), o acerto de palavras foi de 73% para 100% com a folha a 12°, de 9% para 98% com a foto deitada e de 7% para 100% de cabeça para baixo.

Abre também **fotos HEIC do iPhone** e **TIFF** (inclusive TIFF de scanner com várias páginas: cada página vira uma página do PDF, uma imagem ou um trecho do texto).

### O que o conversor universal converte

| Entrada | Pode virar |
|---|---|
| PDF (inclusive escaneado, com OCR) | Word, PowerPoint e Excel **igual ao PDF** (mesmos motores das ferramentas), Word só com o texto, Excel só com as tabelas, Markdown, HTML, TXT, CSV, imagens PNG/JPG das páginas |
| Word (.docx, .doc), ODT, RTF, PowerPoint (.pptx, .ppt), ODP | PDF **igual ao original** (LibreOffice), outro formato do Office (docx ↔ odt, pptx ↔ odp), PDF simples, Markdown, Word, HTML, TXT, Excel/CSV (tabelas) |
| Excel (.xlsx, .xls), ODS | PDF **igual ao original**, xlsx ↔ ods, Markdown, CSV, JSON, Word, HTML, TXT |
| CSV, TSV, EPUB | Markdown, Excel, CSV, JSON, PDF, Word, HTML, TXT |
| HTML, TXT, JSON, XML, código-fonte | Markdown, Word, PDF, HTML, TXT |
| Imagens (PNG, JPG, WebP, GIF, BMP, SVG, AVIF, HEIC do iPhone, TIFF com uma ou várias páginas) | PNG, JPG, WebP, PDF e, lendo o texto da imagem (OCR), Markdown, Word, TXT |

O conversor e as ferramentas usam o mesmo código (`js/formats.js`): uma melhoria num motor vale nos dois lugares. As opções "igual ao original" usam o LibreOffice no navegador (~73 MB na primeira vez); onde ele não roda, essas opções não aparecem e o PDF é montado a partir do conteúdo.

Também dá para **colar** (Ctrl+V) um trecho de página web, um texto ou uma imagem copiada.

### Leitura "inteligente"

O conversor tenta reconstruir a estrutura do documento, não só o texto:

- **Fontes**: negrito, itálico e fonte de código (Courier, Consolas...) viram `**negrito**`, `*itálico*` e `` `código` ``.
- **Títulos**: fontes maiores que o texto normal viram `#`, `##`... (a maior = `#`). Também em Word/ODT formatados "na mão", sem usar os estilos de título.
- **Blocos**: listas com níveis (pelo recuo), tabelas (blocos de texto alinhados em colunas), blocos de código e citações.
- **Layout de PDF**: páginas em duas colunas são lidas na ordem certa; cabeçalho, rodapé e número de página repetidos são removidos; parágrafos são remontados (inclusive entre páginas) e palavras hifenizadas no fim da linha são juntadas; links continuam clicáveis.
- **Números brasileiros**: ao exportar tabelas para Excel, "1.200" e "1.250,50" viram números de verdade.

Formatos antigos (.doc, .xls, .ppt) são abertos com o LibreOffice no navegador, que os passa para .docx/.xlsx/.pptx antes da leitura. Onde o LibreOffice não roda, o site avisa e sugere salvar no formato novo.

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

- **Site**: Word/PowerPoint/Excel para PDF baixam ~73 MB na primeira vez e precisam de um navegador atual com bastante memória (no celular o padrão é o modo rápido, porque o motor completo pode estourar a memória; em janelas anônimas também cai no modo rápido). Fontes que não vêm no motor são trocadas por parecidas. A compressão não mexe em imagens CMYK ou com 16 bits por cor (ficam como estão). PDFs protegidos por senha não são abertos.
- **Navegadores**: Chrome, Edge, Firefox e Safari atuais; no iPhone/iPad, iOS 16.4 ou mais novo. No Safari, salvar imagens em WebP não aparece como opção (ele não grava WebP).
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
├── js/readers/ocr.js        # OCR: tira sombra, endireita a página e lê o texto
├── js/writers/layoutsheet.js # layout -> Excel com células mescladas, estilos e imagens
├── js/writers/layoutpptx.js  # layout -> PowerPoint com caixas de texto, marcadores, imagens e fundo
├── js/writers/layoutdoc.js  # layout -> Word com posições, estilos, tabelas, imagens e fundo
├── js/pdftools.js      # edição de PDF com pdf-lib: juntar, dividir, girar, numerar, marca d'água
├── js/pdfcompress.js   # compressão: imagens na resolução em que aparecem, duplicatas, limpeza
├── js/converter.js     # conversor universal
├── js/formats.js       # que entrada vira que saída, e os motores usados pelo conversor e pelas ferramentas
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
