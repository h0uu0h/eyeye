/**
 * 主闭环三端页面：家长首页 / 医生工作台 / 儿童今日。
 * 三端共用 /loop API 的同一份数据，页面只做聚合粒度与表达方式的区分。
 */

import {
  Alert,
  AutoGrid,
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  Icon,
  Inline,
  Input,
  Metric,
  SegmentedControl,
  Stack,
  Text,
  Textarea,
  Timeline,
  type TimelineItem,
} from "@airjelly/react";
import { useCallback, useEffect, useState, type ReactNode } from "react";

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    cache: "no-store",
    headers: init?.body ? { "Content-Type": "application/json" } : undefined,
    ...init,
  });
  if (!response.ok) throw new Error(`请求失败（${response.status}）`);
  return response.json() as Promise<T>;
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
      <div className="eyeye-page__actions">{actions}</div>
    </header>
  );
}

/* ------------------------------------------------------------------ types */

interface Stage { value: string; label: string; set_by: string | null }
interface Coverage { covered_min: number; covered_days: number; coverage_rate: number; sufficient: boolean }
interface Todo { type: string; id: number; title: string }
interface Concern { id: number; title: string; description: string | null; origin: string; status: string; created_at: string }
interface PlanView {
  id: number;
  created_at: string;
  stage: { value: string; label: string };
  doctor_record: string;
  parent_actions: { text: string }[];
  child_actions: { text: string }[];
  review_at: string | null;
}
interface Overview {
  stage: Stage;
  conclusion: string;
  coverage: Coverage;
  todos: Todo[];
  concerns: Concern[];
  changes: string[];
  plan: PlanView | null;
}
interface CandidateEvent {
  id: number; kind: string; window_start: string; window_end: string;
  observed_days: number; covered_min: number; summary: string; status: string;
}
interface CheckPrompt {
  id: number; rule_id: string; rule_version: string; triggered_at: string;
  message: string; status: string;
}
interface ConcernDetail extends Concern {
  timeline: { happened_at: string; kind: string; content: string }[];
}
interface FamilyPlanItem {
  id: number; title: string; cadence: "daily" | "weekend";
  cadence_label: string; completed_this_week: number;
}

const CONCERN_STATUS: Record<string, { label: string; tone: "info" | "notice" | "neutral" }> = {
  observing: { label: "观察中", tone: "info" },
  professional: { label: "专业跟进中", tone: "notice" },
  archived: { label: "已归档", tone: "neutral" },
};

const TIMELINE_KIND: Record<string, string> = {
  created: "创建",
  observation: "系统观察",
  parent_note: "家长补充",
  prompt: "检查提示",
  package: "就诊准备",
  plan: "医生计划",
};

/* ------------------------------------------------------------ 家长首页 */

export function ParentHomePage() {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [events, setEvents] = useState<CandidateEvent[]>([]);
  const [prompts, setPrompts] = useState<CheckPrompt[]>([]);
  const [detail, setDetail] = useState<ConcernDetail | null>(null);
  const [note, setNote] = useState("");
  const [newTitle, setNewTitle] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [creating, setCreating] = useState(false);
  const [familyItems, setFamilyItems] = useState<FamilyPlanItem[]>([]);
  const [planTitle, setPlanTitle] = useState("");
  const [planCadence, setPlanCadence] = useState<"daily" | "weekend">("daily");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    try {
      // overview 会先跑规则评估，其余两个请求必须等它完成再取
      const o = await api<Overview>("/loop/overview");
      const [e, p, f] = await Promise.all([
        api<{ events: CandidateEvent[] }>("/loop/candidate-events"),
        api<{ prompts: CheckPrompt[] }>("/loop/check-prompts"),
        api<{ items: FamilyPlanItem[] }>("/loop/family-plan"),
      ]);
      setOverview(o);
      setEvents(e.events);
      setPrompts(p.prompts);
      setFamilyItems(f.items);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "读取失败");
    }
  }, []);

  useEffect(() => { void reload(); }, [reload]);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try { await fn(); await reload(); } catch (cause) {
      setError(cause instanceof Error ? cause.message : "操作失败");
    } finally { setBusy(false); }
  };

  const openConcern = (id: number) =>
    act(async () => setDetail(await api<ConcernDetail>(`/loop/concerns/${id}`)));

  const pendingEvents = events.filter((event) => event.status === "pending");
  const openPrompts = prompts.filter((prompt) => prompt.status === "open");

  return (
    <section className="eyeye-page eyeye-parent-page">
      <PageHeader
        title="家长首页"
        description="先看结论与覆盖，再决定要不要行动；所有结论只覆盖有效观察时段。"
        badge="家长端"
        actions={overview ? (
          <Badge size="sm" tone={overview.stage.set_by ? "notice" : "neutral"}>
            阶段：{overview.stage.label}{overview.stage.set_by ? "（医生确认）" : "（默认）"}
          </Badge>
        ) : undefined}
      />
      <div className="eyeye-page__body">
        {error ? <Alert severity="error" title="出错了">{error}</Alert> : null}
        {!overview ? <Text tone="tertiary">正在读取…</Text> : (
          <>
            <div className="eyeye-parent-hero">
              <div>
                <Badge size="sm" tone={overview.coverage.sufficient ? "positive" : "neutral"}>
                  {overview.coverage.sufficient ? "本周观察充分" : "本周观察不足"}
                </Badge>
                <Text as="h2" variant="heading-m" weight="semibold">{overview.conclusion}</Text>
                <Text as="p" variant="text-m" tone="secondary">
                  近 7 天有效观察 {overview.coverage.covered_days} 天、共 {Math.round(overview.coverage.covered_min / 60)} 小时，
                  覆盖桌面用眼时段的 {Math.round(overview.coverage.coverage_rate * 100)}%。系统只描述这些时段，不推断全天。
                </Text>
              </div>
              <div className="eyeye-parent-hero__metric">
                <span>{overview.coverage.covered_days}</span>
                <small>个有效观察日</small>
              </div>
            </div>

            <section className="eyeye-section">
              <div className="eyeye-section__heading">
                <div>
                  <Text as="h2" variant="heading-xs" weight="semibold">需要你处理</Text>
                  <Text as="p" variant="text-s" tone="secondary">只列需要家长行动的事，处理完就消失。</Text>
                </div>
                <Badge size="sm" tone={overview.todos.length ? "notice" : "positive"}>{overview.todos.length} 项</Badge>
              </div>
              {overview.todos.length === 0 ? (
                <Alert severity="info" title="暂无待处理事项">本周没有需要你确认或决定的事情。</Alert>
              ) : (
                <Stack gap="m">
                  {pendingEvents.map((event) => (
                    <Card key={`event-${event.id}`}>
                      <CardHeader>
                        <Inline gap="s" align="center">
                          <Icon name="eye" size="m" />
                          <Text as="h3" variant="heading-xs" weight="semibold">观察记录待确认</Text>
                          <Badge size="sm" tone="info">{event.window_start} ~ {event.window_end}</Badge>
                        </Inline>
                      </CardHeader>
                      <CardContent>
                        <Stack gap="s">
                          <Text as="p" variant="text-s">{event.summary}</Text>
                          <Text as="p" variant="text-xs" tone="tertiary">
                            依据 {event.observed_days} 个有效观察日、共 {event.covered_min} 分钟观察。这是观察记录，不是判断；请核对是否属实。
                          </Text>
                          <Inline gap="s">
                            <Button size="sm" disabled={busy} onClick={() => act(() => api(`/loop/candidate-events/${event.id}/decision`, { method: "POST", body: JSON.stringify({ decision: "confirmed" }) }))}>确认属实</Button>
                            <Button size="sm" variant="secondary" disabled={busy} onClick={() => act(() => api(`/loop/candidate-events/${event.id}/decision`, { method: "POST", body: JSON.stringify({ decision: "dismissed" }) }))}>识别有误</Button>
                          </Inline>
                        </Stack>
                      </CardContent>
                    </Card>
                  ))}
                  {openPrompts.map((prompt) => (
                    <Card key={`prompt-${prompt.id}`}>
                      <CardHeader>
                        <Inline gap="s" align="center">
                          <Icon name="warning-circle" size="m" />
                          <Text as="h3" variant="heading-xs" weight="semibold">专业检查提示</Text>
                          <Badge size="sm" tone="notice">规则 {prompt.rule_id}@{prompt.rule_version}</Badge>
                        </Inline>
                      </CardHeader>
                      <CardContent>
                        <Stack gap="s">
                          <Text as="p" variant="text-s">{prompt.message}</Text>
                          <Text as="p" variant="text-xs" tone="tertiary">
                            该提示由医生预设的固定规则触发，不是 AI 的判断；是否就医由你和医生决定。
                          </Text>
                          <Inline gap="s">
                            <Button size="sm" disabled={busy} onClick={() => act(() => api("/loop/visit-packages", { method: "POST", body: JSON.stringify({ concern_id: overview.concerns[0]?.id ?? null }) }))}>生成就诊资料包</Button>
                            <Button size="sm" variant="secondary" disabled={busy} onClick={() => act(() => api(`/loop/check-prompts/${prompt.id}/ack`, { method: "POST" }))}>我知道了</Button>
                          </Inline>
                        </Stack>
                      </CardContent>
                    </Card>
                  ))}
                </Stack>
              )}
            </section>

            {overview.plan ? (
              <section className="eyeye-section">
                <div className="eyeye-section__heading">
                  <div>
                    <Text as="h2" variant="heading-xs" weight="semibold">医生管理计划（{overview.plan.created_at}）</Text>
                    <Text as="p" variant="text-s" tone="secondary">
                      阶段：{overview.plan.stage.label}
                      {overview.plan.review_at ? ` · 建议复查时间 ${overview.plan.review_at}` : ""}
                    </Text>
                  </div>
                  <Badge size="sm" tone="positive">医生原文 · 已回流</Badge>
                </div>
                <AutoGrid min="comfortable" gap="m">
                  <Card>
                    <CardHeader><Text as="h3" variant="heading-xs" weight="semibold">医生记录（原文）</Text></CardHeader>
                    <CardContent><Text as="p" variant="text-s">{overview.plan.doctor_record}</Text></CardContent>
                  </Card>
                  <Card>
                    <CardHeader><Text as="h3" variant="heading-xs" weight="semibold">家庭需要落实</Text></CardHeader>
                    <CardContent>
                      <ol className="eyeye-action-list">
                        {overview.plan.parent_actions.map((action, index) => (
                          <li key={action.text}><span>{index + 1}</span><div><strong>{action.text}</strong></div></li>
                        ))}
                      </ol>
                    </CardContent>
                  </Card>
                </AutoGrid>
              </section>
            ) : null}

            <section className="eyeye-section">
              <div className="eyeye-section__heading">
                <div>
                  <Text as="h2" variant="heading-xs" weight="semibold">家庭行动计划</Text>
                  <Text as="p" variant="text-s" tone="secondary">
                    和孩子商量后定几件护眼小事；会出现在孩子的「今天可以做的事」里，不需要医生确认。
                  </Text>
                </div>
                <Badge size="sm" tone={familyItems.length ? "info" : "neutral"}>{familyItems.length} 项</Badge>
              </div>
              <Stack gap="s">
                {familyItems.map((item) => (
                  <Card key={item.id}>
                    <CardContent>
                      <Inline gap="m" align="center">
                        <Badge size="sm" tone="info">{item.cadence_label}</Badge>
                        <Text as="span" variant="text-s" weight="semibold">{item.title}</Text>
                        <Text as="span" variant="text-xs" tone="tertiary">本周完成 {item.completed_this_week} 次</Text>
                        <Button size="sm" variant="secondary" disabled={busy} onClick={() => act(() => api(`/loop/family-plan/${item.id}/archive`, { method: "POST" }))}>
                          停用
                        </Button>
                      </Inline>
                    </CardContent>
                  </Card>
                ))}
                <Card>
                  <CardContent>
                    <Inline gap="s" align="center">
                      <Input size="sm" placeholder="例如：放学后出门活动 30 分钟" value={planTitle} onChange={(event) => setPlanTitle(event.target.value)} />
                      <SegmentedControl
                        size="sm"
                        label="频率"
                        options={[{ value: "daily", label: "每天" }, { value: "weekend", label: "周末" }]}
                        value={planCadence}
                        onChange={setPlanCadence}
                      />
                      <Button size="sm" disabled={busy || planTitle.trim().length === 0} onClick={() => act(async () => {
                        await api("/loop/family-plan", { method: "POST", body: JSON.stringify({ title: planTitle.trim(), cadence: planCadence }) });
                        setPlanTitle("");
                      })}>添加</Button>
                    </Inline>
                  </CardContent>
                </Card>
              </Stack>
            </section>

            <section className="eyeye-section">
              <div className="eyeye-section__heading">
                <div>
                  <Text as="h2" variant="heading-xs" weight="semibold">关注事项</Text>
                  <Text as="p" variant="text-s" tone="secondary">把担心变成有记录的观察；状态不是风险等级。</Text>
                </div>
              </div>
              <Stack gap="m">
                {overview.concerns.map((concern) => (
                  <Card key={concern.id}>
                    <CardHeader>
                      <Inline gap="s" align="center">
                        <Text as="h3" variant="heading-xs" weight="semibold">{concern.title}</Text>
                        <Badge size="sm" tone={CONCERN_STATUS[concern.status]?.tone ?? "neutral"}>
                          {CONCERN_STATUS[concern.status]?.label ?? concern.status}
                        </Badge>
                      </Inline>
                    </CardHeader>
                    <CardContent>
                      <Stack gap="s">
                        {concern.description ? <Text as="p" variant="text-s" tone="secondary">{concern.description}</Text> : null}
                        <Inline gap="s">
                          <Button size="sm" variant="secondary" onClick={() => void openConcern(concern.id)}>
                            {detail?.id === concern.id ? "刷新时间线" : "查看发展时间线"}
                          </Button>
                          <Button size="sm" variant="secondary" disabled={busy} onClick={() => act(() => api("/loop/visit-packages", { method: "POST", body: JSON.stringify({ concern_id: concern.id }) }))}>
                            生成就诊资料包
                          </Button>
                        </Inline>
                        {detail?.id === concern.id ? (
                          <Stack gap="s">
                            <Timeline
                              size="sm"
                              items={detail.timeline.map((item): TimelineItem => ({
                                title: TIMELINE_KIND[item.kind] ?? item.kind,
                                time: item.happened_at.slice(0, 10),
                                description: item.content,
                                tone: item.kind === "plan" ? "positive" : item.kind === "prompt" ? "notice" : "default",
                              }))}
                            />
                            <Inline gap="s" align="center">
                              <Input size="sm" placeholder="补充观察（例如：早上不明显，下午写作业时明显）" value={note} onChange={(event) => setNote(event.target.value)} />
                              <Button size="sm" disabled={busy || note.trim().length === 0} onClick={() => act(async () => {
                                await api(`/loop/concerns/${concern.id}/notes`, { method: "POST", body: JSON.stringify({ content: note.trim() }) });
                                setNote("");
                                setDetail(await api<ConcernDetail>(`/loop/concerns/${concern.id}`));
                              })}>补充</Button>
                            </Inline>
                          </Stack>
                        ) : null}
                      </Stack>
                    </CardContent>
                  </Card>
                ))}
                {creating ? (
                  <Card>
                    <CardContent>
                      <Stack gap="s">
                        <Input size="sm" placeholder="想持续关注什么？例如：孩子说看黑板有点模糊" value={newTitle} onChange={(event) => setNewTitle(event.target.value)} />
                        <Textarea rows={2} placeholder="补充描述（可选）" value={newDescription} onChange={(event) => setNewDescription(event.target.value)} />
                        <Inline gap="s">
                          <Button size="sm" disabled={busy || newTitle.trim().length === 0} onClick={() => act(async () => {
                            await api("/loop/concerns", { method: "POST", body: JSON.stringify({ title: newTitle.trim(), description: newDescription.trim() || null, origin: "parent" }) });
                            setNewTitle(""); setNewDescription(""); setCreating(false);
                          })}>确认创建</Button>
                          <Button size="sm" variant="secondary" onClick={() => setCreating(false)}>取消</Button>
                        </Inline>
                      </Stack>
                    </CardContent>
                  </Card>
                ) : (
                  <Button size="sm" variant="secondary" onClick={() => setCreating(true)}>+ 创建关注事项</Button>
                )}
              </Stack>
            </section>

            <section className="eyeye-section">
              <Text as="h2" variant="heading-xs" weight="semibold">最近变化</Text>
              <Stack gap="xs">
                {overview.changes.length === 0 ? (
                  <Text as="p" variant="text-s" tone="tertiary">暂无可报告的变化。</Text>
                ) : overview.changes.map((change) => (
                  <Text as="p" variant="text-s" key={change}>• {change}</Text>
                ))}
              </Stack>
            </section>
          </>
        )}
      </div>
    </section>
  );
}

/* ------------------------------------------------------------ 医生工作台 */

interface QueueItem {
  id: number; concern_id: number | null; created_at: string; status: string;
  concern_title: string | null; child_name: string; event_type: string;
}
interface PackageSummary {
  period: { start_date: string; end_date: string };
  coverage: { covered_min: number; covered_days: number; coverage_rate: number; note: string };
  concern: { title: string; description: string | null } | null;
  behavior: {
    avg_daily_screen_min: number | null; longest_session_min: number | null;
    blinks_per_min: number | null; avg_distance_cm: number | null; break_count: number | null;
  };
  outdoor_min: number;
  outdoor_source: string | null;
  confirmed_events: { kind: string; summary: string; observed_days: number }[];
  check_prompts: { rule: string; message: string }[];
  feelings: { felt_at: string; feeling: string }[];
  autonomy: Record<string, number>;
  medical_records: { record_date: string; source: string; data: Record<string, string> }[];
}
interface PackageDetail { id: number; created_at: string; status: string; concern_title: string | null; summary: PackageSummary }

export function DoctorWorkbenchPage() {
  const [queue, setQueue] = useState<QueueItem[]>([]);
  const [hospitalNote, setHospitalNote] = useState("");
  const [selected, setSelected] = useState<PackageDetail | null>(null);
  const [stage, setStage] = useState<"prevention" | "risk_watch" | "myopia_control">("prevention");
  const [record, setRecord] = useState("");
  const [parentActions, setParentActions] = useState("");
  const [childActions, setChildActions] = useState("");
  const [reviewDays, setReviewDays] = useState("90");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [submitted, setSubmitted] = useState(false);

  const reload = useCallback(async () => {
    try {
      const data = await api<{ queue: QueueItem[]; hospital_note: string }>("/loop/doctor/queue");
      setQueue(data.queue);
      setHospitalNote(data.hospital_note);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "读取失败");
    }
  }, []);

  useEffect(() => { void reload(); }, [reload]);

  const open = async (id: number) => {
    setSubmitted(false);
    setSelected(await api<PackageDetail>(`/loop/visit-packages/${id}`));
  };

  const submitPlan = async () => {
    if (!selected) return;
    setBusy(true);
    try {
      await api("/loop/doctor/plans", {
        method: "POST",
        body: JSON.stringify({
          package_id: selected.id,
          stage,
          doctor_record: record.trim(),
          parent_actions: parentActions.split("\n").map((line) => line.trim()).filter(Boolean),
          child_actions: childActions.split("\n").map((line) => line.trim()).filter(Boolean),
          review_in_days: reviewDays ? Number(reviewDays) : null,
        }),
      });
      setSubmitted(true);
      setSelected(null);
      setRecord(""); setParentActions(""); setChildActions("");
      await reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "提交失败");
    } finally { setBusy(false); }
  };

  const summary = selected?.summary;

  return (
    <section className="eyeye-page">
      <PageHeader
        title="医生工作台"
        description="按临床事件进入：先读一分钟事实摘要，再录一次管理计划，系统分三层回流。"
        badge="医生端"
        actions={<Badge size="sm" tone="neutral">病历数据：演示适配器</Badge>}
      />
      <div className="eyeye-page__body">
        {error ? <Alert severity="error" title="出错了">{error}</Alert> : null}
        {submitted ? <Alert severity="success" title="计划已下发">同一份计划已生成医生记录、家长执行事项与儿童适龄行动，并回流到家庭端。</Alert> : null}
        <Alert severity="info" title="数据接入边界">{hospitalNote}</Alert>

        <section className="eyeye-section">
          <div className="eyeye-section__heading">
            <div>
              <Text as="h2" variant="heading-xs" weight="semibold">临床事件队列</Text>
              <Text as="p" variant="text-s" tone="secondary">当前原型只有「家长发来的就诊资料包」一类事件。</Text>
            </div>
            <Badge size="sm" tone={queue.some((item) => item.status === "ready") ? "notice" : "positive"}>
              {queue.filter((item) => item.status === "ready").length} 项待处理
            </Badge>
          </div>
          {queue.length === 0 ? (
            <Alert severity="info" title="队列为空">家长端生成就诊资料包后会出现在这里。</Alert>
          ) : (
            <Stack gap="s">
              {queue.map((item) => (
                <Card key={item.id}>
                  <CardContent>
                    <Inline gap="m" align="center">
                      <Badge size="sm" tone={item.status === "ready" ? "notice" : "positive"}>{item.status === "ready" ? "待回复" : "已回复"}</Badge>
                      <Text as="span" variant="text-s" weight="semibold">{item.child_name}</Text>
                      <Text as="span" variant="text-s" tone="secondary">{item.event_type} · {item.concern_title ?? "无关联关注事项"}</Text>
                      <Text as="span" variant="text-xs" tone="tertiary">{item.created_at.slice(0, 10)}</Text>
                      <Button size="sm" variant="secondary" onClick={() => void open(item.id)}>查看摘要</Button>
                    </Inline>
                  </CardContent>
                </Card>
              ))}
            </Stack>
          )}
        </section>

        {selected && summary ? (
          <>
            <section className="eyeye-section">
              <div className="eyeye-section__heading">
                <div>
                  <Text as="h2" variant="heading-xs" weight="semibold">一分钟事实摘要 · 资料包 #{selected.id}</Text>
                  <Text as="p" variant="text-s" tone="secondary">
                    {summary.period.start_date} 至 {summary.period.end_date} · 只呈现事实、来源与覆盖，不含任何系统判断。
                  </Text>
                </div>
              </div>
              {summary.concern ? (
                <Alert severity="info" title={`家长主诉：${summary.concern.title}`}>{summary.concern.description}</Alert>
              ) : null}
              <AutoGrid min="compact" gap="m">
                <Metric label="有效观察" value={summary.coverage.covered_days} unit="天" />
                <Metric label="观察覆盖率" value={Math.round(summary.coverage.coverage_rate * 100)} unit="%" />
                <Metric label="日均屏幕时长" value={summary.behavior.avg_daily_screen_min ?? "—"} unit="分钟" />
                <Metric label="平均视距（估算）" value={summary.behavior.avg_distance_cm ?? "—"} unit="cm" />
                <Metric label="眨眼频率" value={summary.behavior.blinks_per_min ?? "—"} unit="次/分" />
                <Metric label="主动离屏休息" value={summary.behavior.break_count ?? "—"} unit="次" />
                <Metric label="户外时长" value={summary.outdoor_min} unit="分钟" />
                <Metric label="自主完成行动" value={summary.autonomy.self ?? 0} unit="次" />
              </AutoGrid>
              <Text as="p" variant="text-xs" tone="tertiary">
                {summary.coverage.note}{summary.outdoor_source ? ` 户外数据来源：${summary.outdoor_source}。` : ""}
              </Text>

              <AutoGrid min="comfortable" gap="m">
                <Card>
                  <CardHeader><Text as="h3" variant="heading-xs" weight="semibold">家长确认的观察记录</Text></CardHeader>
                  <CardContent>
                    <Stack gap="xs">
                      {summary.confirmed_events.length === 0 ? <Text variant="text-s" tone="tertiary">无</Text> :
                        summary.confirmed_events.map((event) => (
                          <Text as="p" variant="text-s" key={event.summary}>• {event.summary}（{event.observed_days} 个观察日）</Text>
                        ))}
                      {summary.check_prompts.map((prompt) => (
                        <Text as="p" variant="text-xs" tone="tertiary" key={prompt.rule}>规则 {prompt.rule} 已触发标准化检查提示。</Text>
                      ))}
                    </Stack>
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader>
                    <Inline gap="s" align="center">
                      <Text as="h3" variant="heading-xs" weight="semibold">检查记录</Text>
                      <Badge size="sm" tone="neutral">医院接口待接入 · 演示数据</Badge>
                    </Inline>
                  </CardHeader>
                  <CardContent>
                    <Stack gap="s">
                      {summary.medical_records.map((record_) => (
                        <div key={record_.record_date}>
                          <Text as="p" variant="text-s" weight="semibold">{record_.record_date} · {record_.data.hospital ?? record_.source}</Text>
                          <Text as="p" variant="text-s" tone="secondary">
                            视力 {record_.data.va_right}/{record_.data.va_left} · 等效球镜 {record_.data.se_right}/{record_.data.se_left} · 眼轴 {record_.data.axial_right}/{record_.data.axial_left}
                          </Text>
                          <Text as="p" variant="text-xs" tone="tertiary">{record_.data.note}</Text>
                        </div>
                      ))}
                    </Stack>
                  </CardContent>
                </Card>
              </AutoGrid>
              {summary.feelings.length > 0 ? (
                <Text as="p" variant="text-s" tone="secondary">
                  孩子近期感受表达：{summary.feelings.map((feeling) => `${feeling.felt_at} ${feeling.feeling}`).join("；")}
                </Text>
              ) : null}
            </section>

            <section className="eyeye-section">
              <div className="eyeye-section__heading">
                <div>
                  <Text as="h2" variant="heading-xs" weight="semibold">录入管理计划（录一次 · 三层呈现）</Text>
                  <Text as="p" variant="text-s" tone="secondary">阶段由医生在此确认；提交后家长与儿童分别收到各自的版本。</Text>
                </div>
              </div>
              <Stack gap="m">
                <Inline gap="m" align="center">
                  <Text as="span" variant="text-s" weight="semibold">确认阶段</Text>
                  <SegmentedControl
                    options={[
                      { value: "prevention", label: "常规预防" },
                      { value: "risk_watch", label: "风险观察" },
                      { value: "myopia_control", label: "近视控制" },
                    ]}
                    value={stage}
                    onChange={setStage}
                    size="sm"
                    label="确认阶段"
                  />
                </Inline>
                <Textarea rows={3} label="医生专业记录（保留原文）" placeholder="临床判断与依据…" value={record} onChange={(event) => setRecord(event.target.value)} />
                <AutoGrid min="comfortable" gap="m">
                  <Textarea rows={3} label="家长执行事项（每行一条）" placeholder={"保证每天户外时间\n两周后补充观察记录"} value={parentActions} onChange={(event) => setParentActions(event.target.value)} />
                  <Textarea rows={3} label="儿童适龄行动（每行一条）" placeholder={"每天出门玩 1 小时\n写作业时记得休息眼睛"} value={childActions} onChange={(event) => setChildActions(event.target.value)} />
                </AutoGrid>
                <Inline gap="m" align="center">
                  <Text as="span" variant="text-s">建议复查间隔（天）</Text>
                  <Input size="sm" type="number" value={reviewDays} onChange={(event) => setReviewDays(event.target.value)} />
                  <Button disabled={busy || record.trim().length === 0} onClick={() => void submitPlan()}>提交并下发</Button>
                </Inline>
              </Stack>
            </section>
          </>
        ) : null}
      </div>
    </section>
  );
}

/* ------------------------------------------------------------ 儿童今日 */

interface ChildToday {
  screen_min_today: number;
  break_count_today: number;
  stage_label: string;
  has_doctor_plan: boolean;
  actions: { id: string; text: string; origin: "doctor" | "family" | "default"; done: boolean }[];
  feelings_today: string[];
}

const ACTION_ORIGIN: Record<string, { label: string; tone: "info" | "notice" } | null> = {
  doctor: { label: "医生的任务", tone: "notice" },
  family: { label: "家庭计划", tone: "info" },
  default: null,
};

const FEELINGS: { value: string; label: string; icon: string }[] = [
  { value: "fine", label: "眼睛舒服", icon: "sun" },
  { value: "tired", label: "眼睛累", icon: "moon" },
  { value: "dry", label: "眼睛干", icon: "info" },
  { value: "blurry", label: "看不清", icon: "eye-slash" },
  { value: "itchy", label: "眼睛痒", icon: "warning" },
];

export function ChildTodayPage() {
  const [today, setToday] = useState<ChildToday | null>(null);
  const [cheer, setCheer] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyActionId, setBusyActionId] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      setToday(await api<ChildToday>("/loop/child/today"));
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "读取失败");
    }
  }, []);

  useEffect(() => { void reload(); }, [reload]);

  const complete = async (action: ChildToday["actions"][number]) => {
    setBusyActionId(action.id);
    try {
      await api("/loop/child/actions/complete", { method: "POST", body: JSON.stringify({ action_id: action.id, autonomy: "self" }) });
      setCheer(`真棒！「${action.text}」完成啦，是你自己想到要做的！`);
      await reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "记录失败");
    } finally {
      setBusyActionId(null);
    }
  };

  const express = async (feeling: string) => {
    const result = await api<{ label: string }>("/loop/feelings", { method: "POST", body: JSON.stringify({ feeling }) });
    setCheer(`收到！「${result.label}」已经告诉爸爸妈妈了。`);
    await reload();
  };

  return (
    <section className="eyeye-page eyeye-parent-page">
      <PageHeader
        title="我的今天"
        description="看看今天用了多久眼睛，做几件对眼睛好的小事。"
        badge="儿童端"
        actions={today?.has_doctor_plan ? <Badge size="sm" tone="positive">医生给了新任务</Badge> : undefined}
      />
      <div className="eyeye-page__body">
        {error ? <Alert severity="error" title="出错了">{error}</Alert> : null}
        {cheer ? <Alert severity="success" title={cheer}>做完的事都会记下来，医生和爸爸妈妈都能看到你的努力。</Alert> : null}
        {!today ? <Text tone="tertiary">正在准备…</Text> : (
          <>
            <AutoGrid min="compact" gap="m">
              <Metric label="今天用眼" value={today.screen_min_today} unit="分钟" />
              <Metric label="主动休息" value={today.break_count_today} unit="次" />
              <Metric label="现在的阶段" value={today.stage_label} />
            </AutoGrid>

            <section className="eyeye-section">
              <div className="eyeye-section__heading">
                <div>
                  <Text as="h2" variant="heading-xs" weight="semibold">今天可以做的事</Text>
                  <Text as="p" variant="text-s" tone="secondary">
                    {today.has_doctor_plan ? "这些是医生帮你定的小任务，做不做你说了算。" : "想做哪个都行，不做也不会怎么样。"}
                  </Text>
                </div>
              </div>
              <Stack gap="s">
                {today.actions.map((action) => (
                  <Card key={action.id}>
                    <CardContent>
                      <Inline gap="m" align="center">
                        <Icon name={action.done ? "check-circle" : "plus-circle"} size="m" />
                        <Text as="span" variant="text-m" weight={action.done ? "regular" : "semibold"}>
                          {action.text}
                        </Text>
                        {ACTION_ORIGIN[action.origin] ? (
                          <Badge size="sm" tone={ACTION_ORIGIN[action.origin]!.tone}>
                            {ACTION_ORIGIN[action.origin]!.label}
                          </Badge>
                        ) : null}
                        {action.done ? (
                          <Badge size="sm" tone="positive">今天完成了</Badge>
                        ) : (
                          <Button size="sm" disabled={busyActionId !== null} onClick={() => void complete(action)}>我做到了</Button>
                        )}
                      </Inline>
                    </CardContent>
                  </Card>
                ))}
              </Stack>
            </section>

            <section className="eyeye-section">
              <div className="eyeye-section__heading">
                <div>
                  <Text as="h2" variant="heading-xs" weight="semibold">眼睛现在感觉怎么样？</Text>
                  <Text as="p" variant="text-s" tone="secondary">点一下告诉我们，不舒服会转告爸爸妈妈。</Text>
                </div>
              </div>
              <Inline gap="s">
                {FEELINGS.map((feeling) => (
                  <Button key={feeling.value} size="sm" variant="secondary" onClick={() => void express(feeling.value)}>
                    {feeling.label}
                  </Button>
                ))}
              </Inline>
              {today.feelings_today.length > 0 ? (
                <Text as="p" variant="text-s" tone="tertiary">今天已经表达过：{today.feelings_today.join("、")}</Text>
              ) : null}
            </section>
          </>
        )}
      </div>
    </section>
  );
}
