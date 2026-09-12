import { Alert, Badge, Button, Icon, Text } from "@airjelly/react";
import { useEffect, useState } from "react";
import type { ChildProfile } from "./FamilyPages";
import { loadChildCollection, loadDoctorCollection } from "./doctorData";
import "./doctor-schedule.css";

export interface ScheduledAppointment {
  id: number;
  starts_at: string;
  doctor_name: string;
  status: "booked" | "cancelled" | "completed";
  package_id: number | null;
  recheck_id: number | null;
  recheck_package_id: number | null;
}
export type DoctorAppointment = ScheduledAppointment & { child_id: number };
const WEEKDAYS = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
const pad = (value: number) => String(value).padStart(2, "0");
export const dateKey = (date: Date) => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
const addDays = (date: Date, days: number) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
const shortDate = (date: Date) => `${date.getMonth() + 1} 月 ${date.getDate()} 日`;
const clockTime = (date: Date) => `${pad(date.getHours())}:${pad(date.getMinutes())}`;
export function monthDays(date: Date) {
  const first = new Date(date.getFullYear(), date.getMonth(), 1);
  const offset = (first.getDay() + 6) % 7;
  const count = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
  return Array.from({ length: Math.ceil((offset + count) / 7) * 7 }, (_, index) => addDays(first, index - offset));
}
export function appointmentState(item: ScheduledAppointment) {
  if (item.status === "cancelled") return { key: "cancelled", label: "已取消", tone: "neutral" } as const;
  if (item.status === "completed") return { key: "completed", label: "已完成", tone: "positive" } as const;
  if (item.recheck_id) return { key: "arrived", label: "已到诊 · 待处理", tone: "notice" } as const;
  return { key: "booked", label: "待就诊", tone: "info" } as const;
}
const byTime = (a: ScheduledAppointment, b: ScheduledAppointment) => Date.parse(a.starts_at) - Date.parse(b.starts_at) || a.id - b.id;
export async function loadAppointments(childId: number, signal: AbortSignal) {
  return (await loadChildCollection<ScheduledAppointment>(childId, "/loop/appointments", "appointments", signal)).sort(byTime);
}

export function DoctorSchedule({ children, onOpenPackage, onOpenChild, refreshKey = 0, onRefresh }: {
  children: ChildProfile[];
  refreshKey?: number;
  onRefresh?: () => void;
  onOpenPackage: (id: number, childId: number) => void;
  onOpenChild: (childId: number) => void;
}) {
  const [month, setMonth] = useState(() => new Date());
  const [selectedDate, setSelectedDate] = useState(() => new Date());
  const [items, setItems] = useState<DoctorAppointment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (onRefresh) return;
    const refresh = () => setRevision(value => value + 1);
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [onRefresh]);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError(null);
    loadDoctorCollection<ScheduledAppointment>(children, "/loop/appointments", "appointments", controller.signal).then(result => {
      if (!controller.signal.aborted) setItems(result.sort(byTime));
    }).catch(cause => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : "就诊安排读取失败");
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [children, revision, refreshKey]);

  const today = new Date();
  const childById = new Map(children.map(child => [child.id, child]));
  const byDay = new Map<string, DoctorAppointment[]>();
  items.forEach(item => {
    const key = dateKey(new Date(item.starts_at));
    byDay.set(key, [...(byDay.get(key) ?? []), item]);
  });
  const onDay = (date: Date) => byDay.get(dateKey(date)) ?? [];
  const dayItems = onDay(selectedDate);
  const waiting = items.filter(item => item.status === "booked");
  const upcoming = waiting.find(item => Date.parse(item.starts_at) >= today.getTime());
  function chooseDay(date: Date) {
    setSelectedDate(date); setMonth(date);
  }
  const refresh = () => onRefresh ? onRefresh() : setRevision(value => value + 1);
  function openVisit(item: DoctorAppointment) {
    const packageId = item.recheck_package_id ?? item.package_id;
    if (packageId) onOpenPackage(packageId, item.child_id);
    else onOpenChild(item.child_id);
  }

  return <section className="eyeye-schedule" aria-label="就诊日历" aria-busy={loading}>
    <div className="eyeye-schedule__intro">
      <div><Text as="h2" variant="heading-xs" weight="semibold">就诊日历</Text><Text as="p" variant="text-s" tone="secondary">全部 {children.length} 位孩子{!loading && !error ? ` · ${new Set(waiting.map(item => item.child_id)).size} 位待就诊 · 今日 ${onDay(today).filter(item => item.status !== "cancelled").length} 项安排` : ""}</Text></div>
      <Button size="sm" variant="quiet" disabled={loading} onClick={refresh}><Icon name="arrows-clockwise" size="s" />刷新</Button>
    </div>
    {error ? <Alert severity="error" title="无法加载就诊安排">{error}<Button size="sm" variant="secondary" onClick={refresh}>重新加载</Button></Alert>
      : loading ? <div className="eyeye-schedule__loading" role="status">正在同步所有孩子的就诊安排…</div> : <>
        <div className="eyeye-schedule__calendar">
          <div className="eyeye-schedule__calendar-toolbar">
            <div className="eyeye-schedule__navigation">
              <Button size="sm" variant="quiet" iconOnly label="上个月" icon={<Icon name="caret-left" size="s" />} onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))} />
              <Text weight="semibold" aria-live="polite">{month.getFullYear()} 年 {month.getMonth() + 1} 月</Text>
              <Button size="sm" variant="quiet" iconOnly label="下个月" icon={<Icon name="caret-right" size="s" />} onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))} />
              <Button size="sm" variant="secondary" onClick={() => chooseDay(new Date())}>今天</Button>
            </div>
            <div className="eyeye-schedule__legend">{["booked", "arrived", "completed"].map((state, index) => <span key={state}><i className={`is-${state}`} />{["待就诊", "已到诊", "已完成"][index]}</span>)}</div>
          </div>
          <div className="eyeye-schedule__month-scroll">
            <div className="eyeye-schedule__month">{WEEKDAYS.map(day => <div className="eyeye-schedule__weekday" key={day}>{day}</div>)}{monthDays(month).map(date => {
              const visits = onDay(date).filter(item => item.status !== "cancelled");
              const isSelected = dateKey(date) === dateKey(selectedDate);
              const isToday = dateKey(date) === dateKey(today);
              return <div key={dateKey(date)} className={`eyeye-schedule__month-day${date.getMonth() !== month.getMonth() ? " is-outside" : ""}${isSelected ? " is-selected" : ""}${isToday ? " is-today" : ""}`}>
                <button type="button" className="eyeye-schedule__date" aria-label={`${dateKey(date)}，${onDay(date).length} 项安排`} aria-pressed={isSelected} aria-current={isToday ? "date" : undefined} onClick={() => chooseDay(date)}><strong>{date.getDate()}</strong>{isToday ? <span>今天</span> : null}</button>
                <div className="eyeye-schedule__day-events">{visits.slice(0, 2).map(item => {
                  const state = appointmentState(item);
                  const name = childById.get(item.child_id)?.nickname ?? "未命名孩子";
                  return <button type="button" key={`${item.child_id}-${item.id}`} className={`eyeye-schedule__event is-${state.key}`} title={`${clockTime(new Date(item.starts_at))} ${name} · ${state.label}`} aria-label={`${shortDate(date)} ${clockTime(new Date(item.starts_at))} ${name} · ${state.label}，查看资料`} onClick={() => openVisit(item)}><time dateTime={item.starts_at}>{clockTime(new Date(item.starts_at))}</time><span>{name}</span></button>;
                })}{visits.length > 2 ? <button type="button" className="eyeye-schedule__more" onClick={() => chooseDay(date)}>还有 {visits.length - 2} 项</button> : null}</div>
              </div>;
            })}</div>
          </div>
        </div>
        <div className="eyeye-schedule__agenda" aria-label="所选日期就诊清单">
          <div className="eyeye-schedule__agenda-heading"><Text as="h3" variant="text-m" weight="semibold">{shortDate(selectedDate)} <Text as="span" variant="text-s" tone="secondary">{WEEKDAYS[(selectedDate.getDay() + 6) % 7]}</Text></Text><Text variant="text-xs" tone="secondary">{dayItems.length} 项安排</Text></div>
          {dayItems.length ? <div className="eyeye-schedule__visits">{dayItems.map(item => {
            const state = appointmentState(item);
            const packageId = item.recheck_package_id ?? item.package_id;
            return <article key={`${item.child_id}-${item.id}`} className={`eyeye-schedule__visit is-${state.key}`}><time dateTime={item.starts_at}>{clockTime(new Date(item.starts_at))}</time><div className="eyeye-schedule__visit-child"><Text weight="semibold">{childById.get(item.child_id)?.nickname}</Text><Text variant="text-xs" tone="secondary">{item.doctor_name}</Text></div><Badge size="s" tone={state.tone}>{state.label}</Badge><Button size="sm" variant="quiet" onClick={() => openVisit(item)}>{packageId ? state.key === "arrived" ? "处理本次复查" : state.key === "completed" ? "查看本次记录" : "查看就诊资料" : "查看临床事件"}<Icon name="arrow-right" size="s" /></Button></article>;
          })}</div> : <div className="eyeye-schedule__day-empty"><Text variant="text-s" tone="secondary">当天暂无就诊安排</Text>{upcoming ? <Button size="sm" variant="quiet" onClick={() => chooseDay(new Date(upcoming.starts_at))}>下一次 · {shortDate(new Date(upcoming.starts_at))}<Icon name="arrow-right" size="s" /></Button> : null}</div>}
        </div>
      </>}
  </section>;
}
