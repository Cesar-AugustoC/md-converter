#!/usr/bin/env bash
# Baixa o LibreOffice compilado para WebAssembly (pacote npm @matbee/libreoffice-converter, MPL-2.0)
# e prepara site/vendor/libreoffice/ para Word/Excel/PowerPoint -> PDF no navegador.
#
# Os arquivos grandes (soffice.wasm ~140 MB, soffice.data ~95 MB) não vão para o repositório:
# o workflow do GitHub Pages roda este script na hora de publicar. Ficam compactados (.gz, ~73 MB)
# e o navegador descompacta ao baixar (js/office.js).
set -euo pipefail
VERSION="${1:-2.7.2}"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEST="$ROOT/site/vendor/libreoffice"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT

npm pack --silent "@matbee/libreoffice-converter@$VERSION" --pack-destination "$TMP" >/dev/null
tar xzf "$TMP"/*.tgz -C "$TMP"
PKG="$TMP/package"
mkdir -p "$DEST"
cp "$PKG/dist/browser.js" "$PKG/dist/browser.worker.global.js" "$PKG/wasm/soffice.js" "$PKG/wasm/soffice.worker.js" "$DEST/"
gzip -9 -c "$PKG/wasm/soffice.wasm" > "$DEST/soffice.wasm.gz"
gzip -9 -c "$PKG/wasm/soffice.data" > "$DEST/soffice.data.gz"
printf '{"version":"%s","soffice.wasm":%s,"soffice.data":%s}\n' "$VERSION" \
  "$(wc -c < "$PKG/wasm/soffice.wasm" | tr -d ' ')" "$(wc -c < "$PKG/wasm/soffice.data" | tr -d ' ')" > "$DEST/manifest.json"
echo "LibreOffice $VERSION pronto em $DEST"
