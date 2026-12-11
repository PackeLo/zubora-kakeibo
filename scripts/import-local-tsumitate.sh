#!/usr/bin/env bash
set -euo pipefail

if [[ $# -lt 1 || $# -gt 2 || ! -f "$1" ]]; then
  echo "Usage: bash import-local-tsumitate.sh /absolute/path/to/tsumitate.db [--sql-only | /absolute/path/to/local-d1-state]" >&2
  exit 2
fi

generate_sql() {
  sqlite3 -batch -bail -readonly -noheader -init /dev/null "$1" <<'SQL'
WITH rows AS (
  SELECT '('
    || quote('tsu_legacy_sbi_' || id) || ', '
    || quote(month) || ', ' || quote(date) || ', '
    || quote(CASE kind WHEN '投信積立' THEN '投信' WHEN '金積立' THEN '金' ELSE kind END) || ', '
    || quote(name) || ', ' || quote(amount) || ', ''JPY'', '
    || quote(source) || ', ' || quote(source_file) || ', ''explicit'', '
    || quote(CASE WHEN instr(note, '買付確定は次回照合で確認') > 0 THEN 'candidate' ELSE 'confirmed' END) || ', '
    || quote(note) || ', ' || quote('legacy-tsumitate:sbi:' || id) || ', '
    || quote(strftime('%Y-%m-%dT%H:%M:%fZ', created_at)) || ', '
    || quote(strftime('%Y-%m-%dT%H:%M:%fZ', created_at)) || ')' AS row_sql
  FROM tsumitate ORDER BY id
)
SELECT 'INSERT INTO tsumitate (id, month, date, kind, name, amount, currency, source, source_ref, detection, status, note, dedupe_key, created_at, updated_at) VALUES'
  || char(10) || group_concat(row_sql, ',' || char(10))
  || char(10) || 'ON CONFLICT(dedupe_key) DO NOTHING;'
FROM rows HAVING count(*) > 0;
SQL
}

if [[ ${2:-} == --sql-only ]]; then
  generate_sql "$1"
  exit
fi

project_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
sql_file="$(mktemp)"
trap 'rm -f -- "$sql_file"' EXIT
generate_sql "$1" > "$sql_file"

state_args=()
if [[ $# -eq 2 ]]; then
  state_args=(--persist-to "$2")
fi
cd -- "$project_dir"
./node_modules/.bin/wrangler d1 execute zubora-kakeibo --local "${state_args[@]}" --file "$sql_file"
