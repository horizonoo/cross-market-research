import type { Timestamp } from 'firebase/firestore';

export type Market = 'US' | 'HK' | 'CN' | 'INDEX';

export type Archetype =
  | 'HYPERSCALER'
  | 'SAAS'
  | 'CYCLICAL'
  | 'CASH_COW'
  | 'FINANCIAL'
  | 'BIOTECH_OPT';

export type Stance =
  | 'STRONG_BUY'
  | 'ACCUMULATE_ON_DIP'
  | 'HOLD'
  | 'TRIM'
  | 'AVOID';

export type Conviction = 'HIGH' | 'MEDIUM' | 'LOW';

export type TrafficLight = 'GREEN' | 'YELLOW' | 'RED';

export type Currency = 'USD' | 'HKD' | 'CNY';

export interface SotpSegment {
  name: string;
  metricLabel: string;
  metricValue: number;
  multiple: number;
}

export interface DcfInputs {
  revenueBase: number;
  baseEbit: number;
  taxRate: number;
  daPct: number;
  capexPct: number;
  nwcPct: number;
  growthY1to5: number;
  growthY6to10: number;
  terminalGrowth: number;
  ronic: number;
  wacc: number;
}

export interface ResearchThesisPayload {
  ownerId: string;
  market: Market;
  symbol: string;
  companyName: string;
  archetype: Archetype;
  stance: Stance;
  conviction: Conviction;
  trafficLight: TrafficLight;
  currency: Currency;
  currentPrice: number;
  fairValueBear: number;
  fairValueBase: number;
  fairValueBull: number;
  buyBelow: number;
  trimAbove: number;
  coreThesis: string;
  valuationAnchor: string;
  nextCatalystDate: string;
  falsificationTriggers: string[];
  sotpSegments: SotpSegment[];
  netCash: number;
  hqDrag: number;
  sharesOut: number;
  dcfInputs: DcfInputs;
}

export interface ResearchThesisDoc
  extends Omit<ResearchThesisPayload, 'falsificationTriggers' | 'sotpSegments'> {
  falsificationTriggersJson: string;
  sotpSegmentsJson: string;
}

export interface ResearchThesis extends ResearchThesisPayload {
  id: string;
  isShowcase?: boolean;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export interface QuarterlyCheckPayload {
  ownerId: string;
  thesisId: string;
  symbol: string;
  quarter: string;
  status: TrafficLight;
  metricSummary: string;
  actionTaken: string;
}

export interface QuarterlyCheck extends QuarterlyCheckPayload {
  id: string;
  isShowcase?: boolean;
  createdAt?: Timestamp | null;
  updatedAt?: Timestamp | null;
}

export const MARKET_OPTIONS: readonly Market[] = ['US', 'HK', 'CN', 'INDEX'];

export const ARCHETYPE_LABELS: Record<Archetype, string> = {
  HYPERSCALER: '超大规模科技',
  SAAS: 'SaaS 软件',
  CYCLICAL: '强周期',
  CASH_COW: '现金奶牛',
  FINANCIAL: '金融/银行保险',
  BIOTECH_OPT: '创新药/期权',
};

export const STANCE_LABELS: Record<Stance, string> = {
  STRONG_BUY: '重仓击球',
  ACCUMULATE_ON_DIP: '逢低布局',
  HOLD: '中性持有',
  TRIM: '逢高减持',
  AVOID: '回避观察',
};

export const CONVICTION_LABELS: Record<Conviction, string> = {
  HIGH: '高确信度',
  MEDIUM: '中确信度',
  LOW: '低确信度',
};

export const TRAFFIC_LIGHT_LABELS: Record<TrafficLight, string> = {
  GREEN: '绿灯 · 论点完好',
  YELLOW: '黄灯 · 密切观察',
  RED: '红灯 · 证伪预警',
};

export const CURRENCY_SYMBOL: Record<Currency, string> = {
  USD: '$',
  HKD: 'HK$',
  CNY: '¥',
};

export const SYMBOL_PATTERN = /^[A-Z0-9._-]+$/;
export const DATE_PATTERN = /^(|\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01]))$/;
