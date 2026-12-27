# cross-market-research

面向个人与小型团队的机构级跨市场（**美股 US / 港股 HK / A 股 CN**）深度投研与双时态 Point-in-Time（PIT）DuckDB 湖仓工程仓库。

## 资产分工：GitHub vs. Google Drive

- **GitHub（本仓库）**：保存代码、依赖声明、双时态 DuckDB PIT DDL、研报模板、环境初始化脚本及可复用的 AI Skill / Rules。
- **Google Drive**：保存长篇深度估值报告（如 Google Docs / Markdown 归档）、总索引（`00_深度研究总索引（按日期排序）`）及原始财报/文档，通过 `gdrive` CLI 或 `rclone copy`（只读单向增量）按需引用，不直接混入代码仓库。
- **云端计算层（Antigravity Remote Agents VM）**：运行数据分析、回测扫描、模型构建与测试；本地生成的 `.duckdb` / `.parquet` 数据文件默认被 `.gitignore` 忽略。

## 目录结构

```text
cross-market-research/
├── .agents/
│   ├── environment.json                              # Remote Agents 自动环境初始化入口
│   └── skills/cross-market-investment-research/      # 项目专属投研 Skill 与参考文件
├── docs/
│   └── templates/
│       └── latest_thesis_template.md                 # PanWatch 兼容的 LATEST_THESIS.md 模板
├── scripts/
│   ├── setup_env.sh                                  # 幂等、非交互云端/本地环境安装脚本
│   └── init_pit_db.py                                # 初始化并校验 8 张 PIT 数据表
├── sql/
│   └── pit_schema.sql                                # 双时态 PIT DuckDB / DuckLake 建表 DDL
├── src/
│   └── cross_market_research/
│       ├── __init__.py
│       ├── config.py                                 # 路径、市场、archetype 与可选环境变量名
│       └── db.py                                     # 初始化、只读沙箱加固与防未来函数查询
├── tests/
│   └── test_pit_schema.py                            # Schema 幂等性、PIT 查询与沙箱安全测试
├── .gitignore
├── pyproject.toml
└── README.md
```

## Antigravity Remote Agents 自动初始化

每次新建云端对话时，Antigravity 会自动读取本仓库的 `.agents/environment.json` 并执行：

```bash
bash scripts/setup_env.sh
```

脚本会幂等安装：
- `duckdb` CLI `v2.0.1`（安装至 `~/.local/bin/duckdb`）
- `rclone`（用于 Google Drive 单向增量同步）
- 本项目 Python 包（可编辑模式 `-e ".[dev]"`，包含金融/数据科学/解析/测试工具链）
- DuckDB 扩展：`parquet`、`json`、`fts`（以及可选的 `vss`、`ducklake`）

同时，`.agents/skills/cross-market-investment-research/` 中的 Skill 会随仓库自动加载到新对话中。

## 快速开始

```bash
# 1. 安装/校验运行环境（幂等，可重复执行）
bash scripts/setup_env.sh

# 2. 初始化本地 PIT 湖仓（默认生成 data/pit_lakehouse.duckdb）
python3 scripts/init_pit_db.py

# 3. 运行单元测试（使用 python3 -m pytest 以避免命中全局 pipx 隔离环境）
python3 -m pytest -v
```

### 按需安装的重量级 PDF/OCR 解析器

为保持云端环境启动轻量，重型解析包未列入默认依赖，可按需安装：

```bash
# 英文 SEC 财报与复杂表格
uv pip install -e ".[pdf-en]"

# 中文/CJK 年报与公式
uv pip install -e ".[pdf-cn]"
```

## 可选环境变量说明

> **安全提示**：切勿将任何 API Key、Token 或凭据硬编码进仓库文件或 `.agents/environment.json`。请在 **Antigravity Project Settings > Environment** 中以 **Network Secrets**（优先）或 **Environment Variables** 形式配置。

- `EDGAR_IDENTITY`：SEC EDGAR 合规请求所需的 User-Agent 联系标识（严格控制 ≤10 req/s）
- `FRED_API_KEY`：FRED / ALFRED 宏观与 vintage 数据密钥
- `OPENFIGI_API_KEY`：OpenFIGI 永久证券实体映射密钥
- `TUSHARE_TOKEN`：A 股/港股数据源 Token
- `SHARADAR_API_KEY`：美股 PIT 基本面数据源密钥
- `EODHD_API_KEY`：跨市场行情与公司行为数据源密钥
- `PANWATCH_PAT`：PanWatch 监控联动 Token

## 安全护栏

面向 Agent / MCP 的 DuckDB 只读查询请始终使用 `connect_readonly_sandbox()`，除 `read_only=True` 外强制执行：

```sql
SET enable_external_access = false;
SET lock_configuration = true;
```

以防止通过 `read_csv(...)`、`COPY TO` 等外部访问能力越界读写宿主机文件。
