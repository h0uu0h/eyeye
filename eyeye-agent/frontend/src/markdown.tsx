/** Minimal Markdown-to-React rendering for model replies and reasoning text. */

import type { ReactNode } from "react";

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const pattern = /(\*\*[^*]+\*\*|\[[^\]]+\]\(https?:\/\/(?:[^()\s]+|\([^()\s]*\))+\))/g;
  const nodes: ReactNode[] = [];
  let cursor = 0;
  let index = 0;

  for (const match of text.matchAll(pattern)) {
    const start = match.index ?? 0;
    if (start > cursor) nodes.push(text.slice(cursor, start));
    const token = match[0];
    if (token.startsWith("**")) {
      nodes.push(<strong key={`${keyPrefix}-strong-${index}`}>{token.slice(2, -2)}</strong>);
    } else {
      const labelEnd = token.indexOf("](");
      const href = token.slice(labelEnd + 2, -1);
      nodes.push(
        <a key={`${keyPrefix}-link-${index}`} href={href} target="_blank" rel="noreferrer">
          {token.slice(1, labelEnd)}
        </a>,
      );
    }
    cursor = start + token.length;
    index += 1;
  }
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return nodes;
}

export function renderMarkdown(text: string): ReactNode[] {
  const lines = text.split("\n");
  const blocks: ReactNode[] = [];

  for (let index = 0; index < lines.length;) {
    const line = lines[index] ?? "";
    if (!line.trim()) {
      index += 1;
      continue;
    }

    const unordered = line.match(/^\s*[-*]\s+(.+)/);
    const ordered = line.match(/^\s*\d+[.)]\s+(.+)/);
    if (unordered || ordered) {
      const orderedList = Boolean(ordered);
      const items: ReactNode[] = [];
      while (index < lines.length) {
        const candidate = lines[index] ?? "";
        const item = orderedList
          ? candidate.match(/^\s*\d+[.)]\s+(.+)/)
          : candidate.match(/^\s*[-*]\s+(.+)/);
        if (!item) break;
        items.push(<li key={`item-${index}`}>{renderInline(item[1], `item-${index}`)}</li>);
        index += 1;
      }
      blocks.push(
        orderedList
          ? <ol key={`list-${index}`}>{items}</ol>
          : <ul key={`list-${index}`}>{items}</ul>,
      );
      continue;
    }

    const heading = line.match(/^(#{1,3})\s+(.+)/);
    if (heading) {
      const content = renderInline(heading[2], `heading-${index}`);
      if (heading[1].length === 1) blocks.push(<h1 key={`heading-${index}`}>{content}</h1>);
      else if (heading[1].length === 2) blocks.push(<h2 key={`heading-${index}`}>{content}</h2>);
      else blocks.push(<h3 key={`heading-${index}`}>{content}</h3>);
      index += 1;
      continue;
    }

    blocks.push(<p key={`paragraph-${index}`}>{renderInline(line, `paragraph-${index}`)}</p>);
    index += 1;
  }

  return blocks;
}
