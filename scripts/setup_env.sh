#!/usr/bin/env bash
set -euo pipefail

# Repo-scoped, idempotent environment setup for cross-market (US/HK/CN)
# institutional investment research and bi-temporal DuckDB PIT lakehouse.

export DEBIAN_FRONTEND=noninteractive

REPO_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"

# 1. Strip non-interactive early-return guard from ~/.bashrc and persist ~/.local/bin on PATH
touch "$HOME/.bashrc"
sed -i '/case \$- in/,/esac/d' "$HOME/.bashrc" 2>/dev/null || true
if ! grep -qxF 'export PATH="$HOME/.local/bin:$PATH"' "$HOME/.bashrc"; then
  echo 'export PATH="$HOME/.local/bin:$PATH"' >> "$HOME/.bashrc"
fi
export PATH="$HOME/.local/bin:$PATH"

# 2. Install DuckDB CLI v2.0.1 into ~/.local/bin
DUCKDB_VERSION="v2.0.1"
mkdir -p "$HOME/.local/bin"
if ! command -v duckdb >/dev/null 2>&1 || ! duckdb --version 2>/dev/null | grep -q "v2\\.0\\.1"; then
  tmp_dir="$(mktemp -d)"
  trap 'rm -rf "$tmp_dir"' EXIT
  curl -fsSL "https://github.com/duckdb/duckdb/releases/download/${DUCKDB_VERSION}/duckdb-cli-linux-amd64.tar.gz" \
    -o "$tmp_dir/duckdb.tar.gz"
  tar -xzf "$tmp_dir/duckdb.tar.gz" -C "$tmp_dir"
  install -m 0755 "$tmp_dir/duckdb" "$HOME/.local/bin/duckdb"
  rm -rf "$tmp_dir"
  trap - EXIT
fi

# 3. Install rclone for one-way incremental Google Drive sync
if ! command -v rclone >/dev/null 2>&1; then
  sudo DEBIAN_FRONTEND=noninteractive apt-get update -qq
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends -qq rclone
fi

# 4. Install Python package and dev dependencies into active Python 3.12
PY_BIN="$(python3 -c 'import sys; print(sys.executable)')"
if command -v uv >/dev/null 2>&1; then
  uv pip install --python "$PY_BIN" --no-progress -e "${REPO_DIR}[dev]"
else
  "$PY_BIN" -m pip install --no-input -e "${REPO_DIR}[dev]"
fi

# 5. Pre-install and verify DuckDB extensions idempotently
"$PY_BIN" - <<'PY'
import duckdb

CORE_EXTS = ("parquet", "json", "fts")
OPT_EXTS = ("vss", "ducklake")

con = duckdb.connect()
installed = {
    row[0]
    for row in con.execute(
        "SELECT extension_name FROM duckdb_extensions() WHERE installed = true"
    ).fetchall()
}

for ext in CORE_EXTS:
    if ext not in installed:
        con.execute(f"INSTALL {ext};")
    con.execute(f"LOAD {ext};")

for ext in OPT_EXTS:
    try:
        if ext not in installed:
            con.execute(f"INSTALL {ext};")
        con.execute(f"LOAD {ext};")
    except Exception as exc:
        print(f"WARNING: optional DuckDB extension '{ext}' failed: {exc}")
PY

echo "Repository environment setup completed successfully."
