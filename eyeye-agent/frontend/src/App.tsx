import {
  Alert,
  AutoGrid,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  DataTable,
  Disclosure,
  Icon,
  Inline,
  Metric,
  SegmentedControl,
  Select,
  Sparkline,
  Stack,
  SurfaceDock,
  Text,
  type DataTableColumn,
} from "@airjelly/react";
import { useEffect, useState, type ReactNode } from "react";
import { EYEYE_LOGO_URL } from "./brand";
import { ChatWorkspace } from "./ChatWorkspace";
import { ConcernDetailPage } from "./ConcernWorkflow";
import { DoctorWorkbenchPage, ParentHomePage } from "./LoopPages";
import { ConsultationPage, KnowledgeCenterPage, RecordsPage } from "./PrototypePages";
import { FamilyProfilePage, useChildren, type ChildProfile } from "./FamilyPages";
import { ChildPartnerPage } from "./PartnerPage";
import { ChildWorldPage } from "./child-world/ChildWorldPage";
import { scopedFetch, selectChild } from "./childScope";
import { AUDIENCE_OPTIONS, type Audience } from "./model";
import { CARE_STAGES, CareStageContext, useCareStage, useCurrentCareStage } from "./CareStage";
import { AppShareBars, DailyScreenChart, MiniTrend } from "./UsageCharts";
import { BehaviorQualityNotice, type BehaviorCoverage } from "./BehaviorQuality";

interface FeatureDefinition {
  id: string;
  route: string;
  name: string;
  icon: string;
  audiences: readonly Audience[];
  placement?: "header";
}

const FEATURES: readonly FeatureDefinition[] = [
  { id: "family", route: "/family", name: "家长首页", icon: "house", audiences: ["parent"] },
  { id: "doctor", route: "/doctor", name: "医生工作台", icon: "heart", audiences: ["doctor"] },
  { id: "child", route: "/child", name: "我的小世界", icon: "sun", audiences: ["child"] },
  { id: "data", route: "/data", name: "眼部与行为数据", icon: "squares-four", audiences: ["doctor", "parent", "child"], placement: "header" },
  { id: "parent", route: "/parent", name: "用眼档案解读", icon: "magnifying-glass", audiences: ["parent"] },
  { id: "records", route: "/records", name: "档案与资料", icon: "folder", audiences: ["parent"] },
  { id: "consult", route: "/consult", name: "咨询与就诊准备", icon: "heart", audiences: ["parent"] },
  { id: "knowledge", route: "/knowledge", name: "知识中心", icon: "info", audiences: ["parent", "child"] },
  { id: "partner", route: "/partner", name: "护眼伙伴", icon: "sparkle", audiences: ["child"] },
  { id: "profile", route: "/profile", name: "我的家庭", icon: "users", audiences: ["parent"] },
  { id: "chat", route: "/chat", name: "护眼助手", icon: "robot", audiences: ["doctor", "parent", "child"] },
];

interface UsageDay {
  date: string;
  total_screen_min: number;
  longest_session_min: number;
  session_count: number;
  top_apps: Record<string, number>;
}

interface UsageData {
  found: boolean;
  days_with_data?: number;
  total_screen_min?: number;
  average_daily_screen_min?: number;
  longest_session_min?: number;
  session_count?: number;
  top_apps?: Record<string, number>;
  daily?: UsageDay[];
  message?: string;
}

interface BehaviorDay {
  date: string;
  monitored_min: number;
  present_min: number;
  blinks_per_min: number | null;
  avg_distance_cm: number | null;
  min_distance_cm: number | null;
  break_count: number | null;
  break_total_min: number | null;
}

interface BehaviorData {
  found: boolean;
  sufficient: boolean;
  coverage?: BehaviorCoverage;
  days_with_data?: number;
  monitored_min?: number;
  present_min?: number;
  blinks_per_min?: number | null;
  avg_distance_cm?: number | null;
  min_distance_cm?: number | null;
  break_count?: number | null;
  break_total_min?: number | null;
  daily?: BehaviorDay[];
  message?: string;
  note?: string;
}

interface DashboardData {
  period: { start_date: string; end_date: string };
  user: { id: number; name: string; audience: string } | null;
  usage: UsageData;
  behavior: BehaviorData;
  medical: { record_date: string; data: Record<string, string> } | null;
}

interface CameraStatus {
  state: "blocked" | "calibrating" | "collecting" | "demo" | "error" | "not_started" | "stale" | "starting" | "stopped" | "unavailable";
  message: string;
  updated_at: string | null;
  last_event_at: string | null;
  source: "camera" | "camera_mock";
}

const CAMERA_STATE: Record<CameraStatus["state"], {
  label: string;
  tone: "info" | "neutral" | "notice" | "positive";
  severity: "error" | "info" | "success" | "warning";
}> = {
  blocked: { label: "需要处理", tone: "notice", severity: "error" },
  calibrating: { label: "校准中", tone: "notice", severity: "warning" },
  collecting: { label: "采集中", tone: "positive", severity: "success" },
  demo: { label: "演示数据", tone: "info", severity: "info" },
  error: { label: "采集异常", tone: "notice", severity: "error" },
  not_started: { label: "未启动", tone: "neutral", severity: "info" },
  stale: { label: "状态中断", tone: "notice", severity: "warning" },
  starting: { label: "启动中", tone: "info", severity: "info" },
  stopped: { label: "已停止", tone: "neutral", severity: "info" },
  unavailable: { label: "依赖缺失", tone: "notice", severity: "error" },
};

function readAudience(): Audience {
  const value = window.localStorage.getItem("eyeye-audience");
  return value === "doctor" || value === "child" || value === "parent" ? value : "parent";
}

function defaultRoute(audience: Audience): string {
  if (audience === "doctor") return "/doctor";
  if (audience === "parent") return "/family";
  return "/child";
}

function routeAvailable(audience: Audience, route: string) {
  return FEATURES.some(feature => feature.route === route && feature.audiences.includes(audience)) || (audience === "parent" && /^\/concerns\/[1-9]\d*$/.test(route));
}

function readRoute(audience: Audience): string {
  return window.location.hash.replace(/^#/, "") || defaultRoute(audience);
}

function useDashboard(days: number) {
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    scopedFetch(`/dashboard?days=${days}`, { cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error("无法读取本地聚合数据");
        return response.json() as Promise<DashboardData>;
      })
      .then((payload) => {
        if (!active) return;
        setData(payload);
        setError(null);
      })
      .catch((cause) => {
        if (!active) return;
        setError(cause instanceof Error ? cause.message : "无法读取数据");
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [days]);

  return { data, loading, error };
}

export function ActivityBar({
  features,
  route,
  onNavigate,
}: {
  features: readonly FeatureDefinition[];
  route: string;
  onNavigate: (route: string) => void;
}) {
  return (
    <aside className="eyeye-activity-bar">
      <SurfaceDock
        className="eyeye-navigation"
        label="功能导航"
        orientation="vertical"
        padding="xs"
        activeId={features.find((feature) => feature.route === route)?.id}
        onSelect={(id) => {
          const feature = features.find((item) => item.id === id);
          if (feature) onNavigate(feature.route);
        }}
        items={features.map((feature) => ({
          id: feature.id,
          label: feature.name,
          icon: feature.icon === "eyeye-logo"
            ? <img className="eyeye-activity-item__logo" src={EYEYE_LOGO_URL} alt="" />
            : <Icon name={feature.icon as never} size="l" />,
        }))}
      />
    </aside>
  );
}

function WindowTitleBar({
  audience,
  currentFeature,
  route,
  onAudienceChange,
  children, childId,
}: {
  audience: Audience;
  currentFeature: string;
  route: string;
  onAudienceChange: (audience: Audience) => void;
  children: ChildProfile[];
  childId: number | null;
}) {
  return (
    <header className="eyeye-window-bar">
      <div className="eyeye-window-bar__identity" aria-label={`EyeEye，当前页面：${currentFeature}`}>
        <Text as="span" variant="text-s" weight="semibold">EyeEye</Text>
        <span className="eyeye-window-bar__divider" aria-hidden="true" />
        <Text as="h1" variant="heading-xs" weight="semibold" className="eyeye-window-bar__current">{currentFeature}</Text>
        <span className="eyeye-window-bar__page-actions" id="eyeye-window-bar-actions" />
      </div>
      <div className="eyeye-window-bar__roles">
        {audience === "doctor" && route === "/doctor" ? <Text variant="text-s" tone="secondary">全部孩子 · {children.length}</Text> : <Select label="当前儿童" size="sm" value={String(childId ?? "")} options={children.map(child => ({ value: String(child.id), label: child.nickname }))} onChange={event => selectChild(Number(event.target.value))} />}
        <SegmentedControl
          options={AUDIENCE_OPTIONS}
          value={audience}
          onChange={onAudienceChange}
          size="sm"
          variant="outline"
          label="切换使用身份"
        />
      </div>
      <nav className="eyeye-window-bar__shared" aria-label="通用功能">
        <a
          className="eyeye-shared-data-link"
          href="#/data"
          aria-label="眼部与行为数据"
          aria-current={route === "/data" ? "page" : undefined}
          title="眼部与行为数据"
        >
          <Icon name="squares-four" size="m" />
          <span className="eyeye-shared-data-link__label">眼部与行为数据</span>
        </a>
      </nav>
    </header>
  );
}

function PageToolbar({ actions }: { actions?: ReactNode }) {
  if (!actions) return null;
  return <div className="eyeye-page__toolbar">{actions}</div>;
}

const USAGE_COLUMNS: readonly DataTableColumn<UsageDay>[] = [
  { field: "date", header: "日期", isRowHeader: true, width: "118px" },
  { field: "total_screen_min", header: "屏幕时长", numeric: true, renderCell: (row) => minutes(row.total_screen_min) },
  { field: "longest_session_min", header: "最长连续", numeric: true, renderCell: (row) => `${row.longest_session_min} 分钟` },
  { field: "session_count", header: "使用段数", numeric: true, renderCell: (row) => `${row.session_count} 次` },
  { field: "top_apps", header: "主要应用", renderCell: (row) => Object.keys(row.top_apps)[0] ?? "—" },
];

interface ExamMeasurement {
  label: string;
  right: string;
  left: string;
}

const EXAM_COLUMNS: readonly DataTableColumn<ExamMeasurement>[] = [
  { field: "label", header: "检查项目", isRowHeader: true },
  { field: "right", header: "右眼", numeric: true },
  { field: "left", header: "左眼", numeric: true },
];

function minutes(value: number | undefined | null): string {
  if (value === undefined || value === null) return "—";
  if (value < 60) return `${Math.round(value)} 分钟`;
  return `${Math.floor(value / 60)} 小时 ${Math.round(value % 60)} 分`;
}

type DataRange = "7" | "14" | "30";

function DataOverviewPage({ audience, days, onDaysChange }: {
  audience: Audience;
  days: DataRange;
  onDaysChange: (days: DataRange) => void;
}) {
  const [cameraStatus, setCameraStatus] = useState<CameraStatus | null>(null);
  const { data, loading, error } = useDashboard(Number(days));
  const usage = data?.usage;
  const behavior = data?.behavior;
  const daily = usage?.daily ?? [];
  const appEntries = Object.entries(usage?.top_apps ?? {});
  const maxApp = Math.max(1, ...appEntries.map(([, value]) => value));
  const medical = data?.medical;
  const examMeasurements: ExamMeasurement[] = medical ? [
    { label: "裸眼视力", right: medical.data.va_right ?? "—", left: medical.data.va_left ?? "—" },
    { label: "等效球镜", right: medical.data.se_right ?? "—", left: medical.data.se_left ?? "—" },
    { label: "眼轴", right: medical.data.axial_right ?? "—", left: medical.data.axial_left ?? "—" },
  ] : [];

  useEffect(() => {
    let active = true;
    const load = () => {
      scopedFetch("/loop/camera-status", { cache: "no-store" })
        .then(async (response) => {
          if (!response.ok) throw new Error("无法读取摄像头采集状态");
          return response.json() as Promise<CameraStatus>;
        })
        .then((payload) => { if (active) setCameraStatus(payload); })
        .catch(() => { if (active) setCameraStatus(null); });
    };
    load();
    const timer = window.setInterval(load, 15_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  const cameraView = cameraStatus ? CAMERA_STATE[cameraStatus.state] : null;

  return (
    <section className="eyeye-page">
      <PageToolbar
        actions={(
          <SegmentedControl
            options={[{ value: "7", label: "7 天" }, { value: "14", label: "14 天" }, { value: "30", label: "30 天" }]}
            value={days}
            onChange={onDaysChange}
            size="sm"
            label="数据范围"
          />
        )}
      />
      <div className="eyeye-page__body">
        {cameraStatus && cameraView && (cameraView.severity === "error" || cameraView.severity === "warning") ? (
          <Alert severity={cameraView.severity} title={`摄像头行为采集：${cameraView.label}`}>
            {cameraStatus.message}
            {cameraStatus.last_event_at ? ` 最近一次数据写入：${new Date(cameraStatus.last_event_at).toLocaleString("zh-CN")}。` : ""}
          </Alert>
        ) : null}
        {error ? <Alert severity="error" title="暂时无法读取数据">{error}</Alert> : null}
        {loading ? <Text tone="tertiary">正在读取本地聚合数据…</Text> : null}
        {!loading && data && usage ? (
          <>
            <section className="eyeye-section eyeye-data-section">
              <div className="eyeye-section__heading">
                <div><Text as="h2" variant="heading-xs" weight="semibold">屏幕与用眼节律</Text><Text as="p" variant="text-s" tone="secondary">{data?.period.start_date} 至 {data?.period.end_date}</Text></div>
                <Badge size="s" tone={usage.found ? "positive" : "neutral"}>{usage.found ? "已同步" : "暂无记录"}</Badge>
              </div>
              <AutoGrid min="compact" gap="m">
                <Metric size="sm" label="日均屏幕时长" value={minutes(usage.average_daily_screen_min)} />
                <Metric size="sm" label="最长连续使用" value={minutes(usage.longest_session_min)} />
                <Metric size="sm" label="记录天数" value={usage.days_with_data ?? 0} unit="天" />
                <Metric size="sm" label="使用段数" value={usage.session_count ?? 0} unit="次" />
              </AutoGrid>
              {daily.length > 1 ? <Sparkline variant="bar" data={daily.map((item) => item.total_screen_min)} label="每日屏幕时长" value={`${daily.length} 天趋势`} extremes /> : null}
              {!usage.found ? <Text variant="text-s" tone="tertiary">{usage.message ?? "当前时段暂无用眼记录。"}</Text> : null}
              <Disclosure className="eyeye-data-details" variant="quiet" label="应用构成、行为观测与每日明细">
                <div className="eyeye-data-details__body">
                  <div className="eyeye-data-grid eyeye-data-details__grid">
                    <section className="eyeye-data-subsection">
                      <Text as="h3" variant="text-m" weight="semibold">主要应用构成</Text>
                      {appEntries.length ? <div className="eyeye-app-bars">
                        {appEntries.map(([name, value]) => (
                          <div className="eyeye-app-bar" key={name}>
                            <div><Text as="span" variant="text-s">{name}</Text><Text as="span" variant="text-xs" tone="tertiary">{minutes(value)}</Text></div>
                            <span><i style={{ width: `${Math.max(8, value / maxApp * 100)}%` }} /></span>
                          </div>
                        ))}
                      </div> : <Text variant="text-s" tone="tertiary">当前时段暂无应用使用记录。</Text>}
                    </section>

                    <section className="eyeye-data-subsection">
                      <div className="eyeye-section__heading">
                        <Text as="h3" variant="text-m" weight="semibold">行为观测</Text>
                        <Badge size="s" tone={cameraView?.tone ?? "neutral"}>{cameraView?.label ?? "读取中"}</Badge>
                      </div>
                      <BehaviorQualityNotice coverage={behavior?.coverage} message={behavior?.message} />
                      {behavior?.sufficient ? (
                        <AutoGrid min="compact" gap="m">
                          <Metric size="xs" label="眨眼频率" value={behavior.blinks_per_min ?? "—"} unit="次/分" />
                          <Metric size="xs" label="平均视距" value={behavior.avg_distance_cm ?? "—"} unit="cm" />
                          <Metric size="xs" label="离屏休息" value={behavior.break_count ?? "—"} unit="次" />
                          <Metric size="xs" label="观测时长" value={minutes(behavior.monitored_min)} />
                        </AutoGrid>
                      ) : null}
                    </section>
                  </div>
                  <section className="eyeye-data-subsection eyeye-data-details__daily">
                    <Text as="h3" variant="text-m" weight="semibold">每日用眼明细</Text>
                    {daily.length ? <DataTable columns={USAGE_COLUMNS} rows={[...daily].reverse()} getRowId={(row) => row.date} caption="每日用眼明细" captionHidden density="compact" striped maxHeight="360px" stickyHeader /> : <Text variant="text-s" tone="tertiary">当前时段暂无每日用眼记录。</Text>}
                  </section>
                </div>
              </Disclosure>
            </section>

            <section className="eyeye-section eyeye-data-section">
              <div className="eyeye-section__heading">
                <div>
                  <Text as="h2" variant="heading-xs" weight="semibold">专业眼部检查</Text>
                  <Text as="p" variant="text-s" tone="secondary">{medical ? `最近检查 · ${medical.record_date}` : "尚无已核对的检查资料"}</Text>
                </div>
                {medical ? <Badge size="s" tone="neutral">已核对 · 演示检查</Badge> : null}
              </div>
              {medical ? <>
                <AutoGrid min="compact" gap="m">
                  {examMeasurements.map((item) => <Metric key={item.label} size="sm" label={`${item.label}（右 / 左）`} value={`${item.right} / ${item.left}`} />)}
                </AutoGrid>
                <Disclosure className="eyeye-data-details" variant="quiet" label="检查详情">
                  <div className="eyeye-data-details__body">
                    <div className="eyeye-section__heading">
                      <div><Text as="h3" variant="text-m" weight="semibold">{medical.data.hospital ?? "检查机构未记录"}</Text><Text as="p" variant="text-s" tone="secondary">检查日期 · {medical.record_date}</Text></div>
                      {audience === "parent" ? <Button size="sm" variant="quiet" onClick={() => { window.location.hash = "/records"; }}>查看全部检查档案<Icon name="arrow-up-right" size="s" /></Button> : null}
                    </div>
                    <DataTable columns={EXAM_COLUMNS} rows={examMeasurements} getRowId={(row) => row.label} caption="最近一次专业眼部检查明细" captionHidden density="compact" />
                    {medical.data.note ? <div className="eyeye-data-subsection"><Text as="h3" variant="text-s" weight="semibold">检查备注</Text><Text as="p" variant="text-s" tone="secondary">{medical.data.note}</Text></div> : null}
                  </div>
                </Disclosure>
              </> : <Text variant="text-s" tone="tertiary">暂无检查记录</Text>}
            </section>
          </>
        ) : null}
      </div>
    </section>
  );
}

function ParentArchivePage() {
  const stage = useCareStage();
  const { data, loading, error } = useDashboard(14);
  const usage = data?.usage;
  const behavior = data?.behavior;
  const daily = usage?.daily ?? [];
  const average = usage?.average_daily_screen_min;
  const peak = daily.length ? daily.reduce((best, item) => item.total_screen_min > best.total_screen_min ? item : best) : null;
  const topApp = Object.entries(usage?.top_apps ?? {})[0];
  const sortedDaily = [...daily].sort((a, b) => a.date.localeCompare(b.date));
  const screenData = sortedDaily.map((item) => ({
    date: item.date,
    totalMin: item.total_screen_min,
    longestMin: item.longest_session_min,
    sessionCount: item.session_count,
  }));
  const behaviorByDate = new Map((behavior?.daily ?? []).map((item) => [item.date, item]));
  const distanceTrend = sortedDaily.map((item) => ({ date: item.date, value: behaviorByDate.get(item.date)?.avg_distance_cm ?? null }));
  const blinkTrend = sortedDaily.map((item) => ({ date: item.date, value: behaviorByDate.get(item.date)?.blinks_per_min ?? null }));
  const appEntries = Object.entries(usage?.top_apps ?? {}).sort((a, b) => b[1] - a[1]).slice(0, 5);
  const totalScreenMin = usage?.total_screen_min ?? 0;

  return (
    <section className="eyeye-page eyeye-parent-page">
      <div className="eyeye-page__body">
        {error ? <Alert severity="error" title="暂时无法读取档案">{error}</Alert> : null}
        {loading ? <Text tone="tertiary">正在整理最近 14 天档案…</Text> : null}
        {!loading && data && !usage?.found ? <Card><CardHeader><Text as="h2" variant="heading-xs">最近已核对的检查资料</Text></CardHeader><CardContent><Stack gap="s">
          {data.medical ? <><Text>{data.medical.record_date} · {data.medical.data.hospital}</Text><Text variant="text-s">视力（右 / 左）：{data.medical.data.va_right ?? "—"} / {data.medical.data.va_left ?? "—"}</Text><Text variant="text-s">等效球镜：{data.medical.data.se_right ?? "—"} / {data.medical.data.se_left ?? "—"} · 眼轴：{data.medical.data.axial_right ?? "—"} / {data.medical.data.axial_left ?? "—"}</Text><Badge size="s" tone="neutral">已核对 · 演示检查</Badge></> : <Text tone="tertiary">暂无已核对的检查资料</Text>}
          <Button size="sm" variant="secondary" onClick={() => { window.location.hash = "/records"; }}>查看档案原件与成长时间线</Button>
        </Stack></CardContent></Card> : null}
        {!loading && usage?.found ? (
          <>
            <section className="eyeye-section eyeye-archive-chart">
              <div className="eyeye-section__heading">
                <div>
                  <Text as="h2" variant="heading-xs" weight="semibold">近 14 天用眼概况</Text>
                  <Text as="p" variant="text-s" tone="secondary">{data?.period.start_date} 至 {data?.period.end_date} · 最近 {usage.days_with_data} 天有记录 · 悬停柱子可查看当日明细</Text>
                </div>
                <Inline gap="s" align="center">
                  <Badge size="s" tone="positive">档案已同步</Badge>
                  {peak ? <Badge size="s" tone="notice">峰值 · {peak.date}</Badge> : null}
                </Inline>
              </div>
              <AutoGrid min="compact" gap="m">
                <Metric size="xs" label="有效记录日" value={usage.days_with_data ?? 0} unit="天" />
                <Metric size="xs" label="日均屏幕时长" value={minutes(average)} />
                <Metric size="xs" label="最长连续使用" value={minutes(usage.longest_session_min)} />
                <Metric size="xs" label="离屏休息" value={behavior?.sufficient ? behavior.break_count ?? "—" : "—"} unit="次" />
                <Metric size="xs" label="平均视距" value={behavior?.sufficient ? behavior.avg_distance_cm ?? "—" : "—"} unit="cm" />
              </AutoGrid>
              <DailyScreenChart data={screenData} average={average} />
              {topApp ? <Text as="p" variant="text-s" tone="secondary">使用时间最多的应用是 <strong>{topApp[0]}</strong>，累计 {minutes(topApp[1])}。</Text> : null}
            </section>

            <div className="eyeye-card-grid">
              <Card>
                <CardHeader><Inline gap="s" align="center"><Icon name="eye" size="m" /><Text as="h3" variant="heading-xs" weight="semibold">行为信号怎么看</Text></Inline></CardHeader>
                <CardContent>
                  <BehaviorQualityNotice coverage={behavior?.coverage} message={behavior?.message} />
                  {behavior?.sufficient ? (
                    <Stack gap="m">
                      <MiniTrend title="平均视距" unit="cm" data={distanceTrend} reference={33} referenceLabel="建议 ≥ 33 cm" />
                      <MiniTrend title="眨眼频率" unit="次/分" data={blinkTrend} />
                      <Text as="p" variant="text-s" tone="secondary">有效观察日期内记录到 {behavior.break_count ?? "—"} 次离屏休息{behavior.break_total_min ? `，累计 ${minutes(behavior.break_total_min)}` : ""}。</Text>
                    </Stack>
                  ) : null}
                </CardContent>
              </Card>

              <Card>
                <CardHeader><Inline gap="s" align="center"><Icon name="squares-four" size="m" /><Text as="h3" variant="heading-xs" weight="semibold">时间花在了哪些应用</Text></Inline></CardHeader>
                <CardContent>
                  {appEntries.length ? (
                    <Stack gap="m">
                      <AppShareBars entries={appEntries} totalMin={totalScreenMin} />
                      <Text as="p" variant="text-xs" tone="tertiary">占比按近 14 天总屏幕时长计算。</Text>
                    </Stack>
                  ) : (
                    <Text tone="tertiary">当前时段暂无应用使用记录</Text>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader><Inline gap="s" align="center"><Icon name="users" size="m" /><Text as="h3" variant="heading-xs" weight="semibold">接下来可以一起做</Text></Inline></CardHeader>
                <CardContent>
                  <ol className="eyeye-action-list">
                    {(stage?.value === "myopia_control" ? ["核对当前医生计划", "记录执行中的问题与感受", "为下次复查整理检查资料"]
                      : stage?.value === "risk_watch" ? ["记录具体变化与发生场景", "补充连续的观察记录", "结合检查资料向医生咨询"]
                      : ["和孩子商量休息时段", "记录行动与孩子的感受", "留好每次检查记录"]).map((action, index) => <li key={action}><span>{index + 1}</span><div><strong>{action}</strong></div></li>)}
                  </ol>
                </CardContent>
              </Card>
            </div>

            <div className="eyeye-data-grid">
              {data ? <Card><CardHeader><Text as="h2" variant="heading-xs">最近已核对的检查资料</Text></CardHeader><CardContent><Stack gap="s">
                {data.medical ? <><Text>{data.medical.record_date} · {data.medical.data.hospital}</Text><Text variant="text-s">视力（右 / 左）：{data.medical.data.va_right ?? "—"} / {data.medical.data.va_left ?? "—"}</Text><Text variant="text-s">等效球镜：{data.medical.data.se_right ?? "—"} / {data.medical.data.se_left ?? "—"} · 眼轴：{data.medical.data.axial_right ?? "—"} / {data.medical.data.axial_left ?? "—"}</Text><Badge size="s" tone="neutral">已核对 · 演示检查</Badge></> : <Text tone="tertiary">暂无已核对的检查资料</Text>}
                <Button size="sm" variant="secondary" onClick={() => { window.location.hash = "/records"; }}>查看档案原件与成长时间线</Button>
              </Stack></CardContent></Card> : null}
            </div>
          </>
        ) : null}
        {!loading && usage && !usage.found ? <Alert severity="info" title="档案还在等待数据">{usage.message}</Alert> : null}
      </div>
    </section>
  );
}

export function App() {
  const family = useChildren();
  const [audience, setAudience] = useState<Audience>(readAudience);
  const [route, setRoute] = useState(() => readRoute(audience));
  const [dataDays, setDataDays] = useState<DataRange>("14");
  const routePath = route.split("?")[0];
  const routeQuery = new URLSearchParams(route.split("?")[1] ?? "");
  const detailMatch = /^\/concerns\/([1-9]\d*)$/.exec(routePath);
  const care = useCurrentCareStage(family.selected, `${audience}:${route}`);
  const stageConfig = care.stage ? CARE_STAGES[care.stage.value] : null;
  const features = FEATURES.map(feature => {
    if (audience !== "parent" || !stageConfig) return feature;
    const name = feature.id === "parent" ? stageConfig.archiveTitle : feature.id === "records" ? stageConfig.recordsTitle : feature.id === "consult" ? stageConfig.consultTitle : feature.name;
    return { ...feature, name };
  });
  const audienceHomeRoute = defaultRoute(audience);
  const navigation: readonly FeatureDefinition[] = [
    {
      id: "home",
      route: audienceHomeRoute,
      name: "主页",
      icon: "eyeye-logo",
      audiences: [audience],
    },
    ...features.filter((feature) => (
      feature.audiences.includes(audience) && feature.route !== audienceHomeRoute && feature.placement !== "header"
    )),
  ];

  const navigate = (next: string) => {
    if (window.location.hash !== `#${next}`) window.location.hash = next;
    setRoute(next);
  };

  const changeAudience = (next: Audience) => {
    setAudience(next);
    window.localStorage.setItem("eyeye-audience", next);
    const available = routeAvailable(next, routePath);
    if (!available) navigate(defaultRoute(next));
  };

  useEffect(() => {
    const handleHash = () => setRoute(readRoute(audience));
    window.addEventListener("hashchange", handleHash);
    return () => window.removeEventListener("hashchange", handleHash);
  }, [audience]);

  useEffect(() => {
    const available = routeAvailable(audience, routePath);
    if (!available) navigate(defaultRoute(audience));
    const active = features.find((feature) => feature.route === routePath);
    document.title = detailMatch ? "关注事项详情 · EyeEye" : active ? `${active.name} · EyeEye` : "EyeEye";
    // Route reconciliation follows role changes and direct hash navigation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audience, route, care.stage?.value]);

  let page: ReactNode;
  if (detailMatch && audience === "parent") {
    page = <ConcernDetailPage key={detailMatch[1]} id={Number(detailMatch[1])} />;
  } else if (routePath === "/doctor" && audience === "doctor") {
    page = <DoctorWorkbenchPage children={family.children} />;
  } else if (routePath === "/family" && audience === "parent") {
    page = <ParentHomePage />;
  } else if (routePath === "/child" && audience === "child") {
    page = <ChildWorldPage />;
  } else if (routePath === "/parent" && audience === "parent") {
    page = <ParentArchivePage />;
  } else if (routePath === "/records" && audience === "parent") {
    page = <RecordsPage />;
  } else if (routePath === "/consult" && audience === "parent") {
    page = <ConsultationPage key={route} concernId={Number(routeQuery.get("concern")) || undefined} promptId={Number(routeQuery.get("prompt")) || undefined} />;
  } else if (routePath === "/profile" && audience === "parent") {
    page = <FamilyProfilePage />;
  } else if (routePath === "/partner" && audience === "child") {
    page = <ChildPartnerPage />;
  } else if (routePath === "/knowledge") {
    page = <KnowledgeCenterPage audience={audience} />;
  } else if (routePath === "/chat") {
    page = <ChatWorkspace audience={audience} />;
  } else {
    page = <DataOverviewPage audience={audience} days={dataDays} onDaysChange={setDataDays} />;
  }

  const currentFeature = detailMatch ? "关注事项详情" : features.find((feature) => feature.route === routePath)?.name ?? "护眼工作台";

  return (
    <CareStageContext.Provider value={care.stage}>
    <div className="eyeye-shell">
      <WindowTitleBar audience={audience} currentFeature={currentFeature} route={routePath} onAudienceChange={changeAudience} children={family.children} childId={family.selected} />
      <ActivityBar features={navigation} route={detailMatch ? "/family" : routePath} onNavigate={navigate} />
      <div className="eyeye-shell__content" key={audience === "doctor" && routePath === "/doctor" ? "doctor-overview" : family.selected}>
        {audience === "parent" && care.error ? <Alert severity="warning" title="阶段信息暂未同步">{care.error}<Button size="sm" variant="secondary" onClick={care.retry}>重试</Button></Alert> : null}
        {family.error ? <Alert severity="error" title="儿童档案未能加载">{family.error}<Button variant="secondary" onClick={() => void family.refresh()}>重新加载</Button></Alert>
          : family.selected === null ? <Text>正在读取儿童档案…</Text>
          : family.children.length === 0 && !(audience === "doctor" && routePath === "/doctor") ? <FamilyProfilePage /> : page}
      </div>
    </div>
    </CareStageContext.Provider>
  );
}
