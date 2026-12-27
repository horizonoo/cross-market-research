-- Bi-Temporal Point-in-Time (PIT) Cross-Market DuckDB / DuckLake Schema
-- Idempotent DDL aligned with Section 1.2 of the system architecture blueprint.
-- Never UPDATE historical rows in fact_financials_pit; INSERT new restatement_version rows.

-- 1. Permanent security entity mapping (SCD Type 2: prevents ticker reuse & survivorship bias)
CREATE TABLE IF NOT EXISTS dim_security_map_scd2 (
    entity_figi VARCHAR NOT NULL,       -- OpenFIGI Share Class / Composite FIGI
    market VARCHAR NOT NULL,            -- 'US', 'HK', 'CN', 'INDEX'
    ticker VARCHAR NOT NULL,            -- Canonical code: GOOGL / 00700 / 600519
    cik VARCHAR,                        -- US 10-digit SEC CIK
    isin VARCHAR,
    permid VARCHAR,                     -- LSEG Open PermID
    company_name VARCHAR NOT NULL,
    sector_gics VARCHAR,
    archetype_tag VARCHAR,              -- HYPERSCALER/SAAS/CYCLICAL/CASH_COW/FINANCIAL/BIOTECH_OPT
    accounting_std VARCHAR NOT NULL,    -- 'US_GAAP', 'IFRS', 'CAS'
    valid_from DATE NOT NULL,
    valid_to DATE DEFAULT DATE '9999-12-31',
    is_delisted BOOLEAN DEFAULT FALSE,
    delist_date DATE,
    PRIMARY KEY (entity_figi, valid_from)
);

-- 2. Bi-temporal Point-in-Time financial facts (append-only on restatements)
CREATE TABLE IF NOT EXISTS fact_financials_pit (
    entity_figi VARCHAR NOT NULL,
    period_end_date DATE NOT NULL,      -- Fiscal period end (Valid Time)
    fiscal_year SMALLINT NOT NULL,
    fiscal_period VARCHAR NOT NULL,     -- 'Q1','Q2','Q3','Q4','H1','9M','FY'
    basis_type VARCHAR NOT NULL,        -- 'QUARTERLY','YTD','TTM','ANNUAL'
    filing_date DATE NOT NULL,          -- Public release date (Knowledge Time)
    filing_ts_utc TIMESTAMP,            -- Exact filing timestamp in UTC
    restatement_version SMALLINT NOT NULL DEFAULT 1,
    is_as_reported BOOLEAN NOT NULL,    -- TRUE = first filing; FALSE = restatement
    currency VARCHAR(3) NOT NULL,
    metric_code VARCHAR NOT NULL,       -- REV, CORE_EBIT, GAAP_NI, NON_OP_MTM, SBC, DA, CAPEX, RPO, etc.
    metric_value DOUBLE NOT NULL,
    source_vendor VARCHAR NOT NULL,     -- 'SEC_EDGAR','SHARADAR','TUSHARE','EODHD','MANUAL_AUDIT'
    source_doc_hash VARCHAR,            -- SHA-256 hash of source filing PDF/HTML
    PRIMARY KEY (entity_figi, period_end_date, basis_type, filing_date, restatement_version, metric_code)
);

-- 3. Raw unadjusted EOD prices with split and total-return adjustment factors
CREATE TABLE IF NOT EXISTS fact_prices_eod (
    entity_figi VARCHAR NOT NULL,
    trade_date DATE NOT NULL,
    currency VARCHAR(3) NOT NULL,
    open_raw DOUBLE,
    high_raw DOUBLE,
    low_raw DOUBLE,
    close_raw DOUBLE NOT NULL,
    volume_raw BIGINT,
    turnover_raw DOUBLE,
    adj_factor_split DOUBLE NOT NULL DEFAULT 1.0,
    adj_factor_tr DOUBLE NOT NULL DEFAULT 1.0,
    shares_out_pit DOUBLE,
    PRIMARY KEY (entity_figi, trade_date)
);

-- 4. Corporate actions (dividends, splits, consolidations, rights issues, spinoffs)
CREATE TABLE IF NOT EXISTS fact_corp_actions (
    entity_figi VARCHAR NOT NULL,
    ex_date DATE NOT NULL,
    action_type VARCHAR NOT NULL,       -- 'CASH_DIV','SPLIT','CONSOLIDATION','RIGHTS_ISSUE','SPINOFF'
    ratio_or_amount DOUBLE NOT NULL,
    currency VARCHAR(3),
    details_json JSON,
    PRIMARY KEY (entity_figi, ex_date, action_type)
);

-- 5. Global broad/sector index daily valuation metrics
CREATE TABLE IF NOT EXISTS fact_index_daily (
    index_figi VARCHAR NOT NULL,
    trade_date DATE NOT NULL,
    close_price DOUBLE NOT NULL,
    total_return_idx DOUBLE,
    pe_ttm_weighted DOUBLE,
    pe_fwd_12m DOUBLE,
    pb_lf_weighted DOUBLE,
    div_yield_pct DOUBLE,
    net_buyback_pct DOUBLE,
    cape_10y DOUBLE,
    roe_ttm_pct DOUBLE,
    PRIMARY KEY (index_figi, trade_date)
);

-- 6. Index constituents PIT membership & weights (for drift adjustment / re-simulation)
CREATE TABLE IF NOT EXISTS fact_index_constituents_pit (
    index_figi VARCHAR NOT NULL,
    constituent_figi VARCHAR NOT NULL,
    effective_from DATE NOT NULL,
    effective_to DATE DEFAULT DATE '9999-12-31',
    weight_pct DOUBLE,
    PRIMARY KEY (index_figi, constituent_figi, effective_from)
);

-- 7. Macro rates & ALFRED vintage series
CREATE TABLE IF NOT EXISTS fact_macro_vintage (
    series_id VARCHAR NOT NULL,         -- 'DGS10','DFII10','CN_CGB_10Y','USDCNY'
    obs_date DATE NOT NULL,
    vintage_date DATE NOT NULL,         -- ALFRED first release or revision date
    obs_value DOUBLE NOT NULL,
    PRIMARY KEY (series_id, obs_date, vintage_date)
);

-- 8. Unstructured research document index (supports DuckDB FTS BM25)
CREATE TABLE IF NOT EXISTS dim_research_documents (
    doc_hash VARCHAR PRIMARY KEY,
    entity_figi VARCHAR,
    market VARCHAR,
    symbol VARCHAR,
    doc_type VARCHAR NOT NULL,          -- '10K','10Q','AR_CN','AR_HK','TRANSCRIPT','DEEP_THESIS','EARNINGS_NOTE'
    published_at TIMESTAMP NOT NULL,
    gdrive_file_id VARCHAR,
    local_md_path VARCHAR NOT NULL,
    yaml_meta_json JSON,
    full_text_md VARCHAR
);

-- Reference Anti-Look-Ahead Query (replace DATE '2025-06-01' with target :as_of_date):
--
-- WITH ranked_pit AS (
--     SELECT *,
--            ROW_NUMBER() OVER (
--                PARTITION BY entity_figi, period_end_date, basis_type, metric_code
--                ORDER BY filing_date DESC, restatement_version DESC
--            ) AS rn
--     FROM fact_financials_pit
--     WHERE filing_date <= DATE '2025-06-01'
-- )
-- SELECT entity_figi, period_end_date, filing_date, restatement_version, metric_code, metric_value
-- FROM ranked_pit
-- WHERE rn = 1;
