---
schema_version: "1.0"
market: "US"
symbol: "TICKER"
entity_figi: "BBG000000000"
company_name: "Company Name"
archetype: "HYPERSCALER"
as_of_date: "YYYY-MM-DD"
valid_until: "YYYY-MM-DD"
conviction: "HIGH"
stance: "ACCUMULATE_ON_DIP"
traffic_light: "GREEN"
current_ref_price: 0.00
fair_value_bear: 0.00
fair_value_base: 0.00
fair_value_bull: 0.00
buy_below: 0.00
trim_above: 0.00
key_valuation_anchor: "SOTP Base $X | 10Y Economic DCF (ex-SBC) $Y | Core NTM P/E Zx"
falsification_triggers:
  - "Quantifiable red-light trigger 1 (e.g., core revenue growth < X% for 2 consecutive quarters)"
  - "Quantifiable red-light trigger 2 (e.g., operating margin drops below Y%)"
  - "Quantifiable red-light trigger 3 (e.g., CapEx/dilution or balance-sheet deterioration)"
next_catalyst_date: "YYYY-MM-DD"
source_gdrive_id: ""
---

<!-- PANWATCH_BRIEF_START -->

## 核心投研结论（供 PanWatch Agent 直接读取，≤1,500 Tokens）

- **错杀本质 / 核心论点**：简要区分非经营扰动/短期周期压制与真实核心经营趋势。
- **核心盈利与估值锚**：列示剥离非经营损益后的核心 EBIT/EPS、纯净现金桥接（勿重复计入上市股权）与三情景内在价值区间。
- **交易与风控纪律**：明确 `buy_below` / `trim_above` 执行区间与下一核心财报/催化验证日。

<!-- PANWATCH_BRIEF_END -->

## 完整深度分析与建模过程（供人类复盘与按需 RAG 检索）

在此保留完整分部拆解、SOTP 桥接表、10 年经济口径 DCF（不加回 SBC）敏感性矩阵、折旧墙推演、红绿灯季度追踪表及原始财报附注出处。
