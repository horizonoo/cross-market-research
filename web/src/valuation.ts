import type { DcfInputs, ResearchThesis, SotpSegment } from './types';

export interface SotpSegmentResult {
  name: string;
  metricLabel: string;
  metricValue: number;
  multiple: number;
  ev: number;
}

export interface SotpSummary {
  segments: SotpSegmentResult[];
  operatingEv: number;
  totalEv: number;
  netCash: number;
  hqDrag: number;
  equityValue: number;
  sharesOut: number;
  perShare: number;
}

export function computeSotp(
  segments: SotpSegment[],
  netCash: number,
  hqDrag: number,
  sharesOut: number
): SotpSummary {
  const safeShares = Math.max(0.001, Number.isFinite(sharesOut) ? sharesOut : 1);
  const segResults: SotpSegmentResult[] = segments.map((s) => ({
    ...s,
    ev: (Number.isFinite(s.metricValue) ? s.metricValue : 0) *
      (Number.isFinite(s.multiple) ? s.multiple : 0),
  }));
  const operatingEv = segResults.reduce((acc, s) => acc + s.ev, 0);
  const safeCash = Number.isFinite(netCash) ? netCash : 0;
  const safeDrag = Math.max(0, Number.isFinite(hqDrag) ? hqDrag : 0);
  const equityValue = operatingEv + safeCash - safeDrag;
  return {
    segments: segResults,
    operatingEv,
    totalEv: operatingEv - safeDrag,
    netCash: safeCash,
    hqDrag: safeDrag,
    equityValue,
    sharesOut: safeShares,
    perShare: equityValue / safeShares,
  };
}

export interface DcfYearRow {
  year: number;
  growth: number;
  revenue: number;
  ebit: number;
  nopat: number;
  da: number;
  capex: number;
  deltaNwc: number;
  ufcfEcon: number;
  discountFactor: number;
  pvUfcf: number;
}

export interface DcfSummary {
  rows: DcfYearRow[];
  ebitMargin: number;
  pvExplicit: number;
  terminalNopatNext: number;
  reinvestmentRate: number;
  terminalUfcfNext: number;
  terminalValue: number;
  pvTerminal: number;
  enterpriseValue: number;
  equityValue: number;
  perShare: number;
  tvSharePct: number;
  validSpread: boolean;
}

export function computeEconomicDcf(
  inputs: DcfInputs,
  netCash: number,
  hqDrag: number,
  sharesOut: number
): DcfSummary {
  const safeRev0 = Math.max(0.001, inputs.revenueBase || 0.001);
  const safeShares = Math.max(0.001, sharesOut || 1);
  const ebitMargin = inputs.baseEbit / safeRev0;
  const wacc = inputs.wacc;
  const g = inputs.terminalGrowth;
  const ronic = Math.max(0.01, inputs.ronic);
  const spread = wacc - g;
  const validSpread = spread > 0.005;

  const rows: DcfYearRow[] = [];
  let prevRev = safeRev0;
  let pvExplicit = 0;

  for (let year = 1; year <= 10; year += 1) {
    const growth = year <= 5 ? inputs.growthY1to5 : inputs.growthY6to10;
    const revenue = prevRev * (1 + growth);
    const ebit = revenue * ebitMargin;
    const nopat = ebit * (1 - inputs.taxRate);
    const da = revenue * inputs.daPct;
    const capex = revenue * inputs.capexPct;
    const deltaNwc = (revenue - prevRev) * inputs.nwcPct;
    // Economic UFCF strictly ex-SBC: EBIT*(1-t) + D&A - CapEx - deltaNWC
    const ufcfEcon = nopat + da - capex - deltaNwc;
    const discountFactor = 1 / Math.pow(1 + wacc, year);
    const pvUfcf = ufcfEcon * discountFactor;

    rows.push({
      year,
      growth,
      revenue,
      ebit,
      nopat,
      da,
      capex,
      deltaNwc,
      ufcfEcon,
      discountFactor,
      pvUfcf,
    });

    pvExplicit += pvUfcf;
    prevRev = revenue;
  }

  const lastRow = rows[rows.length - 1];
  const terminalNopatNext = lastRow.nopat * (1 + g);
  // Damodaran steady-state reinvestment constraint: UFCF_{T+1} = NOPAT_{T+1} * (1 - g / RONIC)
  const reinvestmentRate = g / ronic;
  const terminalUfcfNext = terminalNopatNext * (1 - reinvestmentRate);
  const terminalValue = validSpread ? terminalUfcfNext / spread : 0;
  const pvTerminal = validSpread ? terminalValue / Math.pow(1 + wacc, 10) : 0;

  const enterpriseValue = pvExplicit + pvTerminal;
  const equityValue = enterpriseValue + netCash - Math.max(0, hqDrag);
  const perShare = equityValue / safeShares;
  const tvSharePct = enterpriseValue > 0 ? (pvTerminal / enterpriseValue) * 100 : 0;

  return {
    rows,
    ebitMargin,
    pvExplicit,
    terminalNopatNext,
    reinvestmentRate,
    terminalUfcfNext,
    terminalValue,
    pvTerminal,
    enterpriseValue,
    equityValue,
    perShare,
    tvSharePct,
    validSpread,
  };
}

export interface SensitivityMatrix {
  waccValues: number[];
  growthValues: number[];
  grid: (number | null)[][];
}

export function buildDcfSensitivityMatrix(
  inputs: DcfInputs,
  netCash: number,
  hqDrag: number,
  sharesOut: number
): SensitivityMatrix {
  const waccSteps = [-0.015, -0.0075, 0, 0.0075, 0.015];
  const growthSteps = [-0.01, -0.005, 0, 0.005, 0.01];

  const waccValues = waccSteps.map((d) =>
    Math.min(0.25, Math.max(0.02, Number((inputs.wacc + d).toFixed(4))))
  );
  const growthValues = growthSteps.map((d) =>
    Math.min(0.06, Math.max(-0.02, Number((inputs.terminalGrowth + d).toFixed(4))))
  );

  const grid = waccValues.map((wacc) =>
    growthValues.map((terminalGrowth) => {
      if (wacc - terminalGrowth <= 0.005) return null;
      const res = computeEconomicDcf(
        { ...inputs, wacc, terminalGrowth },
        netCash,
        hqDrag,
        sharesOut
      );
      return Number.isFinite(res.perShare) ? res.perShare : null;
    })
  );

  return { waccValues, growthValues, grid };
}

export function generatePanWatchMarkdown(
  thesis: ResearchThesis,
  sotpPerShare: number,
  dcfPerShare: number
): string {
  const today = new Date().toISOString().slice(0, 10);
  const triggersYaml = thesis.falsificationTriggers
    .map((t) => `  - "${t.replace(/"/g, '\\"')}"`)
    .join('\n');

  const anchor = `SOTP Base ${thesis.currency} ${sotpPerShare.toFixed(1)} | 10Y Economic DCF (ex-SBC) ${thesis.currency} ${dcfPerShare.toFixed(1)}`;
  const triggersBullet = thesis.falsificationTriggers
    .map((t, i) => `  ${i + 1}. ${t}`)
    .join('\n');

  return `---
schema_version: "1.0"
market: "${thesis.market}"
symbol: "${thesis.symbol}"
company_name: "${thesis.companyName.replace(/"/g, '\\"')}"
archetype: "${thesis.archetype}"
as_of_date: "${today}"
conviction: "${thesis.conviction}"
stance: "${thesis.stance}"
traffic_light: "${thesis.trafficLight}"
currency: "${thesis.currency}"
current_ref_price: ${thesis.currentPrice.toFixed(2)}
fair_value_bear: ${thesis.fairValueBear.toFixed(2)}
fair_value_base: ${thesis.fairValueBase.toFixed(2)}
fair_value_bull: ${thesis.fairValueBull.toFixed(2)}
buy_below: ${thesis.buyBelow.toFixed(2)}
trim_above: ${thesis.trimAbove.toFixed(2)}
key_valuation_anchor: "${anchor}"
falsification_triggers:
${triggersYaml || '  - "待补充量化证伪触发条件"'}
next_catalyst_date: "${thesis.nextCatalystDate}"
---

<!-- PANWATCH_BRIEF_START -->

## 核心投研结论（供 PanWatch Agent 直接读取，≤1,500 Tokens）

- **错杀本质 / 核心论点**：${thesis.coreThesis || '待补充核心论点。'}
- **核心盈利与估值锚**：${thesis.valuationAnchor || anchor}；SOTP 隐含每股价值 ${thesis.currency} ${sotpPerShare.toFixed(2)}，10 年经济口径 DCF（不加回 SBC）隐含每股价值 ${thesis.currency} ${dcfPerShare.toFixed(2)}；三情景区间 Bear ${thesis.fairValueBear.toFixed(1)} / Base ${thesis.fairValueBase.toFixed(1)} / Bull ${thesis.fairValueBull.toFixed(1)}。
- **交易与风控纪律**：\`buy_below\` = ${thesis.buyBelow.toFixed(2)} / \`trim_above\` = ${thesis.trimAbove.toFixed(2)}，下一核心催化日：${thesis.nextCatalystDate || '待定'}。
- **红绿灯证伪触发器**：
${triggersBullet || '  - 暂无'}

<!-- PANWATCH_BRIEF_END -->

## 模型快照参数

- 净现金（纯现金/债券扣有息负债）：${thesis.currency} ${thesis.netCash.toFixed(1)} B
- 总部/共享研发拖累资本化扣除：${thesis.currency} ${thesis.hqDrag.toFixed(1)} B
- 稀释总股本：${thesis.sharesOut.toFixed(3)} B 股
- 经济口径 DCF 参数：WACC ${(thesis.dcfInputs.wacc * 100).toFixed(2)}%、永续增速 g ${(thesis.dcfInputs.terminalGrowth * 100).toFixed(2)}%、稳态 RONIC ${(thesis.dcfInputs.ronic * 100).toFixed(1)}%
`;
}

export function formatMoney(value: number, currencySymbol: string, digits = 1): string {
  if (!Number.isFinite(value)) return '—';
  const sign = value < 0 ? '-' : '';
  return `${sign}${currencySymbol}${Math.abs(value).toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
}

export function formatPct(value: number, digits = 1): string {
  if (!Number.isFinite(value)) return '—';
  return `${(value * 100).toFixed(digits)}%`;
}
