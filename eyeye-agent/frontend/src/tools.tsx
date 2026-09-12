/** Loom-rendered views for the agent's tool calls and their aggregated results. */

import {
  Alert,
  AutoGrid,
  CitationList,
  type CitationSource,
  CodeBlock,
  Disclosure,
  KeyValueList,
  type KeyValueItem,
  Metric,
  Sparkline,
  Stack,
  Text,
  useToast,
} from "@airjelly/react";
import type { ReactNode } from "react";
import { BehaviorQualityNotice, type BehaviorCoverage } from "./BehaviorQuality";
import { MiniTrend } from "./UsageCharts";

type Json = Record<string, unknown>;

const TOOL_LABEL: Record<string, string> = {
  query_usage_data: "用眼数据查询",
  query_behavior_stats: "摄像头行为统计",
  search_knowledge: "护眼知识检索",
  get_current_time: "当前时间",
};

const ARGUMENT_LABEL: Record<string, string> = {
  user_id: "用户",
  start_date: "开始日期",
  end_date: "结束日期",
  query: "检索词",
  audience: "人群",
  evidence_level: "证据等级",
};

/** Display name for a tool; unknown tools keep their raw identifier. */
export function toolLabel(name: string): string {
  return TOOL_LABEL[name] ?? name;
}

function asRecord(value: unknown): Json | null {
  if (typeof value === "string") {
    try {
      return asRecord(JSON.parse(value) as unknown);
    } catch {
      return null;
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Json;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function asList(value: unknown): Json[] {
  return Array.isArray(value) ? value.filter((item): item is Json => asRecord(item) !== null) : [];
}

function minutesText(value: unknown): string {
  const minutes = asNumber(value);
  if (minutes === null) return "—";
  if (minutes < 60) return `${Math.round(minutes)}`;
  return `${Math.floor(minutes / 60)} 时 ${Math.round(minutes % 60)}`;
}

function minutesUnit(value: unknown): string {
  const minutes = asNumber(value);
  return minutes !== null && minutes >= 60 ? "分" : "分钟";
}

function rawText(value: unknown): string {
  if (value === undefined || value === null || value === "") return "—";
  if (typeof value === "string") {
    try {
      return JSON.stringify(JSON.parse(value) as unknown, null, 2);
    } catch {
      return value;
    }
  }
  return JSON.stringify(value, null, 2) ?? String(value);
}

function CopyableCode({ code }: { code: string }) {
  const { toast } = useToast();
  const copy = (value: string) => {
    void navigator.clipboard?.writeText(value)
      .then(() => toast({ tone: "success", title: "已复制到剪贴板", duration: 3000 }))
      .catch(() => toast({ tone: "error", title: "复制失败", duration: 3000 }));
  };
  return <CodeBlock language="json" code={code} copyLabel="复制" onCopy={copy} />;
}

/** Whether a tool result renders as content, so a settled turn keeps it inline. */
export function hasRichResult(name: string, preview: unknown): boolean {
  const result = asRecord(preview);
  if (!result || result.found === false) return false;
  return name === "query_usage_data"
    || name === "query_behavior_stats"
    || (name === "search_knowledge" && asList(result.items).length > 0);
}

function periodText(result: Json): string | null {
  const period = asRecord(result.period);
  if (!period) return null;
  return `${String(period.start_date ?? "")} 至 ${String(period.end_date ?? "")}`;
}

function UsageResult({ result }: { result: Json }) {
  const daily = asList(result.daily);
  const topApps = asRecord(result.top_apps) ?? {};
  const peak = asRecord(result.highest_usage_day);
  const appItems: KeyValueItem[] = Object.entries(topApps).map(([app, minutes]) => ({
    label: app,
    value: `${minutesText(minutes)} ${minutesUnit(minutes)}`,
  }));

  return (
    <Stack gap="m">
      <AutoGrid min="compact" gap="m">
        <Metric
          label="总屏幕时长"
          value={minutesText(result.total_screen_min)}
          unit={minutesUnit(result.total_screen_min)}
        />
        <Metric
          label="日均"
          value={minutesText(result.average_daily_screen_min)}
          unit={minutesUnit(result.average_daily_screen_min)}
        />
        <Metric
          label="最长单次"
          value={minutesText(result.longest_session_min)}
          unit={minutesUnit(result.longest_session_min)}
        />
        <Metric label="会话数" value={asNumber(result.session_count) ?? "—"} unit="次" />
      </AutoGrid>
      {daily.length > 1 ? (
        <Sparkline
          variant="bar"
          data={daily.map((day) => asNumber(day.total_screen_min) ?? 0)}
          label={`每日屏幕时长 · ${daily.length} 天`}
          value={peak ? `峰值 ${String(peak.date ?? "")}` : undefined}
          extremes
        />
      ) : null}
      {appItems.length > 0 ? <KeyValueList size="sm" items={appItems} /> : null}
    </Stack>
  );
}

function BehaviorResult({ result }: { result: Json }) {
  const daily = asList(result.daily);
  const coverage = asRecord(result.coverage) as BehaviorCoverage | null;
  if (result.sufficient !== true || coverage?.sufficient !== true) {
    return <BehaviorQualityNotice coverage={coverage ?? undefined} message={typeof result.message === "string" ? result.message : undefined} />;
  }

  return (
    <Stack gap="m">
      <BehaviorQualityNotice coverage={coverage} />
      <AutoGrid min="compact" gap="m">
        <Metric
          label="有效观察"
          value={minutesText(coverage.covered_min)}
          unit={minutesUnit(coverage.covered_min)}
        />
        <Metric label="眨眼频率" value={asNumber(result.blinks_per_min) ?? "—"} unit="次/分" />
        <Metric label="平均视距" value={asNumber(result.avg_distance_cm) ?? "—"} unit="cm" />
        <Metric label="离屏休息" value={asNumber(result.break_count) ?? "—"} unit="次" />
      </AutoGrid>
      <MiniTrend title="每日眨眼频率" unit="次/分" data={daily.map(day => ({ date: String(day.date), value: asNumber(day.blinks_per_min) }))} />
      {typeof result.note === "string" ? (
        <Text as="p" variant="text-xs" tone="tertiary">{result.note}</Text>
      ) : null}
    </Stack>
  );
}

const EVIDENCE_LABEL: Record<string, string> = {
  proven: "有证据支持",
  disproven: "证据不支持",
};

/** Corpus sources carry the citation text and its URL in one string. */
function splitSource(source: string): { cite: string; href?: string } {
  const match = source.match(/https?:\/\/\S+$/);
  const text = match ? source.slice(0, match.index) : source;
  // Keep only the publication name: the row lays the origin out beside the title.
  const cite = (text.split(/[:：]/)[0] ?? "").replace(/[,，\s]+$/, "");
  return match ? { cite, href: match[0] } : { cite };
}

function KnowledgeResult({ result }: { result: Json }) {
  const sources: CitationSource[] = asList(result.items).map((item, index) => {
    const { cite, href } = splitSource(typeof item.source === "string" ? item.source : "");
    const level = typeof item.evidence_level === "string" ? item.evidence_level : "";
    const origin = [EVIDENCE_LABEL[level] ?? level, cite].filter(Boolean).join(" · ");
    return {
      index: index + 1,
      title: String(item.title ?? item.id ?? "未命名条目"),
      ...(origin ? { origin } : {}),
      ...(href ? { href } : {}),
    };
  });
  return <CitationList sources={sources} label={`命中 ${sources.length} 条资料`} />;
}

function ResultView({ name, preview }: { name: string; preview: unknown }) {
  const result = asRecord(preview);
  if (!result) return <CopyableCode code={rawText(preview)} />;

  if (result.found === false) {
    return (
      <Alert severity="info" variant="outline">
        {typeof result.message === "string" ? result.message : "没有匹配的数据"}
      </Alert>
    );
  }

  let rich: ReactNode = null;
  if (name === "query_usage_data") rich = <UsageResult result={result} />;
  else if (name === "query_behavior_stats") rich = <BehaviorResult result={result} />;
  else if (name === "search_knowledge" && asList(result.items).length > 0) {
    rich = <KnowledgeResult result={result} />;
  }

  if (!rich) return <CopyableCode code={rawText(preview)} />;

  const period = periodText(result);
  return (
    <Stack gap="s">
      {period ? <Text as="p" variant="text-xs" tone="tertiary">{period}</Text> : null}
      {rich}
      <Disclosure variant="quiet" label="原始返回">
        <CopyableCode code={rawText(preview)} />
      </Disclosure>
    </Stack>
  );
}

function ArgumentsView({ args }: { args: unknown }) {
  const record = asRecord(args);
  const flat = record
    && Object.values(record).every((value) => value === null || typeof value !== "object");
  if (!record || !flat) return <CopyableCode code={rawText(args)} />;

  const items: KeyValueItem[] = Object.entries(record).map(([key, value]) => ({
    label: ARGUMENT_LABEL[key] ?? key,
    value: value === null ? "—" : String(value),
  }));
  return <KeyValueList size="sm" orientation="horizontal" items={items} />;
}

export interface ToolBodyProps {
  name: string;
  args: unknown;
  preview: unknown;
  hasResult: boolean;
}

/** Arguments plus result for one tool call, rendered with Loom parts. */
export function ToolBody({ name, args, preview, hasResult }: ToolBodyProps) {
  return (
    <Stack gap="s">
      <Text as="span" variant="text-xs" tone="tertiary">参数 · {name}</Text>
      <ArgumentsView args={args} />
      {hasResult ? (
        <>
          <Text as="span" variant="text-xs" tone="tertiary">结果</Text>
          <ResultView name={name} preview={preview} />
        </>
      ) : null}
    </Stack>
  );
}
