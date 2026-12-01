#!/bin/sh
# Sobe como root só para dar ao usuário `node` a pasta e os arquivos do banco (volumes como o do Railway montam
# com dono root) e troca para `node` antes de rodar o comando. Já iniciado sem root, roda o comando direto.
set -eu

if [ "$(id -u)" = 0 ]; then
  db="${DB_PATH:-}"
  # Só caminho absoluto: um relativo ou `:memory:` apontaria para a pasta do código. `-h` não segue link: `node`
  # grava na pasta do banco e poderia apontar um `-journal` para um arquivo da imagem.
  case "$db" in
    /*)
      dir=$(dirname "$db")
      mkdir -p "$dir"
      chown -h node:node "$dir"
      for f in "$db" "$db-wal" "$db-shm" "$db-journal"; do
        if [ -e "$f" ]; then chown -h node:node "$f"; fi
      done
      ;;
  esac
  exec setpriv --reuid=node --regid=node --init-groups -- "$@"
fi

exec "$@"
