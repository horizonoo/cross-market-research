import { useEffect, useMemo, useState } from 'react';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  onSnapshot,
  query,
  serverTimestamp,
  updateDoc,
  where,
  type Unsubscribe,
} from 'firebase/firestore';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  Activity,
  AlertTriangle,
  Check,
  Copy,
  Download,
  ExternalLink,
  FileText,
  Layers,
  LogIn,
  LogOut,
  Plus,
  Save,
  Search,
  Sparkles,
  Trash2,
  TrendingUp,
} from 'lucide-react';
import {
  OperationType,
  auth,
  db,
  getStandaloneBrowserUrl,
  handleFirestoreError,
  isEmbeddedPreview,
  isPopupFallbackError,
  signInWithGoogle,
  signOutUser,
} from './firebase';
import {
  SHOWCASE_CHECKS,
  SHOWCASE_THESES,
  cloneShowcasePayload,
  createBlankThesisPayload,
} from './showcaseData';
import {
  ARCHETYPE_LABELS,
  CONVICTION_LABELS,
  CURRENCY_SYMBOL,
  DATE_PATTERN,
  MARKET_OPTIONS,
  STANCE_LABELS,
  SYMBOL_PATTERN,
  TRAFFIC_LIGHT_LABELS,
  type Archetype,
  type Conviction,
  type Currency,
  type Market,
  type QuarterlyCheck,
  type QuarterlyCheckPayload,
  type ResearchThesis,
  type ResearchThesisDoc,
  type ResearchThesisPayload,
  type SotpSegment,
  type Stance,
  type TrafficLight,
} from './types';
import {
  buildDcfSensitivityMatrix,
  computeEconomicDcf,
  computeSotp,
  formatMoney,
  formatPct,
  generatePanWatchMarkdown,
} from './valuation';

type ActiveTab = 'thesis' | 'sotp' | 'dcf' | 'checks';

type ToastMessage = {
  kind: 'info' | 'warn' | 'err' | 'ok';
  text: string;
};

function clamp(num: number, min: number, max: number, fallback = min): number {
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, num));
}

function formatErrorCode(err: unknown): string {
  if (err && typeof err === 'object' && 'code' in err) {
    const code = (err as { code?: unknown }).code;
    if (typeof code === 'string' && code.length > 0) {
      return `（${code}）`;
    }
  }
  return '';
}

function isValidCalendarDate(value: string): boolean {
  if (value === '') return true;
  if (!DATE_PATTERN.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

function serializeThesisDoc(payload: ResearchThesisPayload): ResearchThesisDoc {
  const { falsificationTriggers, sotpSegments, ...rest } = payload;
  const falsificationTriggersJson = JSON.stringify(falsificationTriggers);
  if (falsificationTriggersJson.length > 2500) {
    throw new Error('证伪触发器总长度超出上限（最多 2,500 字符），请精简后保存。');
  }
  const sotpSegmentsJson = JSON.stringify(sotpSegments);
  if (sotpSegmentsJson.length > 4000) {
    throw new Error('SOTP 分部数据总长度超出上限（最多 4,000 字符），请精简后保存。');
  }
  return {
    ...rest,
    falsificationTriggersJson,
    sotpSegmentsJson,
  };
}

function deserializeThesisDoc(
  id: string,
  data: ResearchThesisDoc & {
    createdAt?: ResearchThesis['createdAt'];
    updatedAt?: ResearchThesis['updatedAt'];
  }
): ResearchThesis {
  let falsificationTriggers: string[] = [];
  try {
    const parsed = JSON.parse(data.falsificationTriggersJson || '[]');
    if (Array.isArray(parsed)) {
      falsificationTriggers = parsed
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.slice(0, 300))
        .slice(0, 6);
    }
  } catch {
    falsificationTriggers = [];
  }

  let sotpSegments: SotpSegment[] = [];
  try {
    const parsed = JSON.parse(data.sotpSegmentsJson || '[]');
    if (Array.isArray(parsed)) {
      sotpSegments = parsed
        .filter(
          (item): item is Record<string, unknown> =>
            Boolean(item) && typeof item === 'object' && !Array.isArray(item)
        )
        .slice(0, 10)
        .map((item) => ({
          name: typeof item.name === 'string' ? item.name.slice(0, 80) : '未命名分部',
          metricLabel:
            typeof item.metricLabel === 'string' ? item.metricLabel.slice(0, 40) : '指标',
          metricValue:
            typeof item.metricValue === 'number' && Number.isFinite(item.metricValue)
              ? clamp(item.metricValue, -100000, 1000000, 0)
              : 0,
          multiple:
            typeof item.multiple === 'number' && Number.isFinite(item.multiple)
              ? clamp(item.multiple, 0, 500, 0)
              : 0,
        }));
    }
  } catch {
    sotpSegments = [];
  }

  const { falsificationTriggersJson: _tj, sotpSegmentsJson: _sj, ...rest } = data;
  return {
    id,
    ...rest,
    falsificationTriggers,
    sotpSegments,
  };
}

function sanitizeThesisForWrite(
  draft: ResearchThesis,
  ownerId: string
): ResearchThesisPayload {
  const symbolClean = draft.symbol
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9._-]/g, '');
  if (!symbolClean || !SYMBOL_PATTERN.test(symbolClean) || symbolClean.length > 32) {
    throw new Error('标的代码仅支持大写字母、数字、点、下划线或连字符（1-32位）。');
  }
  const companyName = draft.companyName.trim().slice(0, 120);
  if (!companyName) {
    throw new Error('请填写公司或指数名称。');
  }
  const nextCatalystDate = draft.nextCatalystDate.trim();
  if (!isValidCalendarDate(nextCatalystDate)) {
    throw new Error('下次催化日期需留空或为有效的 YYYY-MM-DD 公历日期。');
  }

  const falsificationTriggers = draft.falsificationTriggers
    .map((t) => t.trim().slice(0, 300))
    .filter((t) => t.length > 0)
    .slice(0, 6);

  const sotpSegments = draft.sotpSegments.slice(0, 10).map((s) => ({
    name: (s.name.trim() || '未命名分部').slice(0, 80),
    metricLabel: (s.metricLabel.trim() || '指标').slice(0, 40),
    metricValue: clamp(s.metricValue, -100000, 1000000, 0),
    multiple: clamp(s.multiple, 0, 500, 0),
  }));

  return {
    ownerId,
    market: draft.market,
    symbol: symbolClean,
    companyName,
    archetype: draft.archetype,
    stance: draft.stance,
    conviction: draft.conviction,
    trafficLight: draft.trafficLight,
    currency: draft.currency,
    currentPrice: clamp(draft.currentPrice, 0, 1000000, 0),
    fairValueBear: clamp(draft.fairValueBear, 0, 1000000, 0),
    fairValueBase: clamp(draft.fairValueBase, 0, 1000000, 0),
    fairValueBull: clamp(draft.fairValueBull, 0, 1000000, 0),
    buyBelow: clamp(draft.buyBelow, 0, 1000000, 0),
    trimAbove: clamp(draft.trimAbove, 0, 1000000, 0),
    coreThesis: draft.coreThesis.trim().slice(0, 4000),
    valuationAnchor: draft.valuationAnchor.trim().slice(0, 300),
    nextCatalystDate,
    falsificationTriggers,
    sotpSegments,
    netCash: clamp(draft.netCash, -1000000, 1000000, 0),
    hqDrag: clamp(draft.hqDrag, 0, 1000000, 0),
    sharesOut: clamp(draft.sharesOut, 0.001, 100000, 1),
    dcfInputs: {
      revenueBase: clamp(draft.dcfInputs.revenueBase, 0.001, 5000000, 1),
      baseEbit: clamp(draft.dcfInputs.baseEbit, -100000, 1000000, 0),
      taxRate: clamp(draft.dcfInputs.taxRate, 0, 0.6, 0.2),
      daPct: clamp(draft.dcfInputs.daPct, 0, 0.6, 0.04),
      capexPct: clamp(draft.dcfInputs.capexPct, 0, 1.0, 0.05),
      nwcPct: clamp(draft.dcfInputs.nwcPct, -0.3, 0.5, 0.02),
      growthY1to5: clamp(draft.dcfInputs.growthY1to5, -0.5, 0.8, 0.08),
      growthY6to10: clamp(draft.dcfInputs.growthY6to10, -0.3, 0.5, 0.05),
      terminalGrowth: clamp(draft.dcfInputs.terminalGrowth, -0.05, 0.06, 0.025),
      ronic: clamp(draft.dcfInputs.ronic, 0.01, 1.0, 0.15),
      wacc: clamp(draft.dcfInputs.wacc, 0.02, 0.25, 0.09),
    },
  };
}

function getZoneStatus(t: ResearchThesis): { label: string; cls: string } {
  if (t.buyBelow > 0 && t.currentPrice <= t.buyBelow) {
    return { label: '击球买入区', cls: 'zone-buy' };
  }
  if (t.trimAbove > 0 && t.currentPrice >= t.trimAbove) {
    return { label: '逢高减持区', cls: 'zone-trim' };
  }
  return { label: '观察持有区', cls: 'zone-hold' };
}

function calcUpside(base: number, current: number): number | null {
  if (!Number.isFinite(current) || current <= 0) return null;
  return (base - current) / current;
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [showBrowserSignInLink, setShowBrowserSignInLink] = useState(false);
  const [cloudTheses, setCloudTheses] = useState<ResearchThesis[]>([]);
  const [cloudChecks, setCloudChecks] = useState<QuarterlyCheck[]>([]);
  const [loadingCloud, setLoadingCloud] = useState(false);

  const [marketFilter, setMarketFilter] = useState<'ALL' | Market>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string>(SHOWCASE_THESES[0].id);
  const [draft, setDraft] = useState<ResearchThesis>(SHOWCASE_THESES[0]);
  const [isDirty, setIsDirty] = useState(false);
  const [activeTab, setActiveTab] = useState<ActiveTab>('thesis');
  const [busy, setBusy] = useState(false);
  const [toast, setToast] = useState<ToastMessage | null>(null);
  const [copiedMd, setCopiedMd] = useState(false);

  // Quarterly check form state
  const [checkQuarter, setCheckQuarter] = useState('2026Q4');
  const [checkStatus, setCheckStatus] = useState<TrafficLight>('GREEN');
  const [checkSummary, setCheckSummary] = useState('');
  const [checkAction, setCheckAction] = useState('');

  const embedded = useMemo(() => isEmbeddedPreview(), []);
  const standaloneUrl = useMemo(() => getStandaloneBrowserUrl(), []);

  useEffect(() => {
    let unsubTheses: Unsubscribe | null = null;
    let unsubChecks: Unsubscribe | null = null;

    const unsubAuth = onAuthStateChanged(auth, (nextUser) => {
      unsubTheses?.();
      unsubChecks?.();
      unsubTheses = null;
      unsubChecks = null;
      setUser(nextUser);
      setAuthReady(true);

      if (!nextUser) {
        setCloudTheses([]);
        setCloudChecks([]);
        setLoadingCloud(false);
        return;
      }

      setLoadingCloud(true);
      const thesesQ = query(
        collection(db, 'theses'),
        where('ownerId', '==', nextUser.uid)
      );
      unsubTheses = onSnapshot(
        thesesQ,
        (snap) => {
          const items: ResearchThesis[] = snap.docs.map((d) =>
            deserializeThesisDoc(
              d.id,
              d.data() as ResearchThesisDoc & {
                createdAt?: ResearchThesis['createdAt'];
                updatedAt?: ResearchThesis['updatedAt'];
              }
            )
          );
          items.sort((a, b) => a.symbol.localeCompare(b.symbol));
          setCloudTheses(items);
          setLoadingCloud(false);
        },
        (err) => {
          setLoadingCloud(false);
          try {
            handleFirestoreError(err, OperationType.LIST, 'theses');
          } catch {
            setToast({ kind: 'err', text: '读取个人标的列表失败，请稍后刷新重试。' });
          }
        }
      );

      const checksQ = query(
        collection(db, 'quarterlyChecks'),
        where('ownerId', '==', nextUser.uid)
      );
      unsubChecks = onSnapshot(
        checksQ,
        (snap) => {
          const items: QuarterlyCheck[] = snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as QuarterlyCheckPayload & {
              createdAt?: QuarterlyCheck['createdAt'];
              updatedAt?: QuarterlyCheck['updatedAt'];
            }),
          }));
          items.sort((a, b) => b.quarter.localeCompare(a.quarter));
          setCloudChecks(items);
        },
        (err) => {
          try {
            handleFirestoreError(err, OperationType.LIST, 'quarterlyChecks');
          } catch {
            setToast({ kind: 'err', text: '读取季度追踪记录失败。' });
          }
        }
      );
    });

    return () => {
      unsubAuth();
      unsubTheses?.();
      unsubChecks?.();
    };
  }, []);

  const visibleList = useMemo(() => {
    const base = user ? cloudTheses : SHOWCASE_THESES;
    const q = searchQuery.trim().toLowerCase();
    return base.filter((item) => {
      if (marketFilter !== 'ALL' && item.market !== marketFilter) return false;
      if (!q) return true;
      return (
        item.symbol.toLowerCase().includes(q) ||
        item.companyName.toLowerCase().includes(q)
      );
    });
  }, [user, cloudTheses, marketFilter, searchQuery]);

  // Keep selected thesis synced with the active source list when switching auth or list updates.
  useEffect(() => {
    const activeSource = user ? cloudTheses : SHOWCASE_THESES;
    if (activeSource.length === 0) {
      return;
    }
    const found = activeSource.find((t) => t.id === selectedId);
    if (!found) {
      const first = activeSource[0];
      setSelectedId(first.id);
      setDraft(first);
      setIsDirty(false);
    } else if (!isDirty) {
      setDraft(found);
    }
  }, [user, cloudTheses, selectedId, isDirty]);

  const activeChecks = useMemo(() => {
    if (!user) {
      return SHOWCASE_CHECKS.filter(
        (c) => c.thesisId === draft.id || c.symbol === draft.symbol
      );
    }
    return cloudChecks.filter((c) => c.thesisId === draft.id);
  }, [user, cloudChecks, draft.id, draft.symbol]);

  const sotp = useMemo(
    () =>
      computeSotp(draft.sotpSegments, draft.netCash, draft.hqDrag, draft.sharesOut),
    [draft.sotpSegments, draft.netCash, draft.hqDrag, draft.sharesOut]
  );

  const dcf = useMemo(
    () =>
      computeEconomicDcf(draft.dcfInputs, draft.netCash, draft.hqDrag, draft.sharesOut),
    [draft.dcfInputs, draft.netCash, draft.hqDrag, draft.sharesOut]
  );

  const sensitivity = useMemo(
    () =>
      buildDcfSensitivityMatrix(
        draft.dcfInputs,
        draft.netCash,
        draft.hqDrag,
        draft.sharesOut
      ),
    [draft.dcfInputs, draft.netCash, draft.hqDrag, draft.sharesOut]
  );

  const markdownPreview = useMemo(
    () => generatePanWatchMarkdown(draft, sotp.perShare, dcf.perShare),
    [draft, sotp.perShare, dcf.perShare]
  );

  async function ensureSignedIn(): Promise<User | null> {
    if (auth.currentUser) return auth.currentUser;
    try {
      const signedIn = await signInWithGoogle();
      setShowBrowserSignInLink(false);
      return signedIn;
    } catch (err) {
      if (isPopupFallbackError(err) || embedded) {
        setShowBrowserSignInLink(true);
        setToast({
          kind: 'warn',
          text: '当前窗口无法弹出登录框，请点击上方“Open in Browser to Sign In”在新标签页完成登录。',
        });
      } else {
        setToast({
          kind: 'err',
          text: 'Google 登录未完成，请重试。',
        });
      }
      return null;
    }
  }

  function updateDraft(patch: Partial<ResearchThesis>) {
    setDraft((prev) => ({ ...prev, ...patch }));
    setIsDirty(true);
  }

  function selectThesis(item: ResearchThesis) {
    setSelectedId(item.id);
    setDraft(item);
    setIsDirty(false);
    setToast(null);
  }

  async function handleSignInClick() {
    setBusy(true);
    try {
      const u = await ensureSignedIn();
      if (u) {
        setToast({ kind: 'ok', text: `已登录：${u.displayName || u.email || 'Google 用户'}` });
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleSignOutClick() {
    await signOutUser();
    setSelectedId(SHOWCASE_THESES[0].id);
    setDraft(SHOWCASE_THESES[0]);
    setIsDirty(false);
    setToast({ kind: 'info', text: '已退出登录，当前显示示范模型供浏览体验。' });
  }

  async function handleCreateBlank() {
    setBusy(true);
    try {
      const u = await ensureSignedIn();
      if (!u) return;
      const payload = createBlankThesisPayload(u.uid);
      const wireDoc = serializeThesisDoc(payload);
      const ref = await addDoc(collection(db, 'theses'), {
        ...wireDoc,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setSelectedId(ref.id);
      setDraft({ id: ref.id, ...payload });
      setIsDirty(false);
      setActiveTab('thesis');
      setToast({ kind: 'ok', text: '已创建新标的论点，请修改代码与参数后保存。' });
    } catch (err) {
      const code = formatErrorCode(err);
      if (err instanceof Error && !code && !err.message.includes('permission')) {
        setToast({ kind: 'err', text: err.message });
      } else {
        try {
          handleFirestoreError(err, OperationType.CREATE, 'theses');
        } catch {
          setToast({
            kind: 'err',
            text: `创建标的失败${code}，请稍后重试。`,
          });
        }
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleImportShowcases() {
    setBusy(true);
    try {
      const u = await ensureSignedIn();
      if (!u) return;
      let firstId = '';
      for (const s of SHOWCASE_THESES) {
        const payload = cloneShowcasePayload(s, u.uid);
        const wireDoc = serializeThesisDoc(payload);
        const ref = await addDoc(collection(db, 'theses'), {
          ...wireDoc,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        if (!firstId) firstId = ref.id;
      }
      if (firstId) {
        setSelectedId(firstId);
      }
      setIsDirty(false);
      setToast({ kind: 'ok', text: '已导入 3 个标杆示范模型（GOOGL、00700、600519）至个人库。' });
    } catch (err) {
      const code = formatErrorCode(err);
      if (err instanceof Error && !code && !err.message.includes('permission')) {
        setToast({ kind: 'err', text: err.message });
      } else {
        try {
          handleFirestoreError(err, OperationType.CREATE, 'theses');
        } catch {
          setToast({
            kind: 'err',
            text: `导入示范模型失败${code}，请重试。`,
          });
        }
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleSaveThesis() {
    setBusy(true);
    try {
      const u = await ensureSignedIn();
      if (!u) return;

      const payload = sanitizeThesisForWrite(draft, u.uid);
      const wireDoc = serializeThesisDoc(payload);

      if (draft.isShowcase || !user || draft.ownerId !== u.uid) {
        // Save a personal copy when editing a showcase model after deferred sign-in.
        const ref = await addDoc(collection(db, 'theses'), {
          ...wireDoc,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        setSelectedId(ref.id);
        setDraft({ id: ref.id, ...payload, isShowcase: false });
        setIsDirty(false);
        setToast({ kind: 'ok', text: `已将 ${payload.symbol} 保存至你的个人投研库。` });
      } else {
        await updateDoc(doc(db, 'theses', draft.id), {
          ...wireDoc,
          updatedAt: serverTimestamp(),
        });
        setIsDirty(false);
        setToast({ kind: 'ok', text: `${payload.symbol} 的论点与估值参数已保存。` });
      }
    } catch (err) {
      const code = formatErrorCode(err);
      if (err instanceof Error && !code && !err.message.includes('permission')) {
        setToast({ kind: 'err', text: err.message });
      } else {
        try {
          handleFirestoreError(err, OperationType.WRITE, `theses/${draft.id}`);
        } catch {
          setToast({
            kind: 'err',
            text: `保存失败${code}，请检查输入参数后重试。`,
          });
        }
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteThesis() {
    if (draft.isShowcase || !user) return;
    if (!window.confirm(`确认删除标的 ${draft.symbol}（${draft.companyName}）吗？`)) {
      return;
    }
    setBusy(true);
    try {
      const u = await ensureSignedIn();
      if (!u) return;
      const relatedChecks = cloudChecks.filter((c) => c.thesisId === draft.id);
      for (const chk of relatedChecks) {
        await deleteDoc(doc(db, 'quarterlyChecks', chk.id));
      }
      await deleteDoc(doc(db, 'theses', draft.id));
      setIsDirty(false);
      setToast({ kind: 'info', text: `已删除 ${draft.symbol} 及其关联追踪记录。` });
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.DELETE, `theses/${draft.id}`);
      } catch {
        setToast({
          kind: 'err',
          text: `删除失败${formatErrorCode(err)}，请重试。`,
        });
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleAddCheck(e: React.FormEvent) {
    e.preventDefault();
    const summary = checkSummary.trim();
    if (!summary) {
      setToast({ kind: 'warn', text: '请填写本季度核心验证指标摘要。' });
      return;
    }
    setBusy(true);
    try {
      const u = await ensureSignedIn();
      if (!u) return;

      let targetThesisId = draft.id;
      let targetSymbol =
        draft.symbol.trim().toUpperCase().replace(/[^A-Z0-9._-]/g, '').slice(0, 32) || 'ITEM';
      if (draft.isShowcase || !user || draft.ownerId !== u.uid) {
        const thesisPayload = sanitizeThesisForWrite(draft, u.uid);
        const wireDoc = serializeThesisDoc(thesisPayload);
        const created = await addDoc(collection(db, 'theses'), {
          ...wireDoc,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        targetThesisId = created.id;
        targetSymbol = thesisPayload.symbol;
        setSelectedId(created.id);
        setDraft({ id: created.id, ...thesisPayload, isShowcase: false });
      } else {
        const persisted = cloudTheses.find((t) => t.id === draft.id);
        if (persisted?.symbol) {
          targetSymbol = persisted.symbol;
        }
      }

      const payload: QuarterlyCheckPayload = {
        ownerId: u.uid,
        thesisId: targetThesisId,
        symbol: targetSymbol,
        quarter: (checkQuarter.trim() || '2026Q4').slice(0, 24),
        status: checkStatus,
        metricSummary: summary.slice(0, 1000),
        actionTaken: checkAction.trim().slice(0, 500),
      };
      await addDoc(collection(db, 'quarterlyChecks'), {
        ...payload,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setCheckSummary('');
      setCheckAction('');
      setToast({ kind: 'ok', text: `已记录 ${payload.symbol} · ${payload.quarter} 追踪日志。` });
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.CREATE, 'quarterlyChecks');
      } catch {
        setToast({
          kind: 'err',
          text: `保存季度追踪日志失败${formatErrorCode(err)}。`,
        });
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteCheck(checkId: string) {
    if (!user) return;
    setBusy(true);
    try {
      await deleteDoc(doc(db, 'quarterlyChecks', checkId));
      setToast({ kind: 'info', text: '已删除该条季度追踪记录。' });
    } catch (err) {
      try {
        handleFirestoreError(err, OperationType.DELETE, `quarterlyChecks/${checkId}`);
      } catch {
        setToast({
          kind: 'err',
          text: `删除追踪记录失败${formatErrorCode(err)}。`,
        });
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleCopyMarkdown() {
    try {
      await navigator.clipboard.writeText(markdownPreview);
      setCopiedMd(true);
      setTimeout(() => setCopiedMd(false), 1800);
    } catch {
      setToast({ kind: 'warn', text: '浏览器限制自动复制，请手动选中文本框内容复制。' });
    }
  }

  function handleDownloadMarkdown() {
    const blob = new Blob([markdownPreview], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${draft.symbol || 'LATEST_THESIS'}_LATEST_THESIS.md`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const cSym = CURRENCY_SYMBOL[draft.currency];
  const upsideBase = calcUpside(draft.fairValueBase, draft.currentPrice);
  const upsideSotp = calcUpside(sotp.perShare, draft.currentPrice);
  const upsideDcf = calcUpside(dcf.perShare, draft.currentPrice);
  const zone = getZoneStatus(draft);

  // Price range bar computation
  const rangePoints = [
    draft.fairValueBear,
    draft.buyBelow,
    draft.currentPrice,
    draft.fairValueBase,
    draft.trimAbove,
    draft.fairValueBull,
  ].filter((n) => Number.isFinite(n) && n > 0);
  const minPrice = rangePoints.length ? Math.min(...rangePoints) * 0.9 : 0;
  const maxPrice = rangePoints.length ? Math.max(...rangePoints) * 1.1 : 100;
  const pricePos = (v: number) => {
    if (maxPrice <= minPrice) return 50;
    return clamp(((v - minPrice) / (maxPrice - minPrice)) * 100, 2, 98, 50);
  };

  const maxSegAbs = Math.max(
    1,
    ...sotp.segments.map((s) => Math.abs(s.ev)),
    Math.abs(sotp.netCash),
    Math.abs(sotp.hqDrag)
  );

  const showEmptyCloud = Boolean(user && !loadingCloud && cloudTheses.length === 0);

  return (
    <div>
      {/* Top Header */}
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand">
            <div className="brand-mark">
              <TrendingUp size={18} />
            </div>
            <div>
              <div className="brand-title">跨市场投研工作台</div>
              <div className="brand-sub">美股 · 港股 · A 股深度估值与红绿灯证伪追踪</div>
            </div>
          </div>

          <div className="topbar-controls">
            <div className="search-box">
              <Search size={14} />
              <input
                type="text"
                placeholder="搜索代码或名称…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>

            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={handleCreateBlank}
              disabled={busy}
            >
              <Plus size={14} />
              新建标的论点
            </button>

            {authReady && user ? (
              <div className="auth-chip">
                {user.photoURL ? (
                  <img
                    className="auth-avatar"
                    src={user.photoURL}
                    alt={user.displayName || 'User'}
                    referrerPolicy="no-referrer"
                  />
                ) : (
                  <span className="auth-avatar">
                    {(user.displayName || user.email || 'U').slice(0, 1).toUpperCase()}
                  </span>
                )}
                <span>{user.displayName || user.email}</span>
                <button
                  type="button"
                  className="btn btn-ghost-dark"
                  onClick={handleSignOutClick}
                  title="退出登录"
                >
                  <LogOut size={13} />
                  退出
                </button>
              </div>
            ) : (
              <button
                type="button"
                className="btn btn-light btn-sm"
                onClick={handleSignInClick}
                disabled={busy}
              >
                <LogIn size={14} />
                使用 Google 账号登录
              </button>
            )}
          </div>
        </div>
      </header>

      {/* Banners */}
      {(showBrowserSignInLink || (embedded && !user)) && (
        <div className="banner">
          <div className="banner-box banner-warn">
            <span>
              当前预览窗口可能限制第三方登录弹窗；如需登录并保存个人数据，请在新浏览器标签页打开。
            </span>
            <a
              href={standaloneUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-light btn-sm"
            >
              <ExternalLink size={13} />
              Open in Browser to Sign In
            </a>
          </div>
        </div>
      )}

      {!user && (
        <div className="banner">
          <div className="banner-box banner-info">
            <span>
              当前正在浏览 <strong>3 套标杆示范模型</strong>（GOOGL / 00700 / 600519），可直接交互试算 SOTP 与 10 年经济口径 DCF。点击「保存」或「新建」时登录 Google 账号，即可建立你的私有投研库。
            </span>
          </div>
        </div>
      )}

      {toast && (
        <div className="banner">
          <div className={`banner-box banner-${toast.kind}`}>
            <span>{toast.text}</span>
            <button
              type="button"
              className="btn btn-light btn-sm"
              onClick={() => setToast(null)}
            >
              关闭
            </button>
          </div>
        </div>
      )}

      {/* Main Grid */}
      <main className="layout">
        {/* Left Sidebar Watchlist */}
        <aside className="sidebar">
          <div className="sidebar-head">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong style={{ fontSize: 13 }}>
                {user ? '我的投研库' : '标杆示范列表'}（{visibleList.length}）
              </strong>
              {user && !showEmptyCloud && (
                <button
                  type="button"
                  className="btn btn-light btn-sm"
                  onClick={handleImportShowcases}
                  disabled={busy}
                  title="补充导入示范模型"
                >
                  <Sparkles size={12} />
                  导入示范
                </button>
              )}
            </div>
            <div className="market-tabs">
              {(['ALL', ...MARKET_OPTIONS] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  className={`pill-btn ${marketFilter === m ? 'active' : ''}`}
                  onClick={() => setMarketFilter(m)}
                >
                  {m === 'ALL' ? '全部' : m}
                </button>
              ))}
            </div>
          </div>

          <div className="watchlist">
            {loadingCloud && (
              <div className="sidebar-empty">正在同步个人标的库…</div>
            )}

            {showEmptyCloud && (
              <div className="sidebar-empty">
                <p style={{ margin: 0, fontSize: 13 }}>
                  你的个人投研库暂无标的，可一键导入 3 个标杆示范模型，或直接新建标的。
                </p>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={handleImportShowcases}
                  disabled={busy}
                >
                  <Sparkles size={14} />
                  导入 3 个标杆示范模型
                </button>
                <button
                  type="button"
                  className="btn btn-light btn-sm"
                  onClick={handleCreateBlank}
                  disabled={busy}
                >
                  <Plus size={14} />
                  从空白新建标的
                </button>
              </div>
            )}

            {!loadingCloud &&
              !showEmptyCloud &&
              visibleList.map((item) => {
                const up = calcUpside(item.fairValueBase, item.currentPrice);
                const z = getZoneStatus(item);
                const sym = CURRENCY_SYMBOL[item.currency];
                return (
                  <button
                    key={item.id}
                    type="button"
                    className={`watch-card ${draft.id === item.id ? 'selected' : ''}`}
                    onClick={() => selectThesis(item)}
                  >
                    <div className="watch-top">
                      <span className="watch-symbol-wrap">
                        <span className={`dot dot-${item.trafficLight}`} />
                        <span className="watch-symbol mono">{item.symbol}</span>
                        <span className="mkt-tag">{item.market}</span>
                      </span>
                      <span className={`zone-badge ${z.cls}`}>{z.label}</span>
                    </div>
                    <div className="watch-name">{item.companyName}</div>
                    <div className="watch-bottom">
                      <span className="mono" style={{ color: '#334155' }}>
                        {formatMoney(item.currentPrice, sym, 1)} / Base {formatMoney(item.fairValueBase, sym, 0)}
                      </span>
                      <span
                        className={`mono ${
                          up !== null && up >= 0 ? 'upside-pos' : 'upside-neg'
                        }`}
                      >
                        {up !== null ? `${up >= 0 ? '+' : ''}${(up * 100).toFixed(1)}%` : '—'}
                      </span>
                    </div>
                  </button>
                );
              })}

            {!loadingCloud && !showEmptyCloud && visibleList.length === 0 && (
              <div className="sidebar-empty">无匹配标的</div>
            )}
          </div>
        </aside>

        {/* Right Main Workspace */}
        <section className="workspace">
          {showEmptyCloud ? (
            <div className="card panel" style={{ textAlign: 'center', padding: '56px 24px' }}>
              <h2 style={{ margin: '0 0 8px' }}>欢迎使用跨市场投研工作台</h2>
              <p style={{ color: 'var(--text-secondary)', maxWidth: 520, margin: '0 auto 20px' }}>
                请先从左侧导入 3 个机构级标杆示范模型（Alphabet、腾讯控股、贵州茅台），或直接新建你的首个标的论点与 SOTP / 10 年经济口径 DCF 估值模型。
              </p>
              <div style={{ display: 'flex', justifyContent: 'center', gap: 10, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={handleImportShowcases}
                  disabled={busy}
                >
                  <Sparkles size={15} />
                  导入 3 个标杆示范模型
                </button>
                <button
                  type="button"
                  className="btn btn-light"
                  onClick={handleCreateBlank}
                  disabled={busy}
                >
                  <Plus size={15} />
                  新建标的论点
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* Hero Summary Card */}
              <div className="card hero-card">
                <div className="hero-top">
                  <div>
                    <div className="hero-title-row">
                      <span className="hero-symbol mono">{draft.symbol}</span>
                      <span className="badge badge-slate">{draft.market}</span>
                      <span className="badge badge-teal">
                        {ARCHETYPE_LABELS[draft.archetype]}
                      </span>
                      <span className={`badge badge-${draft.trafficLight}`}>
                        <span className={`dot dot-${draft.trafficLight}`} />
                        {TRAFFIC_LIGHT_LABELS[draft.trafficLight]}
                      </span>
                      <span className={`zone-badge ${zone.cls}`}>{zone.label}</span>
                      {draft.isShowcase && (
                        <span className="badge badge-slate">示范模型</span>
                      )}
                    </div>
                    <div style={{ color: 'var(--text-secondary)', marginTop: 4, fontSize: 13 }}>
                      {draft.companyName} · {STANCE_LABELS[draft.stance]} ·{' '}
                      {CONVICTION_LABELS[draft.conviction]}
                      {draft.nextCatalystDate ? ` · 下次催化：${draft.nextCatalystDate}` : ''}
                    </div>
                  </div>

                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                    {!draft.isShowcase && user && (
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        onClick={handleDeleteThesis}
                        disabled={busy}
                      >
                        <Trash2 size={13} />
                        删除标的
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={handleSaveThesis}
                      disabled={busy}
                    >
                      <Save size={14} />
                      {draft.isShowcase
                        ? '保存为我的标的'
                        : isDirty
                          ? '保存修改 *'
                          : '保存至云端'}
                    </button>
                  </div>
                </div>

                <div className="kpi-grid">
                  <div className="kpi">
                    <div className="kpi-label">当前参考价</div>
                    <div className="kpi-val mono">
                      {formatMoney(draft.currentPrice, cSym, 2)}
                    </div>
                    <div className="kpi-sub">
                      买入线 {formatMoney(draft.buyBelow, cSym, 0)} / 减持线{' '}
                      {formatMoney(draft.trimAbove, cSym, 0)}
                    </div>
                  </div>
                  <div className="kpi">
                    <div className="kpi-label">基准内在价值（Base）</div>
                    <div className="kpi-val mono">
                      {formatMoney(draft.fairValueBase, cSym, 2)}
                    </div>
                    <div
                      className={`kpi-sub mono ${
                        upsideBase !== null && upsideBase >= 0 ? 'upside-pos' : 'upside-neg'
                      }`}
                    >
                      空间{' '}
                      {upsideBase !== null
                        ? `${upsideBase >= 0 ? '+' : ''}${(upsideBase * 100).toFixed(1)}%`
                        : '—'}
                    </div>
                  </div>
                  <div className="kpi">
                    <div className="kpi-label">SOTP 隐含每股价值</div>
                    <div className="kpi-val mono">
                      {formatMoney(sotp.perShare, cSym, 2)}
                    </div>
                    <div className="kpi-sub mono">
                      权益价值 {formatMoney(sotp.equityValue, cSym, 1)}B ·{' '}
                      {upsideSotp !== null
                        ? `${upsideSotp >= 0 ? '+' : ''}${(upsideSotp * 100).toFixed(1)}%`
                        : '—'}
                    </div>
                  </div>
                  <div className="kpi">
                    <div className="kpi-label">10Y 经济口径 DCF（ex-SBC）</div>
                    <div className="kpi-val mono">
                      {dcf.validSpread ? formatMoney(dcf.perShare, cSym, 2) : 'WACC≤g'}
                    </div>
                    <div className="kpi-sub mono">
                      终值占比 {dcf.validSpread ? `${dcf.tvSharePct.toFixed(0)}%` : '—'} ·{' '}
                      {upsideDcf !== null && dcf.validSpread
                        ? `${upsideDcf >= 0 ? '+' : ''}${(upsideDcf * 100).toFixed(1)}%`
                        : '—'}
                    </div>
                  </div>
                </div>
              </div>

              {/* Navigation Tabs */}
              <nav className="tabs">
                <button
                  type="button"
                  className={`tab-btn ${activeTab === 'thesis' ? 'active' : ''}`}
                  onClick={() => setActiveTab('thesis')}
                >
                  <FileText size={15} />
                  核心论点与纪律
                </button>
                <button
                  type="button"
                  className={`tab-btn ${activeTab === 'sotp' ? 'active' : ''}`}
                  onClick={() => setActiveTab('sotp')}
                >
                  <Layers size={15} />
                  SOTP 分部估值
                </button>
                <button
                  type="button"
                  className={`tab-btn ${activeTab === 'dcf' ? 'active' : ''}`}
                  onClick={() => setActiveTab('dcf')}
                >
                  <TrendingUp size={15} />
                  10Y 经济口径 DCF
                </button>
                <button
                  type="button"
                  className={`tab-btn ${activeTab === 'checks' ? 'active' : ''}`}
                  onClick={() => setActiveTab('checks')}
                >
                  <Activity size={15} />
                  季度红绿灯 & 导出
                </button>
              </nav>

              {/* Tab 1: Thesis & Discipline */}
              {activeTab === 'thesis' && (
                <div className="card panel">
                  <div className="panel-head">
                    <div>
                      <h2 className="panel-title">核心论点与交易纪律</h2>
                      <p className="panel-sub">
                        明确 Bear / Base / Bull 三情景估值区间、击球买入线与可量化的季度证伪触发器。
                      </p>
                    </div>
                  </div>

                  <div className="form-grid">
                    <div className="field">
                      <label>标的代码（Symbol）</label>
                      <input
                        className="mono"
                        maxLength={32}
                        value={draft.symbol}
                        onChange={(e) =>
                          updateDraft({ symbol: e.target.value.toUpperCase() })
                        }
                      />
                    </div>
                    <div className="field span-2">
                      <label>公司 / 指数名称</label>
                      <input
                        maxLength={120}
                        value={draft.companyName}
                        onChange={(e) => updateDraft({ companyName: e.target.value })}
                      />
                    </div>
                    <div className="field">
                      <label>市场</label>
                      <select
                        value={draft.market}
                        onChange={(e) =>
                          updateDraft({ market: e.target.value as Market })
                        }
                      >
                        {MARKET_OPTIONS.map((m) => (
                          <option key={m} value={m}>
                            {m}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="field">
                      <label>估值原型（Archetype）</label>
                      <select
                        value={draft.archetype}
                        onChange={(e) =>
                          updateDraft({ archetype: e.target.value as Archetype })
                        }
                      >
                        {(Object.keys(ARCHETYPE_LABELS) as Archetype[]).map((k) => (
                          <option key={k} value={k}>
                            {ARCHETYPE_LABELS[k]}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="field">
                      <label>计价币种</label>
                      <select
                        value={draft.currency}
                        onChange={(e) =>
                          updateDraft({ currency: e.target.value as Currency })
                        }
                      >
                        <option value="USD">USD ($)</option>
                        <option value="HKD">HKD (HK$)</option>
                        <option value="CNY">CNY (¥)</option>
                      </select>
                    </div>
                    <div className="field">
                      <label>投资立场</label>
                      <select
                        value={draft.stance}
                        onChange={(e) =>
                          updateDraft({ stance: e.target.value as Stance })
                        }
                      >
                        {(Object.keys(STANCE_LABELS) as Stance[]).map((k) => (
                          <option key={k} value={k}>
                            {STANCE_LABELS[k]}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="field">
                      <label>确信度</label>
                      <select
                        value={draft.conviction}
                        onChange={(e) =>
                          updateDraft({ conviction: e.target.value as Conviction })
                        }
                      >
                        {(Object.keys(CONVICTION_LABELS) as Conviction[]).map((k) => (
                          <option key={k} value={k}>
                            {CONVICTION_LABELS[k]}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div className="field">
                      <label>当前红绿灯状态</label>
                      <select
                        value={draft.trafficLight}
                        onChange={(e) =>
                          updateDraft({
                            trafficLight: e.target.value as TrafficLight,
                          })
                        }
                      >
                        {(Object.keys(TRAFFIC_LIGHT_LABELS) as TrafficLight[]).map(
                          (k) => (
                            <option key={k} value={k}>
                              {TRAFFIC_LIGHT_LABELS[k]}
                            </option>
                          )
                        )}
                      </select>
                    </div>
                  </div>

                  {/* Visual Price Range Bar */}
                  <div className="range-box">
                    <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12 }}>
                      <strong>三情景价值区间与买卖纪律带</strong>
                      <span className="mono" style={{ color: 'var(--text-muted)' }}>
                        Bear {formatMoney(draft.fairValueBear, cSym, 0)} · Base{' '}
                        {formatMoney(draft.fairValueBase, cSym, 0)} · Bull{' '}
                        {formatMoney(draft.fairValueBull, cSym, 0)}
                      </span>
                    </div>
                    <div className="range-track">
                      <div
                        className="range-marker"
                        style={{ left: `${pricePos(draft.fairValueBear)}%` }}
                      >
                        <span className="range-pin" style={{ background: '#64748b' }} />
                        <span className="range-pin-label bottom mono" style={{ color: '#475569' }}>
                          Bear {draft.fairValueBear.toFixed(0)}
                        </span>
                      </div>
                      <div
                        className="range-marker"
                        style={{ left: `${pricePos(draft.buyBelow)}%` }}
                      >
                        <span className="range-pin" style={{ background: '#16a34a' }} />
                        <span className="range-pin-label top mono" style={{ color: '#166534' }}>
                          买 {draft.buyBelow.toFixed(0)}
                        </span>
                      </div>
                      <div
                        className="range-marker"
                        style={{ left: `${pricePos(draft.currentPrice)}%`, zIndex: 3 }}
                      >
                        <span
                          className="range-pin"
                          style={{ background: '#0f172a', width: 15, height: 15 }}
                        />
                        <span
                          className="range-pin-label top mono"
                          style={{ color: '#0f172a', bottom: 18 }}
                        >
                          现价 {draft.currentPrice.toFixed(1)}
                        </span>
                      </div>
                      <div
                        className="range-marker"
                        style={{ left: `${pricePos(draft.fairValueBase)}%` }}
                      >
                        <span className="range-pin" style={{ background: '#0d9488' }} />
                        <span className="range-pin-label bottom mono" style={{ color: '#115e59' }}>
                          Base {draft.fairValueBase.toFixed(0)}
                        </span>
                      </div>
                      <div
                        className="range-marker"
                        style={{ left: `${pricePos(draft.trimAbove)}%` }}
                      >
                        <span className="range-pin" style={{ background: '#dc2626' }} />
                        <span className="range-pin-label top mono" style={{ color: '#991b1b' }}>
                          卖 {draft.trimAbove.toFixed(0)}
                        </span>
                      </div>
                      <div
                        className="range-marker"
                        style={{ left: `${pricePos(draft.fairValueBull)}%` }}
                      >
                        <span className="range-pin" style={{ background: '#2563eb' }} />
                        <span className="range-pin-label bottom mono" style={{ color: '#1d4ed8' }}>
                          Bull {draft.fairValueBull.toFixed(0)}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="form-grid-4">
                    <div className="field">
                      <label>当前参考价 ({cSym})</label>
                      <input
                        className="mono"
                        type="number"
                        step="0.1"
                        value={draft.currentPrice}
                        onChange={(e) =>
                          updateDraft({ currentPrice: Number(e.target.value) })
                        }
                      />
                    </div>
                    <div className="field">
                      <label>Bear 悲观估值</label>
                      <input
                        className="mono"
                        type="number"
                        step="0.5"
                        value={draft.fairValueBear}
                        onChange={(e) =>
                          updateDraft({ fairValueBear: Number(e.target.value) })
                        }
                      />
                    </div>
                    <div className="field">
                      <label>Base 基准估值</label>
                      <input
                        className="mono"
                        type="number"
                        step="0.5"
                        value={draft.fairValueBase}
                        onChange={(e) =>
                          updateDraft({ fairValueBase: Number(e.target.value) })
                        }
                      />
                    </div>
                    <div className="field">
                      <label>Bull 乐观估值</label>
                      <input
                        className="mono"
                        type="number"
                        step="0.5"
                        value={draft.fairValueBull}
                        onChange={(e) =>
                          updateDraft({ fairValueBull: Number(e.target.value) })
                        }
                      />
                    </div>
                    <div className="field">
                      <label>Buy Below 击球线</label>
                      <input
                        className="mono"
                        type="number"
                        step="0.5"
                        value={draft.buyBelow}
                        onChange={(e) =>
                          updateDraft({ buyBelow: Number(e.target.value) })
                        }
                      />
                    </div>
                    <div className="field">
                      <label>Trim Above 减持线</label>
                      <input
                        className="mono"
                        type="number"
                        step="0.5"
                        value={draft.trimAbove}
                        onChange={(e) =>
                          updateDraft({ trimAbove: Number(e.target.value) })
                        }
                      />
                    </div>
                    <div className="field">
                      <label>下次催化日 (YYYY-MM-DD)</label>
                      <input
                        className="mono"
                        placeholder="2027-02-04"
                        maxLength={32}
                        value={draft.nextCatalystDate}
                        onChange={(e) =>
                          updateDraft({ nextCatalystDate: e.target.value })
                        }
                      />
                    </div>
                    <div className="field">
                      <label>稀释总股本（B 股）</label>
                      <input
                        className="mono"
                        type="number"
                        step="0.01"
                        min="0.001"
                        value={draft.sharesOut}
                        onChange={(e) =>
                          updateDraft({ sharesOut: Number(e.target.value) })
                        }
                      />
                    </div>
                    <div className="field span-full">
                      <label>估值锚摘要</label>
                      <input
                        maxLength={300}
                        value={draft.valuationAnchor}
                        onChange={(e) =>
                          updateDraft({ valuationAnchor: e.target.value })
                        }
                      />
                    </div>
                    <div className="field span-full">
                      <label>核心投研论点（剥离非经营损益后的本质判断）</label>
                      <textarea
                        maxLength={4000}
                        value={draft.coreThesis}
                        onChange={(e) => updateDraft({ coreThesis: e.target.value })}
                      />
                    </div>
                  </div>

                  {/* Falsification Triggers */}
                  <div style={{ marginTop: 18 }}>
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        marginBottom: 8,
                      }}
                    >
                      <strong style={{ fontSize: 13 }}>
                        <AlertTriangle
                          size={14}
                          style={{ verticalAlign: -2, marginRight: 5, color: 'var(--yellow)' }}
                        />
                        红灯证伪触发器（最多 6 条）
                      </strong>
                      <button
                        type="button"
                        className="btn btn-light btn-sm"
                        disabled={draft.falsificationTriggers.length >= 6}
                        onClick={() =>
                          updateDraft({
                            falsificationTriggers: [...draft.falsificationTriggers, ''],
                          })
                        }
                      >
                        <Plus size={13} />
                        添加触发器
                      </button>
                    </div>
                    {draft.falsificationTriggers.map((trig, idx) => (
                      <div key={idx} className="trigger-row">
                        <span className="mono" style={{ color: 'var(--text-muted)', width: 18 }}>
                          {idx + 1}.
                        </span>
                        <input
                          maxLength={300}
                          value={trig}
                          placeholder="例如：核心业务季度增速连续两季低于 X%"
                          onChange={(e) => {
                            const next = [...draft.falsificationTriggers];
                            next[idx] = e.target.value;
                            updateDraft({ falsificationTriggers: next });
                          }}
                        />
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          onClick={() =>
                            updateDraft({
                              falsificationTriggers: draft.falsificationTriggers.filter(
                                (_, i) => i !== idx
                              ),
                            })
                          }
                        >
                          <Trash2 size={13} />
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Tab 2: SOTP Bridge */}
              {activeTab === 'sotp' && (
                <div className="card panel">
                  <div className="panel-head">
                    <div>
                      <h2 className="panel-title">SOTP 分部加总与防双重计入桥接</h2>
                      <p className="panel-sub">
                        净现金仅计入纯现金/债券减有息负债；战略股权请单独列示并考虑资本利得税与流动性折价。
                      </p>
                    </div>
                    <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                      <button
                        type="button"
                        className="btn btn-light btn-sm"
                        disabled={draft.sotpSegments.length >= 10}
                        onClick={() =>
                          updateDraft({
                            sotpSegments: [
                              ...draft.sotpSegments,
                              {
                                name: '新增业务分部',
                                metricLabel: `核心 EBIT (${cSym}B)`,
                                metricValue: 10,
                                multiple: 15,
                              },
                            ],
                          })
                        }
                      >
                        <Plus size={13} />
                        新增分部
                      </button>
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        onClick={() => {
                          updateDraft({
                            fairValueBase: Number(sotp.perShare.toFixed(2)),
                          });
                          setToast({
                            kind: 'ok',
                            text: `已将 SOTP 隐含每股价值 ${formatMoney(sotp.perShare, cSym, 2)} 写回 Base 估值，记得点击右上角保存。`,
                          });
                        }}
                      >
                        写回 Base 估值
                      </button>
                    </div>
                  </div>

                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>业务分部名称</th>
                          <th>估值指标</th>
                          <th className="num-col">指标数值 (B)</th>
                          <th className="num-col">目标倍数 (x)</th>
                          <th className="num-col">隐含 EV ({cSym}B)</th>
                          <th style={{ width: 52 }} />
                        </tr>
                      </thead>
                      <tbody>
                        {draft.sotpSegments.map((seg, idx) => {
                          const segEv = seg.metricValue * seg.multiple;
                          return (
                            <tr key={idx}>
                              <td>
                                <input
                                  maxLength={80}
                                  value={seg.name}
                                  onChange={(e) => {
                                    const next = [...draft.sotpSegments];
                                    next[idx] = { ...seg, name: e.target.value };
                                    updateDraft({ sotpSegments: next });
                                  }}
                                />
                              </td>
                              <td>
                                <input
                                  maxLength={40}
                                  value={seg.metricLabel}
                                  onChange={(e) => {
                                    const next = [...draft.sotpSegments];
                                    next[idx] = { ...seg, metricLabel: e.target.value };
                                    updateDraft({ sotpSegments: next });
                                  }}
                                />
                              </td>
                              <td className="num-col">
                                <input
                                  className="mono"
                                  type="number"
                                  step="0.5"
                                  style={{ textAlign: 'right' }}
                                  value={seg.metricValue}
                                  onChange={(e) => {
                                    const next = [...draft.sotpSegments];
                                    next[idx] = {
                                      ...seg,
                                      metricValue: Number(e.target.value),
                                    };
                                    updateDraft({ sotpSegments: next });
                                  }}
                                />
                              </td>
                              <td className="num-col">
                                <input
                                  className="mono"
                                  type="number"
                                  step="0.5"
                                  min="0"
                                  style={{ textAlign: 'right' }}
                                  value={seg.multiple}
                                  onChange={(e) => {
                                    const next = [...draft.sotpSegments];
                                    next[idx] = {
                                      ...seg,
                                      multiple: Number(e.target.value),
                                    };
                                    updateDraft({ sotpSegments: next });
                                  }}
                                />
                              </td>
                              <td className="num-col mono" style={{ fontWeight: 600 }}>
                                {formatMoney(segEv, cSym, 1)}
                              </td>
                              <td>
                                <button
                                  type="button"
                                  className="btn btn-danger btn-sm"
                                  onClick={() =>
                                    updateDraft({
                                      sotpSegments: draft.sotpSegments.filter(
                                        (_, i) => i !== idx
                                      ),
                                    })
                                  }
                                >
                                  <Trash2 size={12} />
                                </button>
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>

                  <div className="form-grid" style={{ marginTop: 14 }}>
                    <div className="field">
                      <label>纯净现金 / 净负债 ({cSym}B)</label>
                      <input
                        className="mono"
                        type="number"
                        step="1"
                        value={draft.netCash}
                        onChange={(e) =>
                          updateDraft({ netCash: Number(e.target.value) })
                        }
                      />
                    </div>
                    <div className="field">
                      <label>总部与未分配研发资本化扣除 ({cSym}B)</label>
                      <input
                        className="mono"
                        type="number"
                        step="1"
                        min="0"
                        value={draft.hqDrag}
                        onChange={(e) =>
                          updateDraft({ hqDrag: Number(e.target.value) })
                        }
                      />
                    </div>
                    <div className="field">
                      <label>稀释总股本（B 股）</label>
                      <input
                        className="mono"
                        type="number"
                        step="0.01"
                        min="0.001"
                        value={draft.sharesOut}
                        onChange={(e) =>
                          updateDraft({ sharesOut: Number(e.target.value) })
                        }
                      />
                    </div>
                  </div>

                  {/* Contribution Bars */}
                  <div className="bar-list">
                    <strong style={{ fontSize: 13 }}>估值构成桥接</strong>
                    {sotp.segments.map((s, i) => (
                      <div key={i}>
                        <div className="bar-item-top">
                          <span>{s.name}</span>
                          <span className="mono">{formatMoney(s.ev, cSym, 1)}B</span>
                        </div>
                        <div className="bar-track">
                          <div
                            className={`bar-fill ${s.ev < 0 ? 'neg' : ''}`}
                            style={{ width: `${(Math.abs(s.ev) / maxSegAbs) * 100}%` }}
                          />
                        </div>
                      </div>
                    ))}
                    <div>
                      <div className="bar-item-top">
                        <span>纯净现金 (+)</span>
                        <span className="mono">{formatMoney(sotp.netCash, cSym, 1)}B</span>
                      </div>
                      <div className="bar-track">
                        <div
                          className={`bar-fill ${sotp.netCash < 0 ? 'neg' : ''}`}
                          style={{
                            width: `${(Math.abs(sotp.netCash) / maxSegAbs) * 100}%`,
                          }}
                        />
                      </div>
                    </div>
                    {sotp.hqDrag > 0 && (
                      <div>
                        <div className="bar-item-top">
                          <span>总部/共享研发拖累 (-)</span>
                          <span className="mono">-{formatMoney(sotp.hqDrag, cSym, 1)}B</span>
                        </div>
                        <div className="bar-track">
                          <div
                            className="bar-fill neg"
                            style={{
                              width: `${(Math.abs(sotp.hqDrag) / maxSegAbs) * 100}%`,
                            }}
                          />
                        </div>
                      </div>
                    )}
                    <div
                      style={{
                        borderTop: '1px solid var(--border)',
                        paddingTop: 10,
                        display: 'flex',
                        justifyContent: 'space-between',
                        fontWeight: 700,
                      }}
                    >
                      <span>合计隐含每股价值（Equity Value / 股本）</span>
                      <span className="mono" style={{ color: 'var(--accent-ink)', fontSize: 16 }}>
                        {formatMoney(sotp.equityValue, cSym, 1)}B ÷ {sotp.sharesOut.toFixed(3)}B ={' '}
                        {formatMoney(sotp.perShare, cSym, 2)}
                      </span>
                    </div>
                  </div>
                </div>
              )}

              {/* Tab 3: 10Y Economic DCF (ex-SBC) */}
              {activeTab === 'dcf' && (
                <div className="card panel">
                  <div className="panel-head">
                    <div>
                      <h2 className="panel-title">10 年经济口径自由现金流 DCF（严格不加回 SBC）</h2>
                      <p className="panel-sub">
                        UFCF = EBIT × (1 - t) + D&A - CapEx - ΔNWC；终值遵循 Damodaran 稳态再投资约束 UFCF₁₁ = NOPAT₁₁ × (1 - g / RONIC)。
                      </p>
                    </div>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={!dcf.validSpread}
                      onClick={() => {
                        updateDraft({
                          fairValueBase: Number(dcf.perShare.toFixed(2)),
                        });
                        setToast({
                          kind: 'ok',
                          text: `已将 DCF 隐含每股价值 ${formatMoney(dcf.perShare, cSym, 2)} 写回 Base 估值，记得点击右上角保存。`,
                        });
                      }}
                    >
                      写回 Base 估值
                    </button>
                  </div>

                  <div className="form-grid-4">
                    <div className="field">
                      <label>基期营收 ({cSym}B)</label>
                      <input
                        className="mono"
                        type="number"
                        step="1"
                        value={draft.dcfInputs.revenueBase}
                        onChange={(e) =>
                          updateDraft({
                            dcfInputs: {
                              ...draft.dcfInputs,
                              revenueBase: Number(e.target.value),
                            },
                          })
                        }
                      />
                    </div>
                    <div className="field">
                      <label>基期 GAAP EBIT ({cSym}B)</label>
                      <input
                        className="mono"
                        type="number"
                        step="1"
                        value={draft.dcfInputs.baseEbit}
                        onChange={(e) =>
                          updateDraft({
                            dcfInputs: {
                              ...draft.dcfInputs,
                              baseEbit: Number(e.target.value),
                            },
                          })
                        }
                      />
                    </div>
                    <div className="field">
                      <label>常态税率 (%)</label>
                      <input
                        className="mono"
                        type="number"
                        step="0.5"
                        value={Number((draft.dcfInputs.taxRate * 100).toFixed(2))}
                        onChange={(e) =>
                          updateDraft({
                            dcfInputs: {
                              ...draft.dcfInputs,
                              taxRate: Number(e.target.value) / 100,
                            },
                          })
                        }
                      />
                    </div>
                    <div className="field">
                      <label>WACC 折现率 (%)</label>
                      <input
                        className="mono"
                        type="number"
                        step="0.25"
                        value={Number((draft.dcfInputs.wacc * 100).toFixed(2))}
                        onChange={(e) =>
                          updateDraft({
                            dcfInputs: {
                              ...draft.dcfInputs,
                              wacc: Number(e.target.value) / 100,
                            },
                          })
                        }
                      />
                    </div>
                    <div className="field">
                      <label>D&A / 营收 (%)</label>
                      <input
                        className="mono"
                        type="number"
                        step="0.5"
                        value={Number((draft.dcfInputs.daPct * 100).toFixed(2))}
                        onChange={(e) =>
                          updateDraft({
                            dcfInputs: {
                              ...draft.dcfInputs,
                              daPct: Number(e.target.value) / 100,
                            },
                          })
                        }
                      />
                    </div>
                    <div className="field">
                      <label>CapEx / 营收 (%)</label>
                      <input
                        className="mono"
                        type="number"
                        step="0.5"
                        value={Number((draft.dcfInputs.capexPct * 100).toFixed(2))}
                        onChange={(e) =>
                          updateDraft({
                            dcfInputs: {
                              ...draft.dcfInputs,
                              capexPct: Number(e.target.value) / 100,
                            },
                          })
                        }
                      />
                    </div>
                    <div className="field">
                      <label>ΔNWC / Δ营收 (%)</label>
                      <input
                        className="mono"
                        type="number"
                        step="0.5"
                        value={Number((draft.dcfInputs.nwcPct * 100).toFixed(2))}
                        onChange={(e) =>
                          updateDraft({
                            dcfInputs: {
                              ...draft.dcfInputs,
                              nwcPct: Number(e.target.value) / 100,
                            },
                          })
                        }
                      />
                    </div>
                    <div className="field">
                      <label>稳态 RONIC (%)</label>
                      <input
                        className="mono"
                        type="number"
                        step="1"
                        value={Number((draft.dcfInputs.ronic * 100).toFixed(2))}
                        onChange={(e) =>
                          updateDraft({
                            dcfInputs: {
                              ...draft.dcfInputs,
                              ronic: Number(e.target.value) / 100,
                            },
                          })
                        }
                      />
                    </div>
                    <div className="field">
                      <label>Y1–Y5 营收增速 (%)</label>
                      <input
                        className="mono"
                        type="number"
                        step="0.5"
                        value={Number((draft.dcfInputs.growthY1to5 * 100).toFixed(2))}
                        onChange={(e) =>
                          updateDraft({
                            dcfInputs: {
                              ...draft.dcfInputs,
                              growthY1to5: Number(e.target.value) / 100,
                            },
                          })
                        }
                      />
                    </div>
                    <div className="field">
                      <label>Y6–Y10 营收增速 (%)</label>
                      <input
                        className="mono"
                        type="number"
                        step="0.5"
                        value={Number((draft.dcfInputs.growthY6to10 * 100).toFixed(2))}
                        onChange={(e) =>
                          updateDraft({
                            dcfInputs: {
                              ...draft.dcfInputs,
                              growthY6to10: Number(e.target.value) / 100,
                            },
                          })
                        }
                      />
                    </div>
                    <div className="field">
                      <label>永续增速 g (%)</label>
                      <input
                        className="mono"
                        type="number"
                        step="0.25"
                        value={Number((draft.dcfInputs.terminalGrowth * 100).toFixed(2))}
                        onChange={(e) =>
                          updateDraft({
                            dcfInputs: {
                              ...draft.dcfInputs,
                              terminalGrowth: Number(e.target.value) / 100,
                            },
                          })
                        }
                      />
                    </div>
                    <div className="field">
                      <label>隐含 EBIT 利润率</label>
                      <input
                        className="mono"
                        disabled
                        value={formatPct(dcf.ebitMargin, 1)}
                      />
                    </div>
                  </div>

                  {!dcf.validSpread && (
                    <div className="banner-box banner-err" style={{ marginTop: 14 }}>
                      <span>折现率 WACC 必须高于永续增速 g 至少 0.5% 才能收敛终值。</span>
                    </div>
                  )}

                  <div className="dcf-strip">
                    <div className="kpi">
                      <div className="kpi-label">10 年预测期现值</div>
                      <div className="kpi-val mono">
                        {formatMoney(dcf.pvExplicit, cSym, 1)}B
                      </div>
                    </div>
                    <div className="kpi">
                      <div className="kpi-label">终值现值 (PV of TV)</div>
                      <div className="kpi-val mono">
                        {dcf.validSpread ? `${formatMoney(dcf.pvTerminal, cSym, 1)}B` : '—'}
                      </div>
                      <div className="kpi-sub">
                        再投资率 {formatPct(dcf.reinvestmentRate, 1)}
                      </div>
                    </div>
                    <div className="kpi">
                      <div className="kpi-label">隐含股权价值</div>
                      <div className="kpi-val mono">
                        {dcf.validSpread ? `${formatMoney(dcf.equityValue, cSym, 1)}B` : '—'}
                      </div>
                    </div>
                    <div className="kpi">
                      <div className="kpi-label">隐含每股价值</div>
                      <div className="kpi-val mono" style={{ color: 'var(--accent-ink)' }}>
                        {dcf.validSpread ? formatMoney(dcf.perShare, cSym, 2) : '—'}
                      </div>
                    </div>
                  </div>

                  {/* Sensitivity Matrix */}
                  <h3 style={{ fontSize: 13, margin: '18px 0 8px' }}>
                    WACC × 永续增速 g 敏感性矩阵（每股价值 {cSym}）
                  </h3>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>WACC \ g</th>
                          {sensitivity.growthValues.map((gv, j) => (
                            <th key={j} style={{ textAlign: 'center' }} className="mono">
                              {(gv * 100).toFixed(2)}%
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {sensitivity.waccValues.map((wv, i) => (
                          <tr key={i}>
                            <th className="mono">{(wv * 100).toFixed(2)}%</th>
                            {sensitivity.grid[i].map((val, j) => {
                              const isCenter = i === 2 && j === 2;
                              let tone = 'sens-mid';
                              if (val !== null && draft.currentPrice > 0) {
                                if (val >= draft.currentPrice * 1.1) tone = 'sens-high';
                                else if (val <= draft.currentPrice * 0.9) tone = 'sens-low';
                              }
                              return (
                                <td
                                  key={j}
                                  className={`sens-cell ${tone} ${
                                    isCenter ? 'sens-center' : ''
                                  }`}
                                >
                                  {val !== null ? formatMoney(val, cSym, 1) : '—'}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  {/* 10Y Projection Table */}
                  <h3 style={{ fontSize: 13, margin: '18px 0 8px' }}>
                    10 年经济口径 UFCF 预测明细（单位：{cSym}B）
                  </h3>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>年份</th>
                          <th className="num-col">增速</th>
                          <th className="num-col">营收</th>
                          <th className="num-col">EBIT</th>
                          <th className="num-col">NOPAT</th>
                          <th className="num-col">D&A</th>
                          <th className="num-col">CapEx</th>
                          <th className="num-col">ΔNWC</th>
                          <th className="num-col">经济 UFCF</th>
                          <th className="num-col">折现现值</th>
                        </tr>
                      </thead>
                      <tbody>
                        {dcf.rows.map((r) => (
                          <tr key={r.year}>
                            <td className="mono">Y{r.year}</td>
                            <td className="num-col mono">{formatPct(r.growth, 1)}</td>
                            <td className="num-col mono">{r.revenue.toFixed(1)}</td>
                            <td className="num-col mono">{r.ebit.toFixed(1)}</td>
                            <td className="num-col mono">{r.nopat.toFixed(1)}</td>
                            <td className="num-col mono">{r.da.toFixed(1)}</td>
                            <td className="num-col mono">{r.capex.toFixed(1)}</td>
                            <td className="num-col mono">{r.deltaNwc.toFixed(1)}</td>
                            <td className="num-col mono" style={{ fontWeight: 600 }}>
                              {r.ufcfEcon.toFixed(1)}
                            </td>
                            <td className="num-col mono">{r.pvUfcf.toFixed(1)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}

              {/* Tab 4: Quarterly Checks & PanWatch Export */}
              {activeTab === 'checks' && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
                  <div className="card panel">
                    <div className="panel-head">
                      <div>
                        <h2 className="panel-title">季度红绿灯追踪记录 · {draft.symbol}</h2>
                        <p className="panel-sub">
                          每次财报或关键催化落地后登记指标验证结果与仓位动作。
                        </p>
                      </div>
                    </div>

                    <form
                      onSubmit={handleAddCheck}
                      style={{
                        background: 'var(--bg-subtle)',
                        border: '1px solid var(--border)',
                        borderRadius: 'var(--radius-md)',
                        padding: 14,
                        marginBottom: 16,
                      }}
                    >
                      <div className="form-grid">
                        <div className="field">
                          <label>季度标签</label>
                          <input
                            className="mono"
                            maxLength={24}
                            value={checkQuarter}
                            onChange={(e) => setCheckQuarter(e.target.value)}
                            placeholder="2026Q4"
                          />
                        </div>
                        <div className="field">
                          <label>本季红绿灯评估</label>
                          <select
                            value={checkStatus}
                            onChange={(e) =>
                              setCheckStatus(e.target.value as TrafficLight)
                            }
                          >
                            {(Object.keys(TRAFFIC_LIGHT_LABELS) as TrafficLight[]).map(
                              (k) => (
                                <option key={k} value={k}>
                                  {TRAFFIC_LIGHT_LABELS[k]}
                                </option>
                              )
                            )}
                          </select>
                        </div>
                        <div className="field">
                          <label>对应动作</label>
                          <input
                            maxLength={500}
                            value={checkAction}
                            onChange={(e) => setCheckAction(e.target.value)}
                            placeholder="例如：维持观望 / 加仓至 10%"
                          />
                        </div>
                        <div className="field span-full">
                          <label>关键验证指标摘要</label>
                          <textarea
                            maxLength={1000}
                            style={{ minHeight: 62 }}
                            value={checkSummary}
                            onChange={(e) => setCheckSummary(e.target.value)}
                            placeholder="记录核心增速、毛利率、经济 FCF、CapEx 与证伪条件对照情况…"
                          />
                        </div>
                      </div>
                      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 10 }}>
                        <button
                          type="submit"
                          className="btn btn-primary btn-sm"
                          disabled={busy}
                        >
                          <Plus size={14} />
                          记录本季追踪
                        </button>
                      </div>
                    </form>

                    {activeChecks.length === 0 ? (
                      <div style={{ color: 'var(--text-muted)', fontSize: 13 }}>
                        该标的暂无季度追踪记录，提交上方表单即可开始跟踪。
                      </div>
                    ) : (
                      activeChecks.map((c) => (
                        <div key={c.id} className="check-item">
                          <div className="check-top">
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              <span className={`badge badge-${c.status}`}>
                                <span className={`dot dot-${c.status}`} />
                                {c.quarter} · {TRAFFIC_LIGHT_LABELS[c.status]}
                              </span>
                              <span className="mono" style={{ fontWeight: 600, fontSize: 12 }}>
                                {c.symbol}
                              </span>
                            </div>
                            {!c.isShowcase && user && (
                              <button
                                type="button"
                                className="btn btn-danger btn-sm"
                                onClick={() => handleDeleteCheck(c.id)}
                                disabled={busy}
                              >
                                <Trash2 size={12} />
                              </button>
                            )}
                          </div>
                          <div style={{ fontSize: 13, color: 'var(--text-primary)' }}>
                            {c.metricSummary}
                          </div>
                          {c.actionTaken && (
                            <div
                              style={{
                                fontSize: 12,
                                color: 'var(--text-secondary)',
                                marginTop: 4,
                              }}
                            >
                              动作：{c.actionTaken}
                            </div>
                          )}
                        </div>
                      ))
                    )}
                  </div>

                  {/* PanWatch Export Card */}
                  <div className="card panel">
                    <div className="panel-head">
                      <div>
                        <h2 className="panel-title">LATEST_THESIS.md（PanWatch 兼容摘要导出）</h2>
                        <p className="panel-sub">
                          自动打包 YAML frontmatter 与 `PANWATCH_BRIEF` 区块，可直接复制或下载归档。
                        </p>
                      </div>
                      <div style={{ display: 'flex', gap: 8 }}>
                        <button
                          type="button"
                          className="btn btn-light btn-sm"
                          onClick={handleCopyMarkdown}
                        >
                          {copiedMd ? <Check size={14} /> : <Copy size={14} />}
                          {copiedMd ? '已复制' : '复制 Markdown'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={handleDownloadMarkdown}
                        >
                          <Download size={14} />
                          下载 .md
                        </button>
                      </div>
                    </div>
                    <pre className="md-preview">{markdownPreview}</pre>
                  </div>
                </div>
              )}
            </>
          )}
        </section>
      </main>
    </div>
  );
}
