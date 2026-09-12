import { Stack, Text } from "@airjelly/react";

export interface BehaviorCoverage {
  sufficient?: boolean;
  covered_min?: number;
  covered_days?: number;
  coverage_rate?: number;
  message?: string;
}

export function BehaviorQualityNotice({ coverage, message }: { coverage?: BehaviorCoverage; message?: string }) {
  return <Stack gap="xs">
    <Text as="p" variant="text-s" tone="secondary">
      {message ?? coverage?.message ?? (coverage?.sufficient ? "仅统计覆盖充分的有效观察记录。" : "有效观察不足，暂不生成摄像头行为统计或趋势。")}
    </Text>
    {coverage ? <Text as="p" variant="text-xs" tone="tertiary">
      有效观察 {coverage.covered_days ?? 0} 天 · {coverage.covered_min ?? 0} 分钟 · 覆盖率 {Math.round((coverage.coverage_rate ?? 0) * 100)}%
    </Text> : null}
  </Stack>;
}
