Bibliotecas de terceiros copiadas sem alteração (só o comentário de source map removido),
para o site funcionar sem depender de CDN:

| Arquivo | Pacote npm | Versão | Licença |
|---|---|---|---|
| `pdf.min.js`, `pdf.worker.min.js` | pdfjs-dist (`build/*.min.mjs`) | 4.10.38 | Apache-2.0 |
| `mammoth.browser.min.js` | mammoth | 1.13.1 | BSD-2-Clause |
| `turndown.js` | turndown | 7.2.5 | MIT |
| `turndown-plugin-gfm.js` | turndown-plugin-gfm | 1.0.2 | MIT |
| `marked.umd.js` | marked | 18.4.1 | MIT |
| `jszip.min.js` | jszip | 3.10.2 | MIT (ou GPLv3) |
| `docx.iife.js` | docx (`dist/index.iife.js`) | 9.16.2 | MIT |
| `pdfmake.min.js`, `vfs_fonts.js` | pdfmake | 0.3.16 | MIT (fontes Roboto: Apache-2.0) |
| `pdf-lib.min.js` | pdf-lib | 1.17.1 | MIT |
| `qpdf/qpdf.js`, `qpdf/qpdf.wasm` | @neslinesli93/qpdf-wasm (qpdf 12.2.0 compilado para WebAssembly) | 0.3.1 | ISC (`qpdf/LICENSE-qpdf-wasm`); qpdf: Apache-2.0 (`qpdf/LICENSE-qpdf.txt`), https://github.com/qpdf/qpdf |
| `ocr/tesseract.min.js`, `ocr/worker.min.js` | tesseract.js | 7.0.0 | Apache-2.0 |
| `ocr/core/*` | tesseract.js-core (variantes `*-lstm.wasm.js`) | 7.0.0 | Apache-2.0 |
| `ocr/lang/por.traineddata.gz`, `eng.traineddata.gz` | @tesseract.js-data/por e /eng (`4.0.0_best_int`) | 1.0.0 | Apache-2.0 |

Baixados na hora de publicar (não ficam no repositório, são grandes demais):

| Arquivos | Origem | Versão | Licença |
|---|---|---|---|
| `libreoffice/*` (soffice.wasm/.data compactados em .gz, scripts) | @matbee/libreoffice-converter, via `scripts/fetch-libreoffice.sh` | 2.7.2 | MPL-2.0 (LibreOffice: MPL-2.0; código-fonte em https://github.com/matbeedotcom/libreoffice-document-converter e https://www.libreoffice.org) |

Na raiz do site: `coi-serviceworker.js` (coi-serviceworker 0.1.7, MIT, Guido Zuidhof), sem alteração.

O OCR (~16 MB) só é baixado pelo navegador na primeira vez que alguém converte uma imagem ou um PDF escaneado.
