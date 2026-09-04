/** Chinese-labelled turn rendering built on Loom's turn model. */

import {
  Reasoning,
  RunSummary,
  Stack,
  ToolCall,
  ToolGroup,
  type TurnBlock,
  type TurnItem,
  buildTurn,
  settleTurn,
} from "@airjelly/react";
import { Fragment, type ReactNode } from "react";

const STATUS_LABEL = {
  running: "运行中",
  completed: "已完成",
  "needs-approval": "待确认",
  error: "失败",
} as const;

function stats(blocks: readonly TurnBlock[]) {
  const tools = blocks.filter((block) => block.type === "tool").length;
  const thoughts = blocks.filter((block) => block.type === "thinking").length;
  return [
    ...(tools > 0 ? [{ label: "次工具调用", count: tools }] : []),
    ...(thoughts > 0 ? [{ label: "段思考", count: thoughts }] : []),
  ];
}

function renderItems(items: readonly TurnItem[], streaming: boolean): ReactNode[] {
  return items.map((item, index) => {
    const last = index === items.length - 1;
    if (item.kind === "thinking") {
      return (
        <Reasoning key={`t${index}`} label="思考" streaming={streaming && last}>
          {item.block.content}
        </Reasoning>
      );
    }
    if (item.kind === "text") return <Fragment key={`x${index}`}>{item.block.content}</Fragment>;

    const calls = item.blocks.map((block, position) => (
      <ToolCall
        key={position}
        name={block.name}
        status={block.status}
        statusLabel={STATUS_LABEL[block.status]}
      >
        {block.output}
      </ToolCall>
    ));
    if (item.blocks.length === 1) return <Fragment key={`g${index}`}>{calls}</Fragment>;

    const failed = item.blocks.filter((block) => block.status === "error").length;
    return (
      <ToolGroup
        key={`g${index}`}
        label={failed > 0 ? `${item.blocks[0].name}（${failed} 个失败）` : item.blocks[0].name}
        prominence={item.prominence}
        done={item.blocks.filter((block) => block.status === "completed").length}
        total={item.blocks.length}
      >
        {calls}
      </ToolGroup>
    );
  });
}

export interface TurnViewProps {
  blocks: readonly TurnBlock[];
  /** Fold reasoning and finished tool calls into one summary row. */
  settled?: boolean;
  streaming?: boolean;
}

export function TurnView({ blocks, settled = false, streaming = false }: TurnViewProps) {
  if (!settled) {
    return <Stack gap="s">{renderItems(buildTurn(blocks), streaming)}</Stack>;
  }

  const { process, inline } = settleTurn(blocks);
  return (
    <Stack gap="s">
      {process.length > 0 ? (
        <RunSummary label="过程" stats={stats(process)}>
          <Stack gap="s">{renderItems(buildTurn(process), false)}</Stack>
        </RunSummary>
      ) : null}
      {renderItems(buildTurn(inline), false)}
    </Stack>
  );
}
