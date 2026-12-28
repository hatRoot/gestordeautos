#!/usr/bin/env bash
set -euo pipefail

QA_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PGLITE_MODULE_DIR="${GA_PGLITE_MODULE_DIR:-/tmp/ga-pg/node_modules}"

if [[ ! -d "$PGLITE_MODULE_DIR/@electric-sql/pglite" ]]; then
    echo "Falta PGlite. Instálalo una vez con: npm install --prefix /tmp/ga-pg @electric-sql/pglite@0.6.3" >&2
    exit 2
fi

export NODE_PATH="$PGLITE_MODULE_DIR"

echo "[1/3] Pruebas automatizadas de Auth, prospectos, WhatsApp, QR y membresía"
node --test "$QA_ROOT"/harness/*.test.mjs "$QA_ROOT"/harness/*.test.cjs

echo "[2/3] Simulación integral en PostgreSQL efímero (sin Supabase ni WhatsApp real)"
node "$QA_ROOT/harness/automation.cjs"

echo "[3/3] Arnés estático del sitio"
node "$QA_ROOT/harness/check.js"

echo "QA COMPLETO: todo pasó."
