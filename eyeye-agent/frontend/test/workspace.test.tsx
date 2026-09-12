import { afterEach, beforeEach, describe, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { LoomLocaleProvider, Pagination, ToastProvider } from "@airjelly/react";
import { ActivityBar, App } from "../src/App";
import { ChatWorkspace, ConversationSidebar } from "../src/ChatWorkspace";
import { ChildPartnerPage } from "../src/PartnerPage";
import { RecordReview } from "../src/RecordTools";
import { AppointmentPanel } from "../src/AppointmentPanel";
import { DoctorSchedule, dateKey, loadAppointments, type ScheduledAppointment } from "../src/DoctorSchedule";
import type { ChildProfile } from "../src/FamilyPages";
import { loadDoctorCollection } from "../src/doctorData";
import { scopedFetch, selectChild } from "../src/childScope";
import { DoctorWorkbenchPage, ParentHomePage } from "../src/LoopPages";
import { ConsultationPage, KnowledgeCenterPage, RecordsPage } from "../src/PrototypePages";
import { CARE_STAGES, CareStageContext, useCurrentCareStage, type CareStageValue } from "../src/CareStage";
import { CreateConcernDialog, EventReviewDialog, ConcernDetailPage } from "../src/ConcernWorkflow";
import { ToolBody } from "../src/tools";
import { MiniTrend } from "../src/UsageCharts";

GlobalRegistrator.register({ url: "http://localhost/" });
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;
const originalFetch = globalThis.fetch;

beforeEach(() => {
  window.localStorage.clear();
  selectChild(1);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

describe("prototype completion", () => {
  test("requests capture the child before a later selection change", async () => {
    const ids: string[] = [];
    globalThis.fetch = mock(async (_path: unknown, init?: RequestInit) => {
      ids.push(new Headers(init?.headers).get("X-EyeEye-Child")!);
      return Response.json({});
    }) as unknown as typeof fetch;
    const first = scopedFetch("/loop/records");
    selectChild(2);
    await scopedFetch("/loop/records");
    await first;
    expect(ids).toEqual(["1", "2"]);
  });

  test("partner acceptance starts action without logging completion", async () => {
    let state = "offered";
    const decisions: string[] = [];
    globalThis.fetch = mock(async (path: unknown, init?: RequestInit) => {
      if (String(path).endsWith("/decision")) {
        const decision = JSON.parse(String(init?.body)).decision;
        decisions.push(decision); state = decision === "accept" ? "active" : "completed";
        return Response.json({});
      }
      if (String(path).endsWith("/today")) return Response.json({ actions: [{ id: "family:1", text: "一起去窗边休息", done: state === "completed" }] });
      return Response.json({ server_now: new Date().toISOString(), session: { id: 3, action_id: "family:1", action_text: "一起去窗边休息", state, due_at: null, reminder: "watch" } });
    }) as unknown as typeof fetch;
    await render(<ChildPartnerPage />);
    await act(async () => Array.from(host.querySelectorAll("button")).find(button => button.textContent === "好，开始这项行动")!.click());
    expect(decisions).toEqual(["accept"]);
    expect(host.textContent).toContain("我做完了，记录完成");
    await act(async () => Array.from(host.querySelectorAll("button")).find(button => button.textContent === "我做完了，记录完成")!.click());
    expect(decisions).toEqual(["accept", "complete"]);
    expect(host.textContent).toContain("上一项行动已完成");
  });

  test("record review uses visible Loom labels and saves confirmed fields", async () => {
    let sent: Record<string, unknown> = {};
    const record = { id: 1, record_date: "2026-09-05", record_type: "uploaded", source: "parent_upload_mock", data: { hospital: "演示医院", va_right: "4.8", va_left: "5.0", se_right: "0D", se_left: "0D", axial_right: "23mm", axial_left: "23mm", note: "测试", review_status: "待家长核对" } };
    globalThis.fetch = mock(async (_path: unknown, init?: RequestInit) => { sent = JSON.parse(String(init?.body)); return Response.json({ record }); }) as unknown as typeof fetch;
    const saved = mock(() => {});
    await render(<RecordReview record={record} onSaved={saved} />);
    expect(Array.from(host.querySelectorAll("label")).some(label => label.textContent === "右眼视力")).toBe(true);
    await act(async () => Array.from(host.querySelectorAll("button")).find(button => button.textContent === "保存纠错并确认结果")!.click());
    expect(sent.confirm).toBe(true); expect(sent.va_right).toBe("4.8"); expect(saved).toHaveBeenCalledTimes(1);
  });

  test("slot pagination exposes later slots and clears the old selection", async () => {
    const requests: string[] = [];
    globalThis.fetch = mock(async (path: unknown) => {
      requests.push(String(path));
      if (String(path).includes("appointment-slots")) {
        const page = String(path).includes("page=2") ? 2 : 1;
        return Response.json({ slots: [{ starts_at: `2026-09-${page + 10}T10:00:00+08:00`, label: `第 ${page} 页门诊`, doctor_name: "林医生", available: true }], pagination: { page, page_size: 3, total: 6, total_pages: 2 } });
      }
      return Response.json({ appointments: [], pagination: { page: 1, page_size: 3, total: 0, total_pages: 1 } });
    }) as unknown as typeof fetch;
    await render(<AppointmentPanel packageId={null} onUpdated={noop} />);
    await act(async () => Array.from(host.querySelectorAll("button")).find(button => button.textContent?.includes("第 1 页门诊"))!.click());
    const next = host.querySelector('button[aria-label="下一页"]') as HTMLButtonElement;
    expect(next).not.toBeNull();
    await act(async () => next.click());
    expect(requests.some(path => path.includes("appointment-slots?page=2"))).toBe(true);
    expect(host.textContent).toContain("第 2 页门诊");
    expect(Array.from(host.querySelectorAll("button")).find(button => button.textContent === "确认预约所选时段")!.disabled).toBe(true);
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  globalThis.fetch = originalFetch;
});

async function render(node: ReactNode) {
  await act(async () => root.render(<LoomLocaleProvider locale="zh-CN">{node}</LoomLocaleProvider>));
}

const noop = () => {};
describe("behavior quality across product surfaces", () => {
  const coverage = { sufficient: false, covered_days: 0, covered_min: 0, coverage_rate: 0, message: "有效观察不足，暂不生成摄像头行为统计或趋势。" };
  const behavior = { found: true, sufficient: false, coverage, message: coverage.message,
    blinks_per_min: 888, avg_distance_cm: 777, break_count: 999,
    daily: [{ date: "2026-09-10", blinks_per_min: 888, avg_distance_cm: 777 }] };

  test("data and archive pages suppress unsupported numbers and keep the checked exam", async () => {
    globalThis.fetch = mock(async (path: unknown) => {
      const url = String(path);
      if (url.startsWith("/loop/children")) return Response.json({ children: [{ id: 1, nickname: "测试儿童", bound: true }], pagination: { total_pages: 1 } });
      if (url === "/loop/plan") return Response.json({ plan: null });
      if (url === "/loop/camera-status") return Response.json({ state: "demo", source: "camera_mock" });
      if (url.startsWith("/dashboard")) return Response.json({ period: { start_date: "2026-09-01", end_date: "2026-09-10" },
        usage: { found: true, days_with_data: 1, average_daily_screen_min: 120, total_screen_min: 120, daily: [{ date: "2026-09-10", total_screen_min: 120, longest_session_min: 120, session_count: 1, top_apps: {} }], top_apps: {} },
        behavior, medical: { record_date: "2026-09-10", data: { hospital: "保留的检查档案", va_right: "4.9", va_left: "5.0" } } });
      throw new Error(`Unexpected request: ${url}`);
    }) as unknown as typeof fetch;
    window.location.hash = "/data";
    await render(<App />);
    expect(host.textContent).toContain("有效观察不足");
    expect(host.textContent).toContain("保留的检查档案");
    expect(host.textContent).not.toContain("888");
    expect(host.textContent).not.toContain("777");
    await act(async () => { window.location.hash = "/parent"; window.dispatchEvent(new Event("hashchange")); });
    expect(host.textContent).toContain("有效观察不足");
    expect(host.textContent).toContain("保留的检查档案");
    expect(host.textContent).not.toContain("888");
    expect(host.querySelector('[aria-label^="眨眼频率趋势"]')).toBeNull();
    await act(async () => root.unmount());
    window.location.hash = "";
  });

  test("doctor summary masks legacy numbers while retaining screen facts and records", async () => {
    globalThis.fetch = mock(async (path: unknown) => {
      const url = String(path);
      if (url.includes("/appointments")) return Response.json({ appointments: [], pagination: { total_pages: 1 } });
      if (url.includes("/doctor/queue")) return Response.json({ queue: [{ id: 20, child_name: "测试儿童", status: "ready", created_at: new Date().toISOString(), event_type: "咨询" }], pagination: { total_pages: 1 } });
      return Response.json({ id: 20, status: "ready", summary: { period: { start_date: "2026-09-01", end_date: "2026-09-10" }, coverage,
        behavior: { ...behavior, avg_daily_screen_min: 120 }, outdoor_min: 0, autonomy: {}, confirmed_events: [], check_prompts: [],
        medical_records: [{ record_date: "2026-09-10", source: "hospital_mock", data: { hospital: "保留的检查档案" } }], feelings: [] } });
    }) as unknown as typeof fetch;
    await render(<DoctorWorkbenchPage children={[{ id: 1, nickname: "测试儿童", age: 8, relationship: "妈妈", permissions: [], bound: true }]} />);
    await act(async () => (host.querySelector(".eyeye-queue-item") as HTMLButtonElement).click());
    expect(host.textContent).toContain("有效观察不足");
    expect(host.textContent).toContain("保留的检查档案");
    expect(host.textContent).toContain("120");
    expect(host.textContent).not.toContain("888");
    expect(host.textContent).not.toContain("777");
  });

  test("assistant tool card displays quality evidence without unsupported metrics", async () => {
    await render(<ToastProvider><ToolBody name="query_behavior_stats" args={{ user_id: 1 }} preview={behavior} hasResult /></ToastProvider>);
    expect(host.textContent).toContain("有效观察不足");
    expect(host.querySelectorAll(".aj-metric")).toHaveLength(0);
    expect(host.querySelector(".eyeye-minitrend")).toBeNull();
  });

  test("trend lines leave a gap across an insufficient day", async () => {
    const previous = globalThis.ResizeObserver;
    globalThis.ResizeObserver = class {
      constructor(private callback: ResizeObserverCallback) {}
      observe() { this.callback([{ contentRect: { width: 500 } }] as ResizeObserverEntry[], this as unknown as ResizeObserver); }
      unobserve() {}
      disconnect() {}
    } as typeof ResizeObserver;
    try {
      await render(<MiniTrend title="眨眼频率" unit="次/分" data={[{ date: "2026-09-08", value: 10 }, { date: "2026-09-09", value: null }, { date: "2026-09-10", value: 20 }]} />);
      const path = host.querySelector("path")!.getAttribute("d")!;
      expect(path.match(/M/g)).toHaveLength(2);
      expect(path).not.toContain("L");
    } finally { globalThis.ResizeObserver = previous; }
  });
});

const concernProblems = [{ id: "frequent_blink", title: "频繁眨眼", category: "日常表现", description: "补充场景", observation_supported: true, observation_label: "眨眼频率与有效观察覆盖", unit: "次/分" }];

describe("concern navigation and dialogs", () => {
  const dialog = () => document.querySelector('[role="dialog"]')!;
  const button = (text: string) => Array.from(document.querySelectorAll("button")).find(item => item.textContent === text)!;
  const chooseProblem = async () => act(async () => {
    const select = dialog().querySelector("select")!;
    select.value = "frequent_blink";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  test("creation requires a controlled problem and an explicit observation choice, then returns its real id", async () => {
    const requests: { body: unknown; child: string | null }[] = [];
    globalThis.fetch = mock(async (_path: unknown, init?: RequestInit) => {
      if (init?.method === "POST") { requests.push({ body: JSON.parse(String(init.body)), child: new Headers(init.headers).get("X-EyeEye-Child") }); return Response.json({ id: 27 }); }
      return Response.json({ problems: concernProblems });
    }) as unknown as typeof fetch;
    const saved = mock(noop);
    await render(<CreateConcernDialog onClose={noop} onSaved={saved} />);
    expect(button("创建并查看详情").disabled).toBe(true);
    await chooseProblem();
    expect(button("创建并查看详情").disabled).toBe(true);
    await act(async () => Array.from(dialog().querySelectorAll("button")).find(item => item.textContent?.includes("启用辅助观察"))!.click());
    await act(async () => button("创建并查看详情").click());
    expect(requests).toEqual([{ body: { problem_id: "frequent_blink", description: null, observation_enabled: true }, child: "1" }]);
    expect(saved).toHaveBeenCalledWith(27);
  });
  test("cancel creates nothing and a failed save retains the chosen problem", async () => {
    const close = mock(noop);
    const saved = mock(noop);
    let posts = 0;
    globalThis.fetch = mock(async (_path: unknown, init?: RequestInit) => {
      if (init?.method === "POST") { posts += 1; return Response.json({ detail: "保存失败，请重试" }, { status: 500 }); }
      return Response.json({ problems: concernProblems });
    }) as unknown as typeof fetch;
    await render(<CreateConcernDialog onClose={close} onSaved={saved} />);
    await chooseProblem();
    await act(async () => button("取消").click());
    expect(close).toHaveBeenCalledTimes(1); expect(posts).toBe(0);
    await act(async () => Array.from(dialog().querySelectorAll("button")).find(item => item.textContent?.includes("暂不启用，我来记录"))!.click());
    await act(async () => button("创建并查看详情").click());
    expect(dialog().textContent).toContain("保存失败，请重试");
    expect(dialog().querySelector("select")!.value).toBe("frequent_blink");
    expect(saved).not.toHaveBeenCalled();
  });
  test("a delayed creation cannot navigate the newly selected child", async () => {
    let resolveSave: (response: Response) => void = noop;
    globalThis.fetch = mock(async (_path: unknown, init?: RequestInit) => init?.method === "POST" ? new Promise<Response>(resolve => { resolveSave = resolve; }) : Response.json({ problems: concernProblems })) as unknown as typeof fetch;
    const saved = mock(noop);
    await render(<CreateConcernDialog onClose={noop} onSaved={saved} />);
    await chooseProblem();
    await act(async () => Array.from(dialog().querySelectorAll("button")).find(item => item.textContent?.includes("暂不启用，我来记录"))!.click());
    await act(async () => button("创建并查看详情").click());
    selectChild(2);
    await act(async () => resolveSave(Response.json({ id: 8 })));
    expect(saved).not.toHaveBeenCalled();
  });
  test("event review keeps coverage visible and saves a recognition correction", async () => {
    const event = { id: 9, kind: "frequent_blink", window_start: "2026-09-01", window_end: "2026-09-07", observed_days: 4, covered_min: 125, summary: "观察到的具体表现", status: "pending" };
    let decision = "";
    globalThis.fetch = mock(async (_path: unknown, init?: RequestInit) => {
      if (init?.method === "POST") { decision = JSON.parse(String(init.body)).decision; return Response.json({ event: { ...event, status: decision } }); }
      return Response.json(event);
    }) as unknown as typeof fetch;
    await render(<EventReviewDialog id={9} onClose={noop} onUpdated={noop} />);
    expect(dialog().textContent).toContain("125 分钟");
    expect(dialog().textContent).toContain("暂无可播放的视频");
    await act(async () => button("标记识别错误").click());
    expect(decision).toBe("dismissed");
    expect(dialog().textContent).toContain("识别有误");
  });
  test("a missing concern has a retry and a clear route back home", async () => {
    globalThis.fetch = mock(async () => Response.json({ detail: "关注事项不存在或不属于当前儿童" }, { status: 404 })) as unknown as typeof fetch;
    await render(<ConcernDetailPage id={999} />);
    expect(host.textContent).toContain("关注事项暂时无法读取");
    expect(host.textContent).not.toContain("正在整理这件事");
    expect(button("返回家长首页")).not.toBeNull();
    expect(button("重新加载")).not.toBeNull();
  });
});

describe("care stage experience", () => {
  function mockStageData(stage: CareStageValue, confirmed = true) {
    const plan = confirmed ? { id: 1, created_at: "2026-09-10", stage: { value: stage, label: CARE_STAGES[stage].label }, doctor_record: "保留的医生原文", parent_actions: [{ text: "记录执行中的体验" }], child_actions: [], review_at: "2026-10-10" } : null;
    globalThis.fetch = mock(async (path: unknown) => {
      const url = String(path);
      const pagination = { page: 1, page_size: 4, total: 0, total_pages: 1 };
      if (url === "/loop/plan") return Response.json({ plan });
      if (url === "/loop/concern-problems") return Response.json({ problems: concernProblems });
      if (url === "/loop/overview") return Response.json({ stage: { value: stage, label: CARE_STAGES[stage].label, set_by: confirmed ? "doctor" : null }, coverage: { sufficient: false, covered_min: 0, covered_days: 0, coverage_rate: 0 }, conclusion: "有效观察不足", todos: [{ type: "review_due", id: 1 }], todo_total: 1, concerns: [], changes: [], plan });
      if (url.includes("candidate-events")) return Response.json({ events: [] });
      if (url.includes("check-prompts")) return Response.json({ prompts: [] });
      if (url.includes("family-plan")) return Response.json({ items: [], pagination });
      if (url.includes("concerns")) return Response.json({ concerns: [], pagination });
      if (url.includes("visit-packages")) return Response.json({ packages: [], pagination });
      if (url.includes("appointment-slots")) return Response.json({ slots: [], pagination });
      if (url.includes("appointments")) return Response.json({ appointments: [], pagination });
      if (url.includes("timeline")) return Response.json({ events: [{ id: 1, kind: "plan", at: "2026-09-10T10:00:00Z", title: "模拟医生计划", detail: stage }], pagination: { ...pagination, total: 1 } });
      if (url.includes("records")) return Response.json({ records: [], pagination });
      throw new Error(`Unexpected request: ${url}`);
    }) as unknown as typeof fetch;
  }

  for (const [stage, primary] of [["prevention", "family-actions"], ["risk_watch", "concerns"], ["myopia_control", "doctor-plan"]] as const) {
    test(`${stage} prioritizes the right work and retains doctor advice and due reviews`, async () => {
      mockStageData(stage);
      await render(<ParentHomePage />);
      expect(host.querySelector(".eyeye-dashboard__main > section")?.id).toBe(primary);
      expect(host.querySelector('[aria-label="当前护眼阶段"] [aria-current="true"]')?.textContent).toContain(CARE_STAGES[stage].label);
      expect(host.textContent).toContain("保留的医生原文");
      expect(host.textContent).toContain("复查时间已到");
      expect(Array.from(host.querySelectorAll("button")).some(button => button.textContent === CARE_STAGES[stage].primary)).toBe(true);
    });
  }

  test("unconfirmed prevention is not shown as a confirmed clinical state", async () => {
    mockStageData("prevention", false);
    await render(<ParentHomePage />);
    expect(host.textContent).toContain("尚无医生确认记录");
    expect(host.textContent).toContain("尚不能据此判断孩子是否近视");
    expect(host.querySelector("#doctor-plan")).toBeNull();
  });

  test("risk-stage primary action opens a creation dialog instead of an inline form", async () => {
    mockStageData("risk_watch");
    await render(<ParentHomePage />);
    await act(async () => Array.from(host.querySelectorAll("button")).find(button => button.textContent === "记录关注事项")!.click());
    expect(host.querySelector('#concerns input')).toBeNull();
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("创建关注事项");
  });

  test("knowledge follows the child stage while all content remains browseable", async () => {
    await render(<CareStageContext.Provider value={{ value: "risk_watch", set_by: "doctor" }}><KnowledgeCenterPage audience="parent" /></CareStageContext.Provider>);
    expect(host.textContent).toContain("如何描述一次担心");
    expect(host.textContent).not.toContain("一次舒服的户外邀请");
    await act(async () => Array.from(host.querySelectorAll("button")).find(button => button.textContent === "全部")!.click());
    expect(host.textContent).toContain("一次舒服的户外邀请");
    expect(host.querySelector('button[aria-label="下一页"]')).not.toBeNull();
    await render(<CareStageContext.Provider value={{ value: "myopia_control", set_by: "doctor" }}><KnowledgeCenterPage audience="parent" /></CareStageContext.Provider>);
    expect(host.textContent).toContain("把医生计划变成日常行动");
    expect(host.textContent).not.toContain("一次舒服的户外邀请");
  });

  test("myopia control opens review scheduling and exam timeline", async () => {
    mockStageData("myopia_control");
    const stage = { value: "myopia_control" as const, set_by: "doctor" };
    await render(<CareStageContext.Provider value={stage}><ConsultationPage /></CareStageContext.Provider>);
    expect(host.querySelector('.eyeye-mailbox__nav [aria-current="true"]')?.textContent).toContain("预约与复查");
    await render(<CareStageContext.Provider value={stage}><RecordsPage /></CareStageContext.Provider>);
    expect(host.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toContain("成长时间线");
    expect(host.textContent).toContain("模拟医生计划");
    expect(host.textContent).not.toContain("myopia_control");
  });

  test("a late plan response from another child is ignored; failure is not prevention", async () => {
    const pending = new Map<string, (response: Response) => void>();
    globalThis.fetch = mock(async (_path: unknown, init?: RequestInit) => new Promise<Response>(resolve => pending.set(new Headers(init?.headers).get("X-EyeEye-Child")!, resolve))) as unknown as typeof fetch;
    function Probe({ id }: { id: number }) {
      const { stage, error } = useCurrentCareStage(id, "test");
      return <span>{stage?.value ?? error ?? "loading"}</span>;
    }
    await render(<Probe id={1} />);
    await render(<Probe id={2} />);
    await act(async () => pending.get("2")!(Response.json({ plan: { stage: { value: "risk_watch" } } })));
    await act(async () => pending.get("1")!(Response.json({ plan: { stage: { value: "myopia_control" } } })));
    expect(host.textContent).toBe("risk_watch");
    await render(<Probe id={3} />);
    expect(host.textContent).toBe("loading");
    await act(async () => pending.get("3")!(new Response("", { status: 500 })));
    expect(host.textContent).toBe("阶段暂时无法读取");
  });
});

describe("doctor appointment calendar", () => {
  const children: ChildProfile[] = [{ id: 1, nickname: "测试儿童", age: 8, relationship: "妈妈", permissions: [], bound: true }];
  test("loads every appointment page without mixing children during selection changes", async () => {
    const requests: { path: string; child: string | null }[] = [];
    globalThis.fetch = mock(async (path: unknown, init?: RequestInit) => {
      requests.push({ path: String(path), child: new Headers(init?.headers).get("X-EyeEye-Child") });
      const page = requests.length;
      if (page === 1) selectChild(2);
      return Response.json({ appointments: [{ id: page, starts_at: `2026-09-${13 - page}T09:00:00+08:00` }], pagination: { page, page_size: 50, total: 51, total_pages: 2 } });
    }) as unknown as typeof fetch;
    const result = await loadAppointments(1, new AbortController().signal);
    expect(requests.map(request => request.child)).toEqual(["1", "1"]);
    expect(requests[1].path).toContain("page=2");
    expect(result.map(item => item.id)).toEqual([2, 1]);
  });

  test("calendar shows visit lifecycle and opens the recheck package instead of the original", async () => {
    const start = new Date(); start.setHours(10, 0, 0, 0);
    const visits: ScheduledAppointment[] = [
      { id: 1, starts_at: start.toISOString(), doctor_name: "林医生", status: "booked", package_id: 10, recheck_id: 1, recheck_package_id: 20 },
      { id: 2, starts_at: start.toISOString(), doctor_name: "林医生", status: "cancelled", package_id: null, recheck_id: null, recheck_package_id: null },
      { id: 3, starts_at: start.toISOString(), doctor_name: "林医生", status: "completed", package_id: 30, recheck_id: 3, recheck_package_id: 40 },
    ];
    globalThis.fetch = mock(async () => Response.json({ appointments: visits, pagination: { page: 1, total_pages: 1 } })) as unknown as typeof fetch;
    const open = mock(noop);
    await render(<DoctorSchedule children={children} onOpenPackage={open} onOpenChild={noop} />);
    expect(host.textContent).toContain("今日 2 项安排");
    expect(host.querySelectorAll(".eyeye-schedule__visit")).toHaveLength(3);
    await act(async () => Array.from(host.querySelectorAll("button")).find(button => button.textContent?.includes("处理本次复查"))!.click());
    expect(open).toHaveBeenCalledWith(20, 1);
    await act(async () => Array.from(host.querySelectorAll("button")).find(button => button.textContent?.includes("查看本次记录"))!.click());
    expect(open).toHaveBeenCalledWith(40, 1);
    const today = host.querySelector(`button[aria-label="${dateKey(start)}，3 项安排"]`)!;
    expect(today.parentElement?.querySelectorAll(".eyeye-schedule__event")).toHaveLength(2);
    expect(today.getAttribute("aria-current")).toBe("date");
    expect(host.querySelectorAll(".eyeye-schedule__visit")).toHaveLength(3);
  });

  test("month navigation crosses a year and Today restores the selected date", async () => {
    const nextYear = new Date(new Date().getFullYear() + 1, 0, 5, 9);
    globalThis.fetch = mock(async () => Response.json({ appointments: [{ id: 1, starts_at: nextYear.toISOString(), status: "booked", package_id: null }], pagination: { page: 1, total_pages: 1 } })) as unknown as typeof fetch;
    await render(<DoctorSchedule children={children} onOpenPackage={noop} onOpenChild={noop} />);
    await act(async () => Array.from(host.querySelectorAll("button")).find(button => button.textContent?.includes("下一次 ·"))!.click());
    expect(host.textContent).toContain(`${nextYear.getFullYear()} 年 1 月`);
    await act(async () => (host.querySelector('button[aria-label="上个月"]') as HTMLButtonElement).click());
    expect(host.textContent).toContain(`${nextYear.getFullYear() - 1} 年 12 月`);
    await act(async () => Array.from(host.querySelectorAll("button")).find(button => button.textContent === "今天")!.click());
    expect(host.querySelector('button[aria-current="date"]')?.getAttribute("aria-pressed")).toBe("true");
  });

  test("failed schedule loads can retry and are never shown as an empty calendar", async () => {
    let failed = true;
    globalThis.fetch = mock(async () => failed ? new Response("{}", { status: 500 }) : Response.json({ appointments: [], pagination: { page: 1, total_pages: 1 } })) as unknown as typeof fetch;
    await render(<DoctorSchedule children={children} onOpenPackage={noop} onOpenChild={noop} />);
    expect(host.textContent).toContain("无法加载就诊安排");
    expect(host.textContent).not.toContain("当天暂无就诊安排");
    failed = false;
    await act(async () => Array.from(host.querySelectorAll("button")).find(button => button.textContent === "重新加载")!.click());
    expect(host.textContent).toContain("当天暂无就诊安排");
    expect(host.textContent).not.toContain("无法加载就诊安排");
  });

  test("calendar events keep child identity and the day agenda includes events beyond the cell limit", async () => {
    const roster = Array.from({ length: 4 }, (_, i) => ({ ...children[0], id: i + 1, nickname: `儿童${i + 1}` }));
    const date = new Date(); date.setHours(9, 0, 0, 0);
    globalThis.fetch = mock(async (_path: unknown, init?: RequestInit) => {
      const child = Number(new Headers(init?.headers).get("X-EyeEye-Child"));
      const start = new Date(date); start.setHours(13 - child);
      return Response.json({ appointments: [{ id: child, starts_at: start.toISOString(), status: "booked", package_id: child * 10 }], pagination: { total_pages: 1 } });
    }) as unknown as typeof fetch;
    const open = mock(noop);
    await render(<DoctorSchedule children={roster} onOpenPackage={open} onOpenChild={noop} />);
    const cell = host.querySelector(`button[aria-label="${dateKey(date)}，4 项安排"]`)!.parentElement!;
    expect(cell.querySelectorAll('.eyeye-schedule__event')).toHaveLength(2);
    expect(cell.textContent).toContain("还有 2 项");
    await act(async () => (cell.querySelector('.eyeye-schedule__event') as HTMLButtonElement).click());
    expect(open).toHaveBeenCalledWith(40, 4);
    await act(async () => (cell.querySelector('.eyeye-schedule__more') as HTMLButtonElement).click());
    expect(Array.from(host.querySelectorAll('.eyeye-schedule__visit-child')).map(row => row.textContent)).toEqual(["儿童4", "儿童3", "儿童2", "儿童1"]);
    await act(async () => (host.querySelector('.eyeye-schedule__visit:last-child button') as HTMLButtonElement).click());
    expect(open).toHaveBeenCalledWith(10, 1);
  });

  test("pending tasks paginate independently from processed history and the calendar", async () => {
    globalThis.fetch = mock(async (path: unknown) => {
      if (String(path).includes("/appointments")) return Response.json({ appointments: [], pagination: { total_pages: 1 } });
      return Response.json({ queue: Array.from({ length: 8 }, (_, index) => ({ id: index + 1, child_name: "测试儿童", created_at: "2026-09-10", status: index < 7 ? "ready" : "replied", event_type: `事件${index + 1}` })), pagination: { total_pages: 1 } });
    }) as unknown as typeof fetch;
    await render(<DoctorWorkbenchPage children={children} />);
    expect(host.querySelectorAll('.eyeye-queue-item')).toHaveLength(5);
    expect(host.textContent).not.toContain("儿童总览");
    expect(host.querySelector('.eyeye-schedule')).not.toBeNull();
    await act(async () => (host.querySelector('button[aria-label="下一页"]') as HTMLButtonElement).click());
    expect(host.querySelectorAll('.eyeye-queue-item')).toHaveLength(2);
    await act(async () => Array.from(host.querySelectorAll('button')).find(button => button.textContent?.includes("已处理 · 1"))!.click());
    expect(host.querySelectorAll('.eyeye-queue-item')).toHaveLength(1);
    expect(host.querySelector('.eyeye-queue-item')?.textContent).toContain("事件8");
    await act(async () => Array.from(host.querySelectorAll('button')).find(button => button.textContent?.includes("待处理 · 7"))!.click());
    expect(host.querySelectorAll('.eyeye-queue-item')).toHaveLength(5);
  });

  test("cross-child collections include later pages and fail rather than hide a child's missing data", async () => {
    const requests: string[] = [];
    globalThis.fetch = mock(async (path: unknown, init?: RequestInit) => {
      const id = new Headers(init?.headers).get("X-EyeEye-Child");
      const page = String(path).includes("page=2") ? 2 : 1;
      requests.push(`${id}:${page}`);
      selectChild(99);
      return Response.json({ appointments: [{ id: Number(id) * 10 + page }], pagination: { total_pages: 2 } });
    }) as unknown as typeof fetch;
    const result = await loadDoctorCollection(children.concat({ ...children[0], id: 2 }), "/loop/appointments", "appointments", new AbortController().signal);
    expect(requests.sort()).toEqual(["1:1", "1:2", "2:1", "2:2"]);
    expect(result.map(item => [item.id, item.child_id])).toEqual([[11, 1], [12, 1], [21, 2], [22, 2]]);
    globalThis.fetch = mock(async () => new Response("{}", { status: 500 })) as unknown as typeof fetch;
    await expect(loadDoctorCollection(children, "/loop/appointments", "appointments", new AbortController().signal)).rejects.toThrow();
  });

  test("opening another child and submitting a plan keeps that child's identity", async () => {
    const roster = [...children, { ...children[0], id: 2, nickname: "第二个孩子" }];
    const requests: { path: string; child: string | null }[] = [];
    globalThis.fetch = mock(async (path: unknown, init?: RequestInit) => {
      const url = String(path), child = new Headers(init?.headers).get("X-EyeEye-Child");
      requests.push({ path: url, child });
      if (url.includes("/appointments")) return Response.json({ appointments: [], pagination: { total_pages: 1 } });
      if (url.includes("/doctor/queue")) return Response.json({ queue: child === "2" ? [{ id: 20, child_name: "第二个孩子", status: "ready", created_at: new Date().toISOString(), event_type: "到诊复查" }] : [], pagination: { total_pages: 1 } });
      if (url.includes("/visit-packages/")) return Response.json({ id: 20, status: "ready", summary: { period: { start_date: "2026-09-01", end_date: "2026-09-10" }, coverage: { covered_days: 0, coverage_rate: 0 }, behavior: {}, outdoor_min: 0, autonomy: {}, confirmed_events: [], check_prompts: [], medical_records: [], feelings: [] } });
      return Response.json({});
    }) as unknown as typeof fetch;
    await render(<DoctorWorkbenchPage children={roster} />);
    await act(async () => (host.querySelector('button[aria-label="下个月"]') as HTMLButtonElement).click());
    const calendarMonth = host.querySelector('.eyeye-schedule__navigation')?.textContent;
    await act(async () => (host.querySelector('.eyeye-queue-item') as HTMLButtonElement).click());
    expect(host.textContent).toContain("第二个孩子 · 资料摘要");
    expect(requests.find(item => item.path === "/loop/visit-packages/20")?.child).toBe("2");
    await act(async () => Array.from(host.querySelectorAll('button')).find(button => button.textContent?.includes("返回就诊日历"))!.click());
    expect(host.querySelector('.eyeye-schedule__navigation')?.textContent).toBe(calendarMonth);
    expect(host.querySelector('.eyeye-schedule')?.parentElement?.hidden).toBe(false);
    await act(async () => (host.querySelector('.eyeye-queue-item') as HTMLButtonElement).click());
    await act(async () => {
      selectChild(1);
      const textarea = host.querySelector('textarea')!;
      Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!.call(textarea, "测试计划，仅用于单元测试");
      textarea.focus();
      textarea.dispatchEvent(new Event("input", { bubbles: true }));
      textarea.dispatchEvent(new Event("change", { bubbles: true }));
      textarea.dispatchEvent(new KeyboardEvent("keyup", { key: "a", bubbles: true }));
    });
    await act(async () => Array.from(host.querySelectorAll('button')).find(button => button.textContent === "提交并下发")!.click());
    expect(requests.find(item => item.path === "/loop/doctor/plans")?.child).toBe("2");
  });

});

function sidebarProps() {
  return {
    conversations: [], activeId: null, search: "", disabled: false,
    loading: false, error: null, onRetry: noop, onSearch: noop,
    onNew: noop, onSelect: noop, onRename: noop, onDelete: noop,
  };
}

describe("Loom workspace integration", () => {
  test("the shared data route stays available across roles outside the sidebar", async () => {
    selectChild(7);
    window.location.hash = "/data";
    const dataRequests: { path: string; child: string | null }[] = [];
    globalThis.fetch = mock(async (path: unknown, init?: RequestInit) => {
      const url = String(path);
      if (url.startsWith("/loop/children")) return Response.json({ children: [{ id: 7, nickname: "测试儿童", bound: true }], pagination: { total_pages: 1 } });
      if (url.startsWith("/dashboard")) {
        dataRequests.push({ path: url, child: new Headers(init?.headers).get("X-EyeEye-Child") });
        return Response.json({ period: { start_date: "2026-09-01", end_date: "2026-09-10" }, usage: { found: false }, behavior: { found: false }, medical: null });
      }
      if (url === "/loop/camera-status") return Response.json({ state: "demo", source: "camera_mock", last_event_at: null });
      throw new Error(`Unexpected request: ${url}`);
    }) as unknown as typeof fetch;
    try {
      await render(<App />);
      const range = () => Array.from(host.querySelectorAll('[aria-label="数据范围"] button')).find(button => button.textContent === "30 天") as HTMLButtonElement;
      await act(async () => range().click());
      for (const role of ["医生", "儿童", "家长"]) {
        await act(async () => (Array.from(host.querySelectorAll('[aria-label="切换使用身份"] button')).find(button => button.textContent === role) as HTMLButtonElement).click());
        expect(window.location.hash).toBe("#/data");
        expect(host.querySelector('nav[aria-label="通用功能"] a[aria-current="page"]')?.getAttribute("href")).toBe("#/data");
        expect(host.querySelector('.eyeye-activity-bar [aria-label="眼部与行为数据"]')).toBeNull();
        expect(range().getAttribute("aria-checked")).toBe("true");
      }
      expect(dataRequests.some(request => request.path.includes("days=30"))).toBe(true);
      expect(dataRequests.every(request => request.child === "7")).toBe(true);
    } finally {
      await act(async () => root.unmount());
      window.location.hash = "";
    }
  });

  test("navigation uses Loom's current-page contract and preserves the home logo", async () => {
    const navigate = mock(noop);
    await render(<ActivityBar features={[
      { id: "home", route: "/family", name: "主页", icon: "eyeye-logo", audiences: ["parent"] },
      { id: "chat", route: "/chat", name: "护眼助手", icon: "robot", audiences: ["parent"] },
    ]} route="/chat" onNavigate={navigate} />);
    expect(host.querySelector("nav.aj-dock")?.getAttribute("aria-label")).toBe("功能导航");
    expect(host.querySelector('[aria-current="page"]')?.getAttribute("aria-label")).toBe("护眼助手");
    expect(host.querySelector(".aj-dock__label")).toBeNull();
    expect(host.querySelector("button img")).not.toBeNull();
    await act(async () => (host.querySelector("button") as HTMLButtonElement).click());
    expect(navigate).toHaveBeenCalledWith("/family");
  });

  test("sidebar has one new action, search semantics and an honest empty state", async () => {
    await render(<ConversationSidebar {...sidebarProps()} />);
    expect(host.textContent).not.toContain("EyeEye 助手");
    expect(Array.from(host.querySelectorAll("button")).filter((button) => button.textContent === "新对话")).toHaveLength(1);
    expect(host.querySelector('input[type="search"]')?.getAttribute("aria-label")).toBe("搜索对话");
    expect(host.textContent).toContain("从第一个问题开始");
    expect(host.querySelector(".aj-input__affix--lead svg")).not.toBeNull();
  });

  test("SearchField Escape clears a query without dismissing its container", async () => {
    const onSearch = mock(noop);
    await render(<ConversationSidebar {...sidebarProps()} search="找不到的对话" onSearch={onSearch} />);
    const input = host.querySelector("input")!;
    input.focus();
    const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    await act(async () => { input.dispatchEvent(event); });
    expect(onSearch).toHaveBeenCalledWith("");
    expect(event.defaultPrevented).toBe(true);
    expect(document.activeElement).toBe(input);
    expect(host.textContent).toContain("没有匹配的对话");
    await act(async () => Array.from(host.querySelectorAll("button")).find((button) => button.textContent === "清空搜索")!.click());
    expect(onSearch).toHaveBeenCalledTimes(2);
  });

  test("empty SearchField Escape is available to the surrounding sheet", async () => {
    await render(<ConversationSidebar {...sidebarProps()} />);
    const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    host.querySelector("input")!.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });

  test("loading and failed history are not presented as empty history", async () => {
    const retry = mock(noop);
    await render(<ConversationSidebar {...sidebarProps()} loading />);
    expect(host.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(host.textContent).not.toContain("从第一个问题开始");
    await render(<ConversationSidebar {...sidebarProps()} error="无法读取会话列表" onRetry={retry} />);
    expect(host.textContent).toContain("对话未能加载");
    expect(host.textContent).not.toContain("从第一个问题开始");
    await act(async () => Array.from(host.querySelectorAll("button")).find((button) => button.textContent === "重新加载")!.click());
    expect(retry).toHaveBeenCalledTimes(1);
  });

  test("populated history keeps role labels, search filtering and disabled selection", async () => {
    const items = [
      { id: "parent-1", title: "孩子的用眼档案", audience: "parent" as const, created_at: new Date().toISOString(), updated_at: new Date().toISOString(), message_count: 2 },
      { id: "doctor-1", title: "近期眨眼数据", audience: "doctor" as const, created_at: new Date().toISOString(), updated_at: new Date().toISOString(), message_count: 2 },
    ];
    await render(<ConversationSidebar {...sidebarProps()} conversations={items} search="用眼" disabled />);
    expect(host.textContent).toContain("孩子的用眼档案");
    expect(host.textContent).toContain("家长");
    expect(host.textContent).not.toContain("近期眨眼数据");
    expect((host.querySelector(".eyeye-chat-row__select") as HTMLButtonElement).disabled).toBe(true);
  });

  test("Loom pagination receives the Chinese locale", async () => {
    await render(<Pagination page={2} count={3} onPageChange={noop} />);
    const labels = Array.from(host.querySelectorAll("[aria-label]")).map((node) => node.getAttribute("aria-label"));
    expect(labels).toContain("上一页");
    expect(labels).toContain("下一页");
  });

  test("history network failure has a working retry path", async () => {
    let failed = true;
    globalThis.fetch = mock(async (url: string | URL | Request) => {
      if (String(url) === "/health") return new Response('{}', { status: 200 });
      return failed
        ? new Response('{}', { status: 500 })
        : Response.json({ conversations: [] });
    }) as typeof fetch;
    await render(<ChatWorkspace audience="parent" />);
    expect(host.textContent).toContain("对话未能加载");
    failed = false;
    await act(async () => Array.from(host.querySelectorAll("button")).find((button) => button.textContent === "重新加载")!.click());
    expect(host.textContent).not.toContain("对话未能加载");
    expect(host.textContent).toContain("从第一个问题开始");
    expect(host.textContent).toContain("一起看懂孩子的用眼变化");
  });
});
