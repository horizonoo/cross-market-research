"""Unit tests for the bi-temporal DuckDB PIT schema and sandbox helpers."""

from __future__ import annotations

from pathlib import Path

import duckdb
import pytest

from cross_market_research import (
    EXPECTED_PIT_TABLES,
    connect_readonly_sandbox,
    init_pit_database,
    query_pit_as_of,
)


def test_init_pit_database_creates_all_eight_tables() -> None:
    con = init_pit_database(":memory:")
    try:
        # Apply schema a second time to verify DDL idempotency on the same DB.
        ddl = (Path(__file__).resolve().parents[1] / "sql" / "pit_schema.sql").read_text(
            encoding="utf-8"
        )
        con.execute(ddl)

        tables = {row[0] for row in con.execute("SHOW TABLES").fetchall()}
        assert len(EXPECTED_PIT_TABLES) == 8
        assert set(EXPECTED_PIT_TABLES).issubset(tables)
    finally:
        con.close()


def test_bitemporal_pit_as_of_prevents_lookahead_and_handles_restatements() -> None:
    con = init_pit_database(":memory:")
    try:
        con.execute(
            """
            INSERT INTO fact_financials_pit (
                entity_figi, period_end_date, fiscal_year, fiscal_period, basis_type,
                filing_date, filing_ts_utc, restatement_version, is_as_reported,
                currency, metric_code, metric_value, source_vendor, source_doc_hash
            ) VALUES
            (
                'BBG009S39JX6', DATE '2024-12-31', 2024, 'FY', 'ANNUAL',
                DATE '2025-02-05', TIMESTAMP '2025-02-05 21:00:00', 1, TRUE,
                'USD', 'CORE_EBIT', 100.0, 'SEC_EDGAR', 'hash_v1'
            ),
            (
                'BBG009S39JX6', DATE '2024-12-31', 2024, 'FY', 'ANNUAL',
                DATE '2025-05-01', TIMESTAMP '2025-05-01 21:00:00', 2, FALSE,
                'USD', 'CORE_EBIT', 95.0, 'SEC_EDGAR', 'hash_v2'
            );
            """
        )

        before_restatement = query_pit_as_of(con, "2025-03-01", "BBG009S39JX6")
        assert len(before_restatement) == 1
        assert before_restatement[0]["restatement_version"] == 1
        assert before_restatement[0]["metric_value"] == 100.0

        after_restatement = query_pit_as_of(con, "2025-06-01", "BBG009S39JX6")
        assert len(after_restatement) == 1
        assert after_restatement[0]["restatement_version"] == 2
        assert after_restatement[0]["metric_value"] == 95.0
    finally:
        con.close()


def test_readonly_sandbox_hardening_blocks_external_access(tmp_path: Path) -> None:
    db_file = tmp_path / "sandbox_test.duckdb"
    writer = init_pit_database(db_file)
    writer.close()

    reader = connect_readonly_sandbox(db_file)
    try:
        count = reader.execute("SELECT COUNT(*) FROM fact_financials_pit").fetchone()
        assert count == (0,)

        with pytest.raises(duckdb.Error):
            reader.execute("SELECT * FROM read_csv('/etc/hosts')").fetchall()

        with pytest.raises(duckdb.Error):
            reader.execute("SET enable_external_access = true;")
    finally:
        reader.close()
