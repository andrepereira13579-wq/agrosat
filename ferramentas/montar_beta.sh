#!/bin/sh
# Monta a cópia de teste do AgroSat comercial em DESTINO/beta (site publicado: .../agrosat/beta/).
# Uso: ferramentas/montar_beta.sh <pasta-da-branch-comercial> <pasta-da-main>
# Reaproveita data/, lib/ e ponte/ da main (não duplica os 170 MB de dados).
set -e
SRC="$1"; DST="$2/beta"
rm -rf "$DST"; mkdir -p "$DST"
for f in "$SRC"/*.js "$SRC"/index.html "$SRC"/admin.html "$SRC"/termos.html "$SRC"/privacidade.html "$SRC"/style.css "$SRC"/manifest.webmanifest "$SRC"/icone-*.png "$SRC"/logo*.webp; do cp "$f" "$DST/"; done
cp "$SRC/lib/supabase.js" "$DST/supabase.js"
mkdir -p "$DST/inteligencia/agentes" && cp "$SRC"/inteligencia/*.js "$DST/inteligencia/" && cp "$SRC"/inteligencia/agentes/*.js "$DST/inteligencia/agentes/"
cd "$DST"
sed -i -E "s#([\`'\"])data/#\1../data/#g; s#([\`'\"])lib/#\1../lib/#g; s#([\`'\"])ponte/#\1../ponte/#g" *.js
sed -i -E 's#(src|href)="lib/supabase.js"#\1="supabase.js"#; s#(src|href)="lib/#\1="../lib/#g' index.html admin.html
sed -i 's#<title>AgroSat#<title>[TESTE] AgroSat#; s#versão \([0-9]*\)#versão \1 · TESTE (beta)#' index.html
echo "beta montado em $DST"
