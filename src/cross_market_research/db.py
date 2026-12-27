"""Bi-temporal Point-in-Time (PIT) DuckDB lakehouse helpers."""

from __future__ import annotations

from datetime import date
from pathlib import Path

import duckdb

from .config import DEFAULT_SCHEMA_PATH

EXPECTED_PIT_TABLES: tuple[str, ...] = (
    "dim_security_map_scd2",
    "fact_financials_pit",
    "fact_prices_eod",
    "fact_corp_actions",
    "fact_index_daily",
    "fact_index_constituents_pit",
    "fact_macro_vintage",
    "dim_research_documents",
)


def init_pit_database(
    db_path: str | Path = ":memory:",
    schema_path: Path = DEFAULT_SCHEMA_PATH,
) -> duckdb.DuckDBPyConnection:
    """Create or open a DuckDB database and apply the idempotent PIT schema DDL."""
    db_target = str(db_path)
    if db_target != ":memory:":
        Path(db_target).parent.mkdir(parents=True, exist_ok=True)

    ddl = Path(schema_path).read_text(encoding="utf-8")
    con = duckdb.connect(db_target)
    con.execute(ddl)
    return con


def connect_readonly_sandbox(db_path: str | Path) -> duckdb.DuckDBPyConnection:
    """Open a DuckDB database in read-only mode with mandatory sandbox hardening.

    ``--read-only`` / ``read_only=True`` alone does not block external file reads
    or ``COPY TO``. Disabling external access and locking configuration prevents
    sandbox escapes for agent/MCP queries.
    """
    con = duckdb.connect(str(db_path), read_only=True)
    con.execute("SET enable_external_access = false;")
    con.execute("SET lock_configuration = true;")
    return con


def query_pit_as_of(
    con: duckdb.DuckDBPyConnection,
    as_of_date: str | date,
    entity_figi: str | None = None,
) -> list[dict[str, object]]:
    """Return latest known financial facts as of ``as_of_date`` without look-ahead bias."""
    as_of_iso = (
        as_of_date.isoformat() if isinstance(as_of_date, date) else str(as_of_date)
    )

    params: list[object] = [as_of_iso]
    entity_clause = ""
    if entity_figi is not None:
        entity_clause = " AND entity_figi = ?"
        params.append(entity_figi)

    sql = f"""
        WITH ranked_pit AS (
            SELECT *,
                   ROW_NUMBER() OVER (
                       PARTITION BY entity_figi, period_end_date, basis_type, metric_code
                       ORDER BY filing_date DESC, restatement_version DESC
                   ) AS rn
            FROM fact_financials_pit
            WHERE filing_date <= CAST(? AS DATE){entity_clause}
        )
        SELECT entity_figi,
               period_end_date,
               fiscal_year,
               fiscal_period,
               basis_type,
               filing_date,
               filing_ts_utc,
               restatement_version,
               is_as_reported,
               currency,
               metric_code,
               metric_value,
               source_vendor,
               source_doc_hash
        FROM ranked_pit
        WHERE rn = 1
        ORDER BY entity_figi, period_end_date, basis_type, metric_code
    """
    cursor = con.execute(sql, params)
    columns = [desc[0] for desc in cursor.description]
    return [dict(zip(columns, row)) for row in cursor.fetchall()]
