import type { PageMeta } from "./childScope";

export interface Concern {
  id: number; title: string; description: string | null; origin: string; status: string;
  created_at: string; problem_id?: string | null; observation_enabled?: boolean | number;
}
export interface ConcernProblem {
  id: string; title: string; category: string; description: string;
  observation_supported: boolean; observation_label: string; unit: string;
}
export interface CandidateEvent {
  id: number; kind: string; window_start: string; window_end: string;
  observed_days: number; covered_min: number; summary: string; status: string;
}
export interface RelatedKnowledge { id: string; title: string; body: string; source: string; review_status: string }
export interface CheckPrompt {
  id: number; rule_id: string; rule_version: string; triggered_at: string;
  message: string; status: string; facts: Record<string, number | string>;
  rule_reviewed?: boolean; knowledge?: RelatedKnowledge[];
}
export interface ItemsPage<T> { items: T[]; pagination: PageMeta }
export const CONCERN_STATUS: Record<string, { label: string; tone: "info" | "notice" | "neutral" }> = {
  observing: { label: "跟进中", tone: "info" }, professional: { label: "专业跟进中", tone: "notice" }, archived: { label: "已归档", tone: "neutral" },
};
export const EVENT_STATUS: Record<string, string> = { pending: "待确认", confirmed: "已确认", dismissed: "识别有误" };
export function consultConcernRoute(concernId?: number, promptId?: number) {
  const query = new URLSearchParams();
  if (concernId) query.set("concern", String(concernId));
  if (promptId) query.set("prompt", String(promptId));
  return `/consult${query.size ? `?${query}` : ""}`;
}
