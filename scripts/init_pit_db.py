#!/usr/bin/env python3
"""Initialize and verify the bi-temporal DuckDB PIT lakehouse schema."""

from __future__ import annotations

import argparse
from pathlib import Path

from cross_market_research.config import DEFAULT_DB_PATH, DEFAULT_SCHEMA_PATH
from cross_market_research.db import EXPECTED_PIT_TABLES, init_pit_database


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Initialize the cross-market bi-temporal PIT DuckDB database."
    )
    parser.add_argument(
        "--db",
        type=Path,
        default=DEFAULT_DB_PATH,
        help=f"Target DuckDB file path (default: {DEFAULT_DB_PATH})",
    )
    parser.add_argument(
        "--schema",
        type=Path,
        default=DEFAULT_SCHEMA_PATH,
        help=f"Path to PIT SQL DDL file (default: {DEFAULT_SCHEMA_PATH})",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()
    con = init_pit_database(db_path=args.db, schema_path=args.schema)
    try:
        existing_tables = {row[0] for row in con.execute("SHOW TABLES").fetchall()}
        missing = [t for t in EXPECTED_PIT_TABLES if t not in existing_tables]
        if missing:
            raise RuntimeError(f"Missing expected PIT tables: {missing}")

        print(f"Initialized PIT DuckDB database: {args.db}")
        print(f"Schema source: {args.schema}")
        print(f"Verified {len(EXPECTED_PIT_TABLES)} tables:")
        for table in EXPECTED_PIT_TABLES:
            print(f"  - {table}")
        return 0
    finally:
        con.close()


if __name__ == "__main__":
    raise SystemExit(main())
