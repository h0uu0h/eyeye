import { Badge, Button, Inline, Text } from "@airjelly/react";
import { createContext, useContext, useEffect, useState } from "react";
import { fetchForChild } from "./childScope";

export type CareStageValue = "prevention" | "risk_watch" | "myopia_control";
export interface CareStage { value: CareStageValue; set_by: string | null }

export const CARE_STAGES = {
  prevention: {
    label: "常规预防", population: "还未近视", tone: "positive",
    title: "把护眼习惯放进每一天", description: "一起安排日常休息与户外活动，留好每次检查记录。",
    primary: "安排家庭行动", section: "family-actions", familyTitle: "日常护眼行动",
    concernTitle: "日常观察与担心", planTitle: "医生的预防建议",
    archiveTitle: "日常用眼回顾", recordsTitle: "检查建档", consultTitle: "检查与咨询",
    recordsHint: "保存检查原件，逐次核对结果，为孩子建立连续的检查档案。",
    consultHint: "整理日常用眼中的疑问，带上检查记录向医生咨询。",
    question: "想了解孩子的日常用眼习惯，或为下一次检查做准备…",
    knowledgeHint: "从日常休息、亲子户外和感受表达开始。",
  },
  risk_watch: {
    label: "风险观察", population: "存在近视风险", tone: "notice",
    title: "把值得关注的变化跟进清楚", description: "记录具体表现与发生场景，结合检查资料，让医生判断下一步。",
    primary: "记录关注事项", section: "concerns", familyTitle: "观察期家庭行动",
    concernTitle: "重点关注事项", planTitle: "医生的观察建议",
    archiveTitle: "观察记录解读", recordsTitle: "检查与观察档案", consultTitle: "咨询与就诊准备",
    recordsHint: "把检查结果与日常观察放在一起回顾，保留原件和具体发生场景。",
    consultHint: "围绕一个具体变化，整理发生时间、观察记录与检查资料。",
    question: "最近注意到什么变化？从什么时候开始，通常在什么场景发生…",
    knowledgeHint: "了解如何记录担心、选择代表片段和准备就诊资料。",
  },
  myopia_control: {
    label: "近视防控", population: "已经近视", tone: "info",
    title: "落实医生方案，跟进每次复查", description: "按医生计划安排家庭行动，记录执行体验，复查前整理检查变化。",
    primary: "准备复查与沟通", section: "doctor-plan", familyTitle: "配合方案的家庭行动",
    concernTitle: "执行中的问题与感受", planTitle: "当前防控计划",
    archiveTitle: "防控记录回顾", recordsTitle: "检查与复查档案", consultTitle: "复查与医生沟通",
    recordsHint: "沿时间线回顾检查结果，复查前核对原件，并补充方案执行中的问题。",
    consultHint: "结合当前医生计划，整理执行体验和检查记录，为复查沟通做准备。",
    question: "执行医生计划时遇到了什么问题，或这次复查想重点沟通什么…",
    knowledgeHint: "了解方案落实、真实体验记录与复查准备。",
  },
} as const;

export const CareStageContext = createContext<CareStage | null>(null);
export function useCareStage() { return useContext(CareStageContext); }

export function isCareStage(value: unknown): value is CareStageValue {
  return value === "prevention" || value === "risk_watch" || value === "myopia_control";
}

// Read the existing doctor-plan contract. Changing child or a late response must
// never briefly expose another child's stage, including when the request fails.
export function useCurrentCareStage(childId: number | null, refreshKey: string) {
  const [result, setResult] = useState<{ childId: number; stage: CareStage } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const refresh = () => setRevision(value => value + 1);
    window.addEventListener("focus", refresh);
    window.addEventListener("eyeye-plan-updated", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      window.removeEventListener("eyeye-plan-updated", refresh);
    };
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    setError(null);
    if (childId === null) return;
    void fetchForChild(childId, "/loop/plan", { cache: "no-store", signal: controller.signal })
      .then(async response => {
        if (!response.ok) throw new Error("阶段暂时无法读取");
        const data = await response.json() as { plan: { stage: { value: unknown } } | null };
        if (data.plan !== null && !isCareStage(data.plan?.stage?.value)) throw new Error("阶段信息不完整");
        if (!controller.signal.aborted) setResult({ childId, stage: {
          value: data.plan ? data.plan.stage.value as CareStageValue : "prevention",
          set_by: data.plan ? "doctor" : null,
        } });
      })
      .catch(cause => { if (!controller.signal.aborted) {
        setResult(null);
        setError(cause instanceof Error ? cause.message : "阶段暂时无法读取");
      } });
    return () => controller.abort();
  }, [childId, refreshKey, revision]);
  return { stage: result?.childId === childId ? result?.stage ?? null : null, error, retry: () => setRevision(value => value + 1) };
}

export interface HeroPlan {
  doctor_record: string;
  created_at: string;
  review_at: string | null;
  parent_actions: { text: string }[];
}

// 有医生计划时，页头直接呈现医生原话与配合事项；通用阶段文案只作兜底。
export function CareStageHero({ stage, plan, onPrimary }: { stage: CareStage; plan?: HeroPlan | null; onPrimary: () => void }) {
  const config = CARE_STAGES[stage.value];
  return <section className="eyeye-care-stage" data-stage={stage.value} aria-label="当前护眼阶段">
    <div className="eyeye-care-stage__focus">
      <div>
        <Inline gap="s" align="center">
          <span className="eyeye-care-stage__chip">{stage.set_by ? "当前阶段" : "当前默认"} · {config.label}（{config.population}）</span>
          <Badge size="s" tone={config.tone}>{stage.set_by ? "医生已确认" : "尚无医生确认记录"}</Badge>
        </Inline>
        {plan ? (
          <>
            <div className="eyeye-care-stage__advice">
              <span className="eyeye-care-stage__advice-label">{config.planTitle}</span>
              <Text as="h2" variant="heading-s" weight="semibold">{plan.doctor_record}</Text>
              <span className="eyeye-care-stage__advice-meta">
                医生原文 · {plan.created_at} 确认{plan.review_at ? ` · 建议 ${plan.review_at} 前复查` : ""}
              </span>
            </div>
            {plan.parent_actions.length > 0 ? (
              <div className="eyeye-care-stage__followup">
                <Text as="h3" variant="text-s" weight="semibold">医生请家里配合做的</Text>
                <ol className="eyeye-action-list">
                  {plan.parent_actions.map((action, index) => (
                    <li key={action.text}><span>{index + 1}</span><div><strong>{action.text}</strong></div></li>
                  ))}
                </ol>
              </div>
            ) : null}
          </>
        ) : (
          <>
            <Text as="h2" variant="heading-m" weight="semibold">{config.title}</Text>
            <Text as="p" variant="text-m" tone="secondary">{config.description}</Text>
            {!stage.set_by ? <Text as="p" variant="text-s" tone="secondary">暂按常规预防展示日常功能，尚不能据此判断孩子是否近视。</Text> : null}
          </>
        )}
      </div>
      <Button onClick={onPrimary}>{config.primary}</Button>
    </div>
    <Inline gap="m" className="eyeye-care-stage__links">
      <Button size="sm" variant="quiet" onClick={() => { window.location.hash = "/records"; }}>{config.recordsTitle} →</Button>
      <Button size="sm" variant="quiet" onClick={() => { window.location.hash = "/consult"; }}>{config.consultTitle} →</Button>
    </Inline>
  </section>;
}
