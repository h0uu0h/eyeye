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
  Dialog,
  Disclosure,
  Icon,
  Inline,
  Input,
  Metric,
  Pagination,
  SegmentedControl,
  Stack,
  Text,
  Textarea,
} from "@airjelly/react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import { api, apiForChild } from "./childScope";
import type { ChildProfile } from "./FamilyPages";
import { loadDoctorCollection } from "./doctorData";
import { LabeledSelect } from "./PrototypeFields";
import { CreateConcernDialog, EventReviewDialog, ObservationInboxDialog, PromptReviewDialog } from "./ConcernWorkflow";
import { CONCERN_STATUS, consultConcernRoute, type Concern, type CandidateEvent } from "./concernTypes";
import { DoctorSchedule } from "./DoctorSchedule";
import { CARE_STAGES, CareStageHero, type CareStage } from "./CareStage";

function PageToolbar({ actions }: { actions?: ReactNode }) {
  if (!actions) return null;
  return <div className="eyeye-page__toolbar">{actions}</div>;
}

/* ------------------------------------------------------------------ types */

interface Stage extends CareStage { label: string }
interface Coverage { covered_min: number; covered_days: number; coverage_rate: number; sufficient: boolean }
interface Todo {
  type: string; id: number; title: string;
  // candidate_event
  kind?: string; observed_days?: number; window_start?: string; window_end?: string; summary?: string;
  // check_prompt
  message?: string; rule_id?: string;
  // review_due
  review_at?: string;
}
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
  todo_total: number;
  concerns: Concern[];
  changes: string[];
  family_plan: { total: number; completed_this_week: number };
  plan: PlanView | null;
}
interface FamilyPlanItem {
  id: number; title: string; cadence: "daily" | "weekend";
  cadence_label: string; completed_this_week: number;
}
interface PaginationMeta {
  page: number;
  page_size: number;
  total: number;
  total_pages: number;
}

/* ------------------------------------------------------------ 家长首页 */

// 家庭行动的增删、频率与完成进度都收在这个弹层里，首页只留一行状态。
function FamilyPlanDialog({ title, onClose }: { title: string; onClose: () => void }) {
  const [items, setItems] = useState<FamilyPlanItem[]>([]);
  const [pagination, setPagination] = useState<PaginationMeta | null>(null);
  const [page, setPage] = useState(1);
  const [planTitle, setPlanTitle] = useState("");
  const [planCadence, setPlanCadence] = useState<"daily" | "weekend">("daily");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    try {
      const data = await api<{ items: FamilyPlanItem[]; pagination: PaginationMeta }>(`/loop/family-plan?page=${page}&page_size=6`);
      setItems(data.items);
      setPagination(data.pagination);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "读取失败");
    }
  }, [page]);
  useEffect(() => { void reload(); }, [reload]);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try { await fn(); await reload(); } catch (cause) {
      setError(cause instanceof Error ? cause.message : "操作失败");
    } finally { setBusy(false); }
  };

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }} size="md" title={title}>
      <Stack gap="m">
        {error ? <Alert severity="error" title="出错了">{error}</Alert> : null}
        {items.length === 0 ? <Text as="p" variant="text-s" tone="tertiary">和孩子商量一个能做到的小行动，再安排适合的频率。</Text> : null}
        <div className="eyeye-habit-list">
          {items.map((item) => {
            const slots = item.cadence === "daily" ? 7 : 2;
            const filled = Math.min(item.completed_this_week, slots);
            return (
              <div className="eyeye-habit-row" key={item.id}>
                <div className="eyeye-habit-row__info">
                  <Text as="span" variant="text-s" weight="semibold">{item.title}</Text>
                  <span className="eyeye-habit-row__meta">
                    <span className="eyeye-habit-cadence">{item.cadence_label}</span>
                    <span className="eyeye-habit-dots" role="img" aria-label={`本周完成 ${item.completed_this_week} 次`}>
                      {Array.from({ length: slots }, (_, index) => <i key={index} data-filled={index < filled || undefined} />)}
                    </span>
                    <Text as="span" variant="text-xs" tone="tertiary">本周 {item.completed_this_week} 次</Text>
                  </span>
                </div>
                <Button size="sm" variant="quiet" disabled={busy} onClick={() => void act(() => api(`/loop/family-plan/${item.id}/archive`, { method: "POST" }))}>
                  停用
                </Button>
              </div>
            );
          })}
        </div>
        {pagination && pagination.total_pages > 1 ? (
          <Pagination page={pagination.page} count={pagination.total_pages} onPageChange={setPage} size="sm" label="家庭行动计划分页" />
        ) : null}
        <div className="eyeye-habit-composer">
          <Input size="sm" placeholder="添加家庭行动" value={planTitle} onChange={(event) => setPlanTitle(event.target.value)} />
          <SegmentedControl
            size="sm"
            label="频率"
            options={[{ value: "daily", label: "每天" }, { value: "weekend", label: "周末" }]}
            value={planCadence}
            onChange={setPlanCadence}
          />
          <Button size="sm" disabled={busy || planTitle.trim().length === 0} onClick={() => void act(async () => {
            await api("/loop/family-plan", { method: "POST", body: JSON.stringify({ title: planTitle.trim(), cadence: planCadence }) });
            setPlanTitle("");
          })}>添加</Button>
        </div>
      </Stack>
    </Dialog>
  );
}

export function ParentHomePage() {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [creating, setCreating] = useState(false);
  const [sourceEvent, setSourceEvent] = useState<CandidateEvent | undefined>();
  const [modal, setModal] = useState<{ type: "inbox" | "event" | "prompt"; id?: number } | null>(null);
  const [familyOpen, setFamilyOpen] = useState(false);
  const [concerns, setConcerns] = useState<Concern[]>([]);
  const [concernPage, setConcernPage] = useState(1);
  const [concernPagination, setConcernPagination] = useState<PaginationMeta | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    try {
      // overview 会先跑规则评估，关注事项必须等它完成再取
      const o = await api<Overview>("/loop/overview");
      const c = await api<{ concerns: Concern[]; pagination: PaginationMeta }>(`/loop/concerns?page=${concernPage}&page_size=4`);
      setOverview(o);
      setConcerns(c.concerns);
      setConcernPagination(c.pagination);
      setError(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "读取失败");
    }
  }, [concernPage]);

  useEffect(() => {
    const refresh = () => { void reload(); };
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [reload]);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try { await fn(); await reload(); } catch (cause) {
      setError(cause instanceof Error ? cause.message : "操作失败");
    } finally { setBusy(false); }
  };

  const stageConfig = CARE_STAGES[overview?.stage.value ?? "prevention"];
  const focusStageAction = () => {
    if (overview?.stage.value === "risk_watch") { setSourceEvent(undefined); setCreating(true); return; }
    if (overview?.stage.value === "prevention") { setFamilyOpen(true); return; }
    // myopia_control：计划已在页头呈现，主动作转向复查与医生沟通
    window.location.hash = "/consult";
  };
  // 每种待办的处理方式是确定的（类型是有限枚举），所以文案与动作直接写在行内，
  // 不让家长点进弹窗才知道要做什么。统计口径（基线倍数等）留在「看数据依据」详情里。
  const decideEvent = (id: number, decision: "confirmed" | "dismissed") =>
    act(() => api(`/loop/candidate-events/${id}/decision`, { method: "POST", body: JSON.stringify({ decision }) }));
  const formatDay = (iso?: string) => iso ? `${Number(iso.slice(5, 7))} 月 ${Number(iso.slice(8, 10))} 日` : "";
  const renderTodo = (todo: Todo) => {
    if (todo.type === "candidate_event") {
      const known = todo.kind === "frequent_blink";
      return (
        <article className="eyeye-todo" key={`${todo.type}:${todo.id}`}>
          <Text as="h3" variant="text-m" weight="semibold">{known ? "机器人注意到：孩子最近眨眼比平时频繁" : "有一条观察记录等你确认"}</Text>
          <Text as="p" variant="text-s" tone="secondary">
            {known
              ? `${formatDay(todo.window_start)}到${formatDay(todo.window_end)}之间，有 ${todo.observed_days} 天的眨眼频率明显高于孩子自己的日常水平。和你平时看到的情况一致吗？`
              : todo.summary}
          </Text>
          <div className="eyeye-todo__actions">
            <Button size="sm" disabled={busy} onClick={() => void decideEvent(todo.id, "confirmed")}>是，确实这样</Button>
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => void decideEvent(todo.id, "dismissed")}>不像，识别有误</Button>
            <Button size="sm" variant="quiet" onClick={() => setModal({ type: "event", id: todo.id })}>看数据依据</Button>
          </div>
        </article>
      );
    }
    if (todo.type === "check_prompt") {
      return (
        <article className="eyeye-todo" key={`${todo.type}:${todo.id}`}>
          <Text as="h3" variant="text-m" weight="semibold">按预设规则，建议安排一次专业检查</Text>
          <Text as="p" variant="text-s" tone="secondary">{todo.message ?? todo.title}</Text>
          <div className="eyeye-todo__actions">
            <Button size="sm" disabled={busy} onClick={() => { window.location.hash = consultConcernRoute(undefined, todo.id); }}>去准备就诊资料</Button>
            <Button size="sm" variant="quiet" onClick={() => setModal({ type: "prompt", id: todo.id })}>看触发依据</Button>
          </div>
        </article>
      );
    }
    return (
      <article className="eyeye-todo" key={`${todo.type}:${todo.id}`}>
        <Text as="h3" variant="text-m" weight="semibold">复查时间到了</Text>
        <Text as="p" variant="text-s" tone="secondary">医生建议的复查时间是 {todo.review_at ?? "本周"}，可以开始整理这段时间的记录了。</Text>
        <div className="eyeye-todo__actions">
          <Button size="sm" onClick={() => { window.location.hash = "/consult"; }}>安排复查</Button>
        </div>
      </article>
    );
  };
  const todoSection = overview && overview.todos.length > 0 ? (
    <section className="eyeye-doc-section eyeye-doc-section--todos">
      <h2 className="eyeye-doc-label">需要你处理</h2>
      {overview.todos.map(renderTodo)}
      {overview.todo_total > overview.todos.length ? <Button size="sm" variant="quiet" onClick={() => setModal({ type: "inbox" })}>还有 {overview.todo_total - overview.todos.length} 项，查看全部 →</Button> : null}
    </section>
  ) : null;
  const concernSection = (
    <section className="eyeye-doc-section" id="concerns">
      <h2 className="eyeye-doc-label">{stageConfig.concernTitle}</h2>
      {concerns.length === 0 ? <Text as="p" variant="text-s" tone="tertiary">从一个具体问题开始，之后在详情中持续跟进。</Text> : <div className="eyeye-thread-list">{concerns.map(concern => {
        const status = CONCERN_STATUS[concern.status];
        return (
        <button key={concern.id} type="button" className="eyeye-thread" data-tone={status?.tone ?? "neutral"} onClick={() => { window.location.hash = `/concerns/${concern.id}`; }}>
          <i aria-hidden="true" />
          <span className="eyeye-thread__main">
            <strong>{concern.title}</strong>
            <small>{status?.label ?? concern.status} · {concern.observation_enabled ? "机器人辅助观察" : "家长记录"}{concern.description ? ` — ${concern.description}` : ""}</small>
          </span>
          <span className="eyeye-thread__go" aria-hidden="true">→</span>
        </button>
        );
      })}</div>}
      {concernPagination && concernPagination.total_pages > 1 ? <Pagination page={concernPagination.page} count={concernPagination.total_pages} onPageChange={setConcernPage} size="sm" label="关注事项分页" /> : null}
      <button type="button" className="eyeye-doc-add" onClick={() => { setSourceEvent(undefined); setCreating(true); }}>＋ 记录一个新的关注</button>
    </section>
  );
  // 首页只报状态，不放管理界面；增删、频率与逐项进度都在弹层里。
  const familyPlan = overview?.family_plan;
  const familySection = (
    <section className="eyeye-doc-section" id="family-actions">
      <h2 className="eyeye-doc-label">{stageConfig.familyTitle}</h2>
      {familyPlan && familyPlan.total > 0 ? (
        <p className="eyeye-obs-lead">
          进行中 <strong>{familyPlan.total} 项</strong>，本周完成 <strong>{familyPlan.completed_this_week} 次</strong>。
        </p>
      ) : (
        <Text as="p" variant="text-s" tone="tertiary">和孩子商量一个能做到的小行动，再安排适合的频率。</Text>
      )}
      <Button size="sm" variant="quiet" onClick={() => setFamilyOpen(true)}>
        {familyPlan && familyPlan.total > 0 ? "查看与调整行动 →" : "安排第一个行动 →"}
      </Button>
    </section>
  );
  // 医生计划本身已提升到页头呈现，这里只兜底"防控阶段但读不到计划"的情况
  const doctorSection = overview?.plan ? null : overview?.stage.value === "myopia_control" ? (
    <section className="eyeye-doc-section" id="doctor-plan">
      <h2 className="eyeye-doc-label">当前防控计划</h2>
      <Text variant="text-s" tone="secondary">还没有可读取的医生计划，请在咨询中确认本次方案。</Text>
      <Button size="sm" variant="secondary" onClick={() => { window.location.hash = "/consult"; }}>联系医生</Button>
    </section>
  ) : null;

  return (
    <section className="eyeye-page eyeye-parent-page">
      <PageToolbar
        actions={overview ? (
          <Badge size="s" tone={stageConfig.tone}>
            {stageConfig.label}{overview.stage.set_by ? "" : " · 待确认"}
          </Badge>
        ) : undefined}
      />
      <div className="eyeye-page__body">
        {error ? <Alert severity="error" title="暂时无法读取">{error}<Button size="sm" variant="secondary" onClick={() => void reload()}>重新加载</Button></Alert> : null}
        {!overview ? (!error ? <Text tone="tertiary">正在读取…</Text> : null) : (
          <>
            <CareStageHero stage={overview.stage} plan={overview.plan} onPrimary={focusStageAction} />

            <div className="eyeye-dashboard" data-stage={overview.stage.value}>
              <div className="eyeye-dashboard__main">
                {todoSection}
                {overview.stage.value === "prevention" ? familySection : null}
                {overview.stage.value === "risk_watch" ? <>{concernSection}{doctorSection}</> : null}
                {overview.stage.value === "myopia_control" ? <>{doctorSection}{concernSection}</> : null}
              </div>
              <div className="eyeye-dashboard__rail">
                <section className="eyeye-doc-section">
                  <h2 className="eyeye-doc-label">本周观察</h2>
                  <p className="eyeye-obs-lead">
                    近 7 天有效观察 <strong>{overview.coverage.covered_days} 天</strong>、共约 <strong>{Math.round(overview.coverage.covered_min / 60)} 小时</strong>，覆盖了桌面用眼时段的 <strong>{Math.round(overview.coverage.coverage_rate * 100)}%</strong>。
                  </p>
                  <div className="eyeye-obs-bar" role="img" aria-label={`覆盖桌面用眼时段的 ${Math.round(overview.coverage.coverage_rate * 100)}%`}>
                    <i style={{ width: `${Math.min(100, Math.round(overview.coverage.coverage_rate * 100))}%` }} />
                  </div>
                  <Text as="p" variant="text-s" tone="secondary">{overview.conclusion}</Text>
                  {overview.changes.length > 0 ? (
                    <Text as="p" variant="text-s" tone="secondary">{overview.changes.join("")}</Text>
                  ) : null}
                  <Button size="sm" variant="quiet" onClick={() => { window.location.hash = "/parent"; }}>{stageConfig.archiveTitle} →</Button>
                </section>
                {overview.stage.value === "prevention"
                  ? <>
                      <Disclosure label="日常观察与担心" variant="quiet">{concernSection}</Disclosure>
                      {doctorSection}
                    </>
                  : familySection}
              </div>
            </div>
          </>
        )}
      </div>
      {familyOpen ? <FamilyPlanDialog title={stageConfig.familyTitle} onClose={() => { setFamilyOpen(false); void reload(); }} /> : null}
      {creating ? <CreateConcernDialog sourceEvent={sourceEvent} onClose={() => setCreating(false)} onSaved={id => { setCreating(false); window.location.hash = `/concerns/${id}`; }} /> : null}
      {modal?.type === "inbox" ? <ObservationInboxDialog reviewAt={overview?.plan?.review_at} onClose={() => setModal(null)} onEvent={id => setModal({ type: "event", id })} onPrompt={id => setModal({ type: "prompt", id })} /> : null}
      {modal?.type === "event" ? <EventReviewDialog id={modal.id!} onClose={() => setModal(null)} onUpdated={() => void reload()} onCreate={event => { setModal(null); setSourceEvent(event); setCreating(true); }} /> : null}
      {modal?.type === "prompt" ? <PromptReviewDialog id={modal.id!} onClose={() => setModal(null)} onUpdated={() => void reload()} /> : null}
    </section>
  );
}

/* ------------------------------------------------------------ 医生工作台 */

interface QueueItem {
  id: number; concern_id: number | null; created_at: string; status: string;
  concern_title: string | null; child_name: string; event_type: string;
}
interface PackageSummary {
  consultation: { question: string; shared_sections: string[]; consent_confirmed: boolean } | null;
  period: { start_date: string; end_date: string };
  coverage: { covered_min: number; covered_days: number; coverage_rate: number; note: string; sufficient?: boolean; message?: string };
  concern: { title: string; description: string | null; parent_notes?: { happened_at: string; content: string }[] } | null;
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
interface PackageDetail { id: number; created_at: string; status: string; concern_title: string | null; summary: PackageSummary; doctor_plan?: { doctor_record: string; review_at: string | null } | null }

export function DoctorWorkbenchPage({ children }: { children: ChildProfile[] }) {
  const [queueStatus, setQueueStatus] = useState<"ready" | "replied">("ready");
  const [allQueue, setAllQueue] = useState<(QueueItem & { child_id: number })[]>([]);
  const [childFilter, setChildFilter] = useState("all");
  const openGeneration = useRef(0);
  useEffect(() => () => { openGeneration.current += 1; }, []);
  const [queueLoading, setQueueLoading] = useState(true);
  const [queueRevision, setQueueRevision] = useState(0);
  const [selected, setSelected] = useState<(PackageDetail & { child_id: number }) | null>(null);
  const [stage, setStage] = useState<"prevention" | "risk_watch" | "myopia_control">("prevention");
  const [record, setRecord] = useState("");
  const [parentActions, setParentActions] = useState("");
  const [childActions, setChildActions] = useState("");
  const [reviewDays, setReviewDays] = useState("90");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [queuePage, setQueuePage] = useState(1);
  const childQueue = allQueue.filter(item => childFilter === "all" || item.child_id === Number(childFilter));
  const filteredQueue = childQueue.filter(item => queueStatus === "ready" ? item.status === "ready" : item.status !== "ready");
  const filteredPendingTotal = childQueue.filter(item => item.status === "ready").length;
  const repliedTotal = childQueue.length - filteredPendingTotal;
  const queuePageCount = Math.max(1, Math.ceil(filteredQueue.length / 5));
  const currentQueuePage = Math.min(queuePage, queuePageCount);
  const queue = filteredQueue.slice((currentQueuePage - 1) * 5, currentQueuePage * 5);

  useEffect(() => {
    const refresh = () => setQueueRevision(value => value + 1);
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setQueueLoading(true);
    loadDoctorCollection<QueueItem>(children, "/loop/doctor/queue", "queue", controller.signal)
      .then(items => {
        if (controller.signal.aborted) return;
        setAllQueue(items.sort((a, b) => Number(b.status === "ready") - Number(a.status === "ready") || Date.parse(b.created_at) - Date.parse(a.created_at) || b.id - a.id));
        setError(null);
      }).catch(cause => {
        if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "临床事件读取失败");
      }).finally(() => { if (!controller.signal.aborted) setQueueLoading(false); });
    return () => controller.abort();
  }, [children, queueRevision]);

  const open = async (id: number, childId: number) => {
    const generation = ++openGeneration.current;
    setBusy(true);
    try {
      setSubmitted(false);
      const detail = await apiForChild<PackageDetail>(childId, `/loop/visit-packages/${id}`);
      if (generation !== openGeneration.current) return;
      setSelected({ ...detail, child_id: childId });
      setRecord(""); setParentActions(""); setChildActions(""); setReviewDays("90"); setStage("prevention"); setError(null);
    } catch (cause) { if (generation === openGeneration.current) setError(cause instanceof Error ? cause.message : "摘要读取失败"); }
    finally { if (generation === openGeneration.current) setBusy(false); }
  };

  const openChild = (childId: number) => {
    openGeneration.current += 1; setBusy(false);
    setChildFilter(String(childId)); setQueuePage(1); setSelected(null); setSubmitted(false); setQueueStatus("ready");
  };

  const submitPlan = async () => {
    if (!selected) return;
    setBusy(true);
    try {
      await apiForChild(selected.child_id, "/loop/doctor/plans", {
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
      window.dispatchEvent(new Event("eyeye-plan-updated"));
      setSubmitted(true);
      setSelected(null);
      setRecord(""); setParentActions(""); setChildActions("");
      setQueueRevision(value => value + 1);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "提交失败");
    } finally { setBusy(false); }
  };

  const summary = selected?.summary;

  return (
    <section className="eyeye-page">
      <PageToolbar actions={<Badge size="s" tone="neutral">演示数据</Badge>} />
      <div className="eyeye-page__body">
        {error ? <Alert severity="error" title="出错了">{error}<Button size="sm" variant="secondary" onClick={() => setQueueRevision(value => value + 1)}>重试</Button></Alert> : null}
        {submitted ? <Alert severity="success" title="计划已下发" /> : null}
        <div className="eyeye-workbench">
        <section className="eyeye-workbench__list" aria-label="临床待办">
          <div className="eyeye-section__heading">
            <Text as="h2" variant="heading-xs" weight="semibold">临床待办</Text>
            <Badge size="s" tone={filteredPendingTotal ? "notice" : "positive"}>{filteredPendingTotal} 项待处理</Badge>
          </div>
          <div className="eyeye-workbench__filters">
            <LabeledSelect label="查看孩子的临床事件" value={childFilter} options={[{ value: "all", label: "全部孩子" }, ...children.map(child => ({ value: String(child.id), label: child.nickname }))]} onChange={event => { setChildFilter(event.target.value); setQueuePage(1); }} />
            <SegmentedControl size="sm" options={[{ value: "ready", label: `待处理 · ${filteredPendingTotal}` }, { value: "replied", label: `已处理 · ${repliedTotal}` }]} value={queueStatus} onChange={value => { setQueueStatus(value); setQueuePage(1); }} label="临床事件状态" />
          </div>
          {queueLoading ? <Text tone="tertiary">正在读取所有孩子的临床事件…</Text> : queue.length === 0 ? (
            <Text tone="tertiary">{queueStatus === "ready" ? "暂无待处理事件" : "暂无已处理记录"}</Text>
          ) : (
            <Stack gap="s">
              {queue.map((item) => (
                <button
                  key={`${item.child_id}-${item.id}`}
                  data-child-id={item.child_id}
                  type="button"
                  className={`eyeye-queue-item${selected?.id === item.id && selected.child_id === item.child_id ? " is-active" : ""}`}
                  aria-pressed={selected?.id === item.id && selected.child_id === item.child_id}
                  disabled={busy}
                  onClick={() => void open(item.id, item.child_id)}
                >
                  <div className="eyeye-queue-item__row">
                    <Text as="span" variant="text-s" weight="semibold">{item.child_name}</Text>
                    <Icon name="caret-right" size="s" />
                  </div>
                  <Text as="span" variant="text-s" tone="secondary">{item.concern_title ?? item.event_type}</Text>
                  <div className="eyeye-queue-item__row">
                    <Text as="span" variant="text-xs" tone="tertiary">{item.concern_title ? item.event_type : item.status === "ready" ? "待回复" : "已回复"}</Text>
                    <Text as="span" variant="text-xs" tone="tertiary">{item.created_at.slice(0, 10)}</Text>
                  </div>
                </button>
              ))}
              {queuePageCount > 1 ? (
                <Pagination
                  page={currentQueuePage}
                  count={queuePageCount}
                  onPageChange={setQueuePage}
                  size="sm"
                  label="临床事件队列分页"
                />
              ) : null}
            </Stack>
          )}
        </section>

        <div className="eyeye-workbench__main">
          <div hidden={selected !== null}>
            <DoctorSchedule children={children} refreshKey={queueRevision} onRefresh={() => setQueueRevision(value => value + 1)} onOpenPackage={(id, childId) => { if (!busy) void open(id, childId); }} onOpenChild={openChild} />
          </div>
        {selected && summary ? (
          <div className="eyeye-workbench__detail">
            <div><Button size="sm" variant="secondary" disabled={busy} onClick={() => { openGeneration.current += 1; setSelected(null); setError(null); }}><Icon name="arrow-left" size="s" />返回就诊日历</Button></div>
            <section className="eyeye-section">
              <div className="eyeye-section__heading">
                <div>
                  <Text as="h2" variant="heading-xs" weight="semibold">{children.find(child => child.id === selected.child_id)?.nickname} · 资料摘要</Text>
                  <Text as="p" variant="text-s" tone="secondary">
                    {summary.period.start_date} 至 {summary.period.end_date}
                  </Text>
                </div>
              </div>
              {summary.concern ? (
                <Alert severity="info" title={`家长主诉：${summary.concern.title}`}>
                  <Stack gap="s">
                    {summary.concern.description ? <Text variant="text-s">{summary.concern.description}</Text> : null}
                    {summary.concern.parent_notes?.length ? <>
                      <Text variant="text-s" weight="semibold">提交咨询时的家长补充</Text>
                      {summary.concern.parent_notes.map((note, index) => <Text key={index} variant="text-s">{note.happened_at.slice(0, 10)} · {note.content}</Text>)}
                    </> : null}
                  </Stack>
                </Alert>
              ) : null}
              {summary.consultation ? (
                <Alert severity="info" title="家长的异步咨询">
                  {summary.consultation.question}
                </Alert>
              ) : null}
              <AutoGrid min="compact" gap="m">
                <Metric label="有效观察" value={summary.coverage.covered_days} unit="天" />
                <Metric label="观察覆盖率" value={Math.round(summary.coverage.coverage_rate * 100)} unit="%" />
                <Metric label="日均屏幕时长" value={summary.behavior.avg_daily_screen_min ?? "—"} unit="分钟" />
                <Metric label="平均视距（估算）" value={summary.coverage.sufficient ? summary.behavior.avg_distance_cm ?? "—" : "—"} unit="cm" />
                <Metric label="眨眼频率" value={summary.coverage.sufficient ? summary.behavior.blinks_per_min ?? "—" : "—"} unit="次/分" />
                <Metric label="离屏休息" value={summary.coverage.sufficient ? summary.behavior.break_count ?? "—" : "—"} unit="次" />
                <Metric label="户外时长" value={summary.outdoor_min} unit="分钟" />
                <Metric label="自主完成行动" value={summary.autonomy.self ?? 0} unit="次" />
              </AutoGrid>
              <Text as="p" variant="text-s" tone="secondary">{summary.coverage.message ?? "这份资料包尚未校验统计质量，暂不展示摄像头统计；可重新生成资料包。"}</Text>
              {summary.consultation && !summary.consultation.shared_sections.includes("behavior") ? <Text as="p" variant="text-xs" tone="tertiary">未共享行为数据</Text> : null}
              {summary.outdoor_source ? <Text as="p" variant="text-xs" tone="tertiary">户外数据来源：{summary.outdoor_source}</Text> : null}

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
                        <Text as="p" variant="text-xs" tone="tertiary" key={prompt.rule}>检查提示 · {prompt.rule}</Text>
                      ))}
                    </Stack>
                  </CardContent>
                </Card>
                <Card>
                  <CardHeader>
                    <Inline gap="s" align="center">
                      <Text as="h3" variant="heading-xs" weight="semibold">检查记录</Text>
                      <Badge size="s" tone="neutral">演示数据</Badge>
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

            {selected.status === "ready" ? <section className="eyeye-section">
              <div className="eyeye-section__heading">
                <div>
                  <Text as="h2" variant="heading-xs" weight="semibold">管理计划</Text>
                </div>
              </div>
              <Stack gap="m">
                <Inline gap="m" align="center">
                  <Text as="span" variant="text-s" weight="semibold">确认阶段</Text>
                  <SegmentedControl
                    options={[
                      { value: "prevention", label: "常规预防" },
                      { value: "risk_watch", label: "风险观察" },
                      { value: "myopia_control", label: "近视防控" },
                    ]}
                    value={stage}
                    onChange={setStage}
                    size="sm"
                    label="确认阶段"
                  />
                </Inline>
                <Textarea rows={3} label="医生记录" placeholder="临床判断与依据" value={record} onChange={(event) => setRecord(event.target.value)} />
                <AutoGrid min="comfortable" gap="m">
                  <Textarea rows={3} label="家长事项" placeholder="每行一条" value={parentActions} onChange={(event) => setParentActions(event.target.value)} />
                  <Textarea rows={3} label="儿童行动" placeholder="每行一条" value={childActions} onChange={(event) => setChildActions(event.target.value)} />
                </AutoGrid>
                <Inline gap="m" align="center">
                  <Text as="span" variant="text-s">建议复查间隔（天）</Text>
                  <Input size="sm" type="number" value={reviewDays} onChange={(event) => setReviewDays(event.target.value)} />
                  <Button disabled={busy || record.trim().length === 0} onClick={() => void submitPlan()}>提交并下发</Button>
                </Inline>
              </Stack>
            </section> : <Alert severity="success" title="已回复 · 只读">{selected.doctor_plan?.doctor_record}{selected.doctor_plan?.review_at ? ` 建议复查日期：${selected.doctor_plan.review_at}` : ""}</Alert>}
          </div>
        ) : null}
        </div>
        </div>
      </div>
    </section>
  );
}

