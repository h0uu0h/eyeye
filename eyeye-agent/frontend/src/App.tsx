import {
  Alert,
  AutoGrid,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  DataTable,
  Icon,
  Inline,
  Metric,
  SegmentedControl,
  Sparkline,
  Stack,
  Text,
  Tooltip,
  type DataTableColumn,
} from "@airjelly/react";
import { useEffect, useState, type ReactNode } from "react";
import { EYEYE_LOGO_URL } from "./brand";
import { ChatWorkspace } from "./ChatWorkspace";
import { ChildTodayPage, DoctorWorkbenchPage, ParentHomePage } from "./LoopPages";
import { AUDIENCE_LABEL, AUDIENCE_OPTIONS, type Audience } from "./model";

interface FeatureDefinition {
  id: string;
  route: string;
  name: string;
  icon: string;
  audiences: readonly Audience[];
}

const FEATURES: readonly FeatureDefinition[] = [
  { id: "family", route: "/family", name: "家长首页", icon: "house", audiences: ["parent"] },
  { id: "doctor", route: "/doctor", name: "医生工作台", icon: "heart", audiences: ["doctor"] },
  { id: "child", route: "/child", name: "我的今天", icon: "sun", audiences: ["child"] },
  { id: "data", route: "/data", name: "眼部与行为数据", icon: "squares-four", audiences: ["doctor", "parent", "child"] },
  { id: "parent", route: "/parent", name: "用眼档案解读", icon: "file-text", audiences: ["parent"] },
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
  break_count: number;
  break_total_min: number;
}

interface BehaviorData {
  found: boolean;
  days_with_data?: number;
  monitored_min?: number;
  present_min?: number;
  blinks_per_min?: number | null;
  avg_distance_cm?: number | null;
  min_distance_cm?: number | null;
  break_count?: number;
  break_total_min?: number;
  daily?: BehaviorDay[];
  message?: string;
  note?: string;
}

interface DashboardData {
  period: { start_date: string; end_date: string };
  user: { id: number; name: string; audience: string } | null;
  usage: UsageData;
  behavior: BehaviorData;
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
    fetch(`/dashboard?days=${days}`, { cache: "no-store" })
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

function ActivityBar({
  features,
  route,
  onNavigate,
}: {
  features: readonly FeatureDefinition[];
  route: string;
  onNavigate: (route: string) => void;
}) {
  return (
    <nav className="eyeye-activity-bar" aria-label="功能导航">
      <div className="eyeye-activity-bar__items">
        {features.map((feature) => (
          <Tooltip
            key={feature.id}
            content={feature.name}
            placement="right"
            trigger={(
              <button
                type="button"
                className={`eyeye-activity-item${route === feature.route ? " is-active" : ""}`}
                aria-current={route === feature.route ? "page" : undefined}
                onClick={() => onNavigate(feature.route)}
              >
                {feature.icon === "eyeye-logo" ? (
                  <img className="eyeye-activity-item__logo" src={EYEYE_LOGO_URL} alt="" />
                ) : (
                  <Icon name={feature.icon as never} size="l" />
                )}
                <span className="eyeye-sr-only">{feature.name}</span>
              </button>
            )}
          />
        ))}
      </div>
    </nav>
  );
}

function WindowTitleBar({
  audience,
  currentFeature,
  onAudienceChange,
}: {
  audience: Audience;
  currentFeature: string;
  onAudienceChange: (audience: Audience) => void;
}) {
  return (
    <header className="eyeye-window-bar">
      <div className="eyeye-window-bar__identity" aria-label={`EyeEye，当前页面：${currentFeature}`}>
        <Text as="span" variant="text-s" weight="semibold">EyeEye</Text>
        <span className="eyeye-window-bar__divider" aria-hidden="true" />
        <Text as="span" variant="text-s" tone="secondary" className="eyeye-window-bar__current">{currentFeature}</Text>
      </div>
      <div className="eyeye-window-bar__roles">
        <SegmentedControl
          options={AUDIENCE_OPTIONS}
          value={audience}
          onChange={onAudienceChange}
          size="sm"
          variant="outline"
          label="切换使用身份"
        />
      </div>
    </header>
  );
}

function PageHeader({
  title,
  description,
  badge,
  actions,
}: {
  title: string;
  description: string;
  badge: string;
  actions?: ReactNode;
}) {
  return (
    <header className="eyeye-page__header">
      <div className="eyeye-page__heading">
        <Inline gap="s" align="center">
          <Text as="h1" variant="heading-s" weight="semibold">{title}</Text>
          <Badge size="sm" tone="info">{badge}</Badge>
        </Inline>
        <Text as="p" variant="text-s" tone="secondary">{description}</Text>
      </div>
      <div className="eyeye-page__actions">
        {actions}
      </div>
    </header>
  );
}

const USAGE_COLUMNS: readonly DataTableColumn<UsageDay>[] = [
  { field: "date", header: "日期", isRowHeader: true, width: "118px" },
  { field: "total_screen_min", header: "屏幕时长", numeric: true, renderCell: (row) => minutes(row.total_screen_min) },
  { field: "longest_session_min", header: "最长连续", numeric: true, renderCell: (row) => `${row.longest_session_min} 分钟` },
  { field: "session_count", header: "使用段数", numeric: true, renderCell: (row) => `${row.session_count} 次` },
  { field: "top_apps", header: "主要应用", renderCell: (row) => Object.keys(row.top_apps)[0] ?? "—" },
];

function minutes(value: number | undefined | null): string {
  if (value === undefined || value === null) return "—";
  if (value < 60) return `${Math.round(value)} 分钟`;
  return `${Math.floor(value / 60)} 小时 ${Math.round(value % 60)} 分`;
}

function DataOverviewPage({ audience }: { audience: Audience }) {
  const [days, setDays] = useState<"7" | "14" | "30">("14");
  const [cameraStatus, setCameraStatus] = useState<CameraStatus | null>(null);
  const { data, loading, error } = useDashboard(Number(days));
  const usage = data?.usage;
  const behavior = data?.behavior;
  const daily = usage?.daily ?? [];
  const appEntries = Object.entries(usage?.top_apps ?? {});
  const maxApp = Math.max(1, ...appEntries.map(([, value]) => value));

  useEffect(() => {
    let active = true;
    const load = () => {
      fetch("/loop/camera-status", { cache: "no-store" })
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
      <PageHeader
        title="眼部数据与行为数据"
        description={`当前以${AUDIENCE_LABEL[audience]}视角查看；原始影像不落盘，只展示本机聚合结果。`}
        badge="三端共用"
        actions={(
          <SegmentedControl
            options={[{ value: "7", label: "7 天" }, { value: "14", label: "14 天" }, { value: "30", label: "30 天" }]}
            value={days}
            onChange={setDays}
            size="sm"
            label="数据范围"
          />
        )}
      />
      <div className="eyeye-page__body">
        {cameraStatus && cameraView ? (
          <Alert severity={cameraView.severity} title={`摄像头行为采集：${cameraView.label}`}>
            {cameraStatus.message}
            {cameraStatus.last_event_at ? ` 最近一次数据写入：${new Date(cameraStatus.last_event_at).toLocaleString("zh-CN")}。` : ""}
          </Alert>
        ) : null}
        {error ? <Alert severity="error" title="暂时无法读取数据">{error}</Alert> : null}
        {loading ? <Text tone="tertiary">正在读取本地聚合数据…</Text> : null}
        {!loading && usage?.found ? (
          <>
            <section className="eyeye-section">
              <div className="eyeye-section__heading">
                <div>
                  <Text as="h2" variant="heading-xs" weight="semibold">专业眼部检查</Text>
                  <Text as="p" variant="text-s" tone="secondary">与医院或医生录入的检查档案分层展示，不从行为数据推算。</Text>
                </div>
                <Badge size="sm" tone="neutral">待接入</Badge>
              </div>
              <AutoGrid min="compact" gap="m">
                <Metric label="裸眼视力（右 / 左）" value="— / —" />
                <Metric label="等效球镜（右 / 左）" value="— / —" unit="D" />
                <Metric label="眼轴（右 / 左）" value="— / —" unit="mm" />
                <Metric label="最近专业复查" value="尚未录入" />
              </AutoGrid>
              <Alert severity="info" title="数据来源边界">
                视力、屈光度和眼轴只能来自专业检查或可信医疗数据源；EyeEye 不会用屏幕时长、眨眼或视距估算这些指标。
              </Alert>
            </section>

            <section className="eyeye-section">
              <div className="eyeye-section__heading">
                <div><Text as="h2" variant="heading-xs" weight="semibold">屏幕与用眼节律</Text><Text as="p" variant="text-s" tone="secondary">{data?.period.start_date} 至 {data?.period.end_date}</Text></div>
                <Badge size="sm" tone="positive">已同步</Badge>
              </div>
              <AutoGrid min="compact" gap="m">
                <Metric label="日均屏幕时长" value={minutes(usage.average_daily_screen_min)} />
                <Metric label="最长连续使用" value={minutes(usage.longest_session_min)} />
                <Metric label="记录天数" value={usage.days_with_data ?? 0} unit="天" />
                <Metric label="使用段数" value={usage.session_count ?? 0} unit="次" />
              </AutoGrid>
              {daily.length > 1 ? <Sparkline variant="bar" data={daily.map((item) => item.total_screen_min)} label="每日屏幕时长" value={`${daily.length} 天趋势`} extremes /> : null}
            </section>

            <div className="eyeye-data-grid">
              <section className="eyeye-section">
                <Text as="h2" variant="heading-xs" weight="semibold">主要应用构成</Text>
                <div className="eyeye-app-bars">
                  {appEntries.map(([name, value]) => (
                    <div className="eyeye-app-bar" key={name}>
                      <div><Text as="span" variant="text-s">{name}</Text><Text as="span" variant="text-xs" tone="tertiary">{minutes(value)}</Text></div>
                      <span><i style={{ width: `${Math.max(8, value / maxApp * 100)}%` }} /></span>
                    </div>
                  ))}
                </div>
              </section>

              <section className="eyeye-section">
                <div className="eyeye-section__heading">
                  <div><Text as="h2" variant="heading-xs" weight="semibold">行为观测</Text><Text as="p" variant="text-s" tone="secondary">眨眼、视距与离屏休息</Text></div>
                  <Badge size="sm" tone={cameraView?.tone ?? "neutral"}>{cameraView?.label ?? "读取中"}</Badge>
                </div>
                {behavior?.found ? (
                  <AutoGrid min="compact" gap="m">
                    <Metric label="眨眼频率" value={behavior.blinks_per_min ?? "—"} unit="次/分" />
                    <Metric label="平均视距" value={behavior.avg_distance_cm ?? "—"} unit="cm" />
                    <Metric label="离屏休息" value={behavior.break_count ?? 0} unit="次" />
                    <Metric label="观测时长" value={minutes(behavior.monitored_min)} />
                  </AutoGrid>
                ) : (
                  <Alert severity="info" title="行为采集尚未开启">
                    此时间范围尚未采集到行为数据。开启设备端行为采集后，这里会显示眨眼、视距与离屏休息的分钟级聚合结果。
                  </Alert>
                )}
              </section>
            </div>

            <section className="eyeye-section">
              <Text as="h2" variant="heading-xs" weight="semibold">每日明细</Text>
              <DataTable columns={USAGE_COLUMNS} rows={[...daily].reverse()} getRowId={(row) => row.date} caption="每日用眼明细" captionHidden density="compact" striped maxHeight="360px" stickyHeader />
            </section>
          </>
        ) : null}
        {!loading && usage && !usage.found ? <Alert severity="info" title="还没有用眼数据">{usage.message}</Alert> : null}
      </div>
    </section>
  );
}

function ParentArchivePage() {
  const { data, loading, error } = useDashboard(14);
  const usage = data?.usage;
  const behavior = data?.behavior;
  const daily = usage?.daily ?? [];
  const average = usage?.average_daily_screen_min;
  const peak = daily.length ? daily.reduce((best, item) => item.total_screen_min > best.total_screen_min ? item : best) : null;
  const topApp = Object.entries(usage?.top_apps ?? {})[0];

  return (
    <section className="eyeye-page eyeye-parent-page">
      <PageHeader
        title="用眼档案解读"
        description="把采集数据翻译成家长能看懂、能和孩子一起行动的日常观察。"
        badge="家长端"
      />
      <div className="eyeye-page__body">
        {error ? <Alert severity="error" title="暂时无法读取档案">{error}</Alert> : null}
        {loading ? <Text tone="tertiary">正在整理最近 14 天档案…</Text> : null}
        {!loading && usage?.found ? (
          <>
            <div className="eyeye-parent-hero">
              <div>
                <Badge size="sm" tone="positive">档案已同步</Badge>
                <Text as="h2" variant="heading-m" weight="semibold">先看趋势，再决定怎么陪伴</Text>
                <Text as="p" variant="text-m" tone="secondary">
                  最近 {usage.days_with_data} 天有记录，平均每天 {minutes(average)}。这不是健康评分，而是一份帮助家庭发现节律变化的观察记录。
                </Text>
              </div>
              <div className="eyeye-parent-hero__metric">
                <span>{usage.days_with_data ?? 0}</span>
                <small>个有效记录日</small>
              </div>
            </div>

            <div className="eyeye-card-grid">
              <Card>
                <CardHeader><Inline gap="s" align="center"><Icon name="arrow-up-right" size="m" /><Text as="h3" variant="heading-xs" weight="semibold">这段时间发生了什么</Text></Inline></CardHeader>
                <CardContent>
                  <Stack gap="s">
                    <Text as="p" variant="text-s">日均屏幕时长为 <strong>{minutes(average)}</strong>，最长一次连续使用为 <strong>{minutes(usage.longest_session_min)}</strong>。</Text>
                    {peak ? <Text as="p" variant="text-s">记录中屏幕时长最高的是 <strong>{peak.date}</strong>，共 {minutes(peak.total_screen_min)}。</Text> : null}
                    {topApp ? <Text as="p" variant="text-s">使用时间最多的应用是 <strong>{topApp[0]}</strong>，累计 {minutes(topApp[1])}。</Text> : null}
                  </Stack>
                </CardContent>
              </Card>

              <Card>
                <CardHeader><Inline gap="s" align="center"><Icon name="eye" size="m" /><Text as="h3" variant="heading-xs" weight="semibold">行为信号怎么看</Text></Inline></CardHeader>
                <CardContent>
                  {behavior?.found ? (
                    <Stack gap="s">
                      <Text as="p" variant="text-s">平均眨眼频率 {behavior.blinks_per_min ?? "—"} 次/分，平均估算视距 {behavior.avg_distance_cm ?? "—"} cm。</Text>
                      <Text as="p" variant="text-s">共记录到 {behavior.break_count ?? 0} 次离屏休息。视距是估算值，单次变化不用于判断疾病。</Text>
                    </Stack>
                  ) : (
                    <Alert severity="info" title="行为数据还没开始采集">目前只能解读屏幕使用节律；开启本机行为采集后，再观察眨眼、视距和离屏休息趋势。</Alert>
                  )}
                </CardContent>
              </Card>

              <Card>
                <CardHeader><Inline gap="s" align="center"><Icon name="users" size="m" /><Text as="h3" variant="heading-xs" weight="semibold">接下来可以一起做</Text></Inline></CardHeader>
                <CardContent>
                  <ol className="eyeye-action-list">
                    <li><span>1</span><div><strong>找一个最容易改变的时段</strong><p>先从最长连续使用出现的时段开始，和孩子一起商量休息点。</p></div></li>
                    <li><span>2</span><div><strong>记录行动是否真的发生</strong><p>关注提醒后是否离屏、是否愿意配合，而不是只盯总时长。</p></div></li>
                    <li><span>3</span><div><strong>把不适和复查分开记录</strong><p>持续视物模糊、眼痛或其他不适应及时就医；产品数据不能代替专业检查。</p></div></li>
                  </ol>
                </CardContent>
              </Card>
            </div>

            <Alert severity="info" title="解读边界">
              这份档案呈现的是设备记录与行为聚合，不等于视力、屈光度或眼轴变化。医疗判断仍以专业检查为准。
            </Alert>
          </>
        ) : null}
        {!loading && usage && !usage.found ? <Alert severity="info" title="档案还在等待数据">{usage.message}</Alert> : null}
      </div>
    </section>
  );
}

export function App() {
  const [audience, setAudience] = useState<Audience>(readAudience);
  const [route, setRoute] = useState(() => readRoute(audience));
  const audienceHomeRoute = defaultRoute(audience);
  const navigation: readonly FeatureDefinition[] = [
    {
      id: "home",
      route: audienceHomeRoute,
      name: "主页",
      icon: "eyeye-logo",
      audiences: [audience],
    },
    ...FEATURES.filter((feature) => (
      feature.audiences.includes(audience) && feature.route !== audienceHomeRoute
    )),
  ];

  const navigate = (next: string) => {
    if (window.location.hash !== `#${next}`) window.location.hash = next;
    setRoute(next);
  };

  const changeAudience = (next: Audience) => {
    setAudience(next);
    window.localStorage.setItem("eyeye-audience", next);
    const available = FEATURES.some((feature) => feature.route === route && feature.audiences.includes(next));
    if (!available) navigate(defaultRoute(next));
  };

  useEffect(() => {
    const handleHash = () => setRoute(readRoute(audience));
    window.addEventListener("hashchange", handleHash);
    return () => window.removeEventListener("hashchange", handleHash);
  }, [audience]);

  useEffect(() => {
    const available = navigation.some((feature) => feature.route === route);
    if (!available) navigate(defaultRoute(audience));
    const active = FEATURES.find((feature) => feature.route === route);
    document.title = active ? `${active.name} · EyeEye` : "EyeEye";
    // Route reconciliation follows role changes and direct hash navigation.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audience, route]);

  let page: ReactNode;
  if (route === "/doctor" && audience === "doctor") {
    page = <DoctorWorkbenchPage />;
  } else if (route === "/family" && audience === "parent") {
    page = <ParentHomePage />;
  } else if (route === "/child" && audience === "child") {
    page = <ChildTodayPage />;
  } else if (route === "/parent" && audience === "parent") {
    page = <ParentArchivePage />;
  } else if (route === "/chat") {
    page = <ChatWorkspace audience={audience} />;
  } else {
    page = <DataOverviewPage audience={audience} />;
  }

  const currentFeature = FEATURES.find((feature) => feature.route === route)?.name ?? "护眼工作台";

  return (
    <div className="eyeye-shell">
      <WindowTitleBar audience={audience} currentFeature={currentFeature} onAudienceChange={changeAudience} />
      <ActivityBar features={navigation} route={route} onNavigate={navigate} />
      <div className="eyeye-shell__content">{page}</div>
    </div>
  );
}
