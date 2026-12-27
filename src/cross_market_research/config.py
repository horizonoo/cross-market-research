"""Typed configuration constants for the cross-market research system.

No secrets, API keys, or tokens are defined or hardcoded in this module.
Configure optional credentials via Antigravity Project Environment variables
or Network Secrets.
"""

from pathlib import Path

REPO_ROOT: Path = Path(__file__).resolve().parents[2]
DEFAULT_SCHEMA_PATH: Path = REPO_ROOT / "sql" / "pit_schema.sql"
DEFAULT_DB_PATH: Path = REPO_ROOT / "data" / "pit_lakehouse.duckdb"

SUPPORTED_MARKETS: tuple[str, ...] = ("US", "HK", "CN", "INDEX")

STOCK_ARCHETYPES: tuple[str, ...] = (
    "HYPERSCALER",
    "SAAS",
    "CYCLICAL",
    "CASH_COW",
    "FINANCIAL",
    "BIOTECH_OPT",
)

OPTIONAL_ENV_VARS: tuple[str, ...] = (
    "EDGAR_IDENTITY",
    "FRED_API_KEY",
    "OPENFIGI_API_KEY",
    "TUSHARE_TOKEN",
    "SHARADAR_API_KEY",
    "EODHD_API_KEY",
    "PANWATCH_PAT",
)
