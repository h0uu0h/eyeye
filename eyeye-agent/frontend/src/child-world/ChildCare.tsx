import { useEffect, useState } from "react";
import { Badge, Button, Card, CardContent, CardHeader, Inline, Input, SegmentedControl, Stack, Text } from "@airjelly/react";
import { api } from "../childScope";
import "./child-world.css";

/* 感受表达：儿童端一等入口。表达即被记录，不打分、不评判。 */

const FEELINGS: { value: string; emoji: string; label: string }[] = [
  { value: "fine", emoji: "😊", label: "眼睛舒服" },
  { value: "tired", emoji: "😪", label: "眼睛累" },
  { value: "dry", emoji: "💧", label: "眼睛干" },
  { value: "blurry", emoji: "🌫️", label: "看不清" },
  { value: "itchy", emoji: "😖", label: "眼睛痒" },
  { value: "unwilling", emoji: "🙅", label: "现在不想做" },
];

export function FeelingsCard({ feelings, onExpressed }: { feelings: string[]; onExpressed: () => void }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const express = async (feeling: string) => {
    setBusy(true);
    try {
      const result = await api<{ label: string }>("/loop/feelings", { method: "POST", body: JSON.stringify({ feeling }) });
      setMessage(`收到！「${result.label}」已经告诉爸爸妈妈了。`);
      onExpressed();
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "这次没有记下来，再点一次试试");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card>
      <CardHeader><Inline gap="s"><Text as="h2" variant="heading-xs">眼睛现在感觉怎么样？</Text>{feelings.length ? <Badge size="s" tone="neutral">今天说过 {feelings.length} 次</Badge> : null}</Inline></CardHeader>
      <CardContent>
        <Stack gap="s">
          <div className="ew-feeling-grid">
            {FEELINGS.map((feeling) => (
              <button key={feeling.value} type="button" className="ew-feeling-btn" disabled={busy} onClick={() => void express(feeling.value)}>
                <span className="ew-feeling-emoji" aria-hidden="true">{feeling.emoji}</span>
                <Text as="span" variant="text-s" weight="semibold">{feeling.label}</Text>
              </button>
            ))}
          </div>
          {message ? <Text as="p" variant="text-s" tone="secondary" aria-live="polite">{message}</Text> : null}
          {feelings.length > 0 ? <Text as="p" variant="text-xs" tone="tertiary">今天已经表达过：{feelings.join("、")}</Text> : <Text as="p" variant="text-xs" tone="tertiary">随时点一下，告诉家人你的感觉。说「现在不想做」也完全可以。</Text>}
        </Stack>
      </CardContent>
    </Card>
  );
}

/* 周回顾：阶段二起的观察节点，儿童配合的简短主观回顾。 */

interface ReviewQuestion { id: string; text: string; options: { value: string; label: string }[] }
interface ReviewAnswer { id: string; text: string; value: string | null; label: string | null }
interface ReviewState {
  available: boolean; week_start: string; done: boolean;
  review: { week_start: string; created_at: string; answers: ReviewAnswer[]; note: string | null } | null;
  questions: ReviewQuestion[];
}

export function WeeklyReviewCard() {
  const [state, setState] = useState<ReviewState | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reload = async () => {
    try { setState(await api<ReviewState>("/loop/child/review")); setError(null); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "回顾没有加载出来"); }
  };
  useEffect(() => { void reload(); }, []);

  if (!state || !state.available) return null;

  const submit = async () => {
    setBusy(true);
    try {
      await api("/loop/child/review", { method: "POST", body: JSON.stringify({ ...answers, note: note.trim() || null }) });
      await reload();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "这次没有交上，再试一次吧");
    } finally {
      setBusy(false);
    }
  };
  const ready = state.questions.every((question) => answers[question.id]);

  return (
    <Card>
      <CardHeader><Inline gap="s"><Text as="h2" variant="heading-xs">本周和眼睛聊一聊</Text><Badge size="s" tone={state.done ? "positive" : "info"}>{state.done ? "本周完成" : "1 分钟"}</Badge></Inline></CardHeader>
      <CardContent>
        {state.done && state.review ? (
          <Stack gap="s">
            <Text variant="text-s" tone="secondary">这周的回顾做完啦，说的话已经放进你的档案里。</Text>
            {state.review.answers.map((answer) => (
              <div key={answer.id} className="ew-review-row">
                <Text as="span" variant="text-xs" tone="tertiary">{answer.text}</Text>
                <Badge size="s" tone="neutral">{answer.label ?? "—"}</Badge>
              </div>
            ))}
            {state.review.note ? <Text as="p" variant="text-s">「{state.review.note}」</Text> : null}
          </Stack>
        ) : (
          <Stack gap="m">
            <Text variant="text-s" tone="secondary">每周和眼睛聊一次，说说这周的感觉。没有对错，说真话就好。</Text>
            {state.questions.map((question) => (
              <Stack key={question.id} gap="xs">
                <Text as="p" variant="text-s" weight="semibold">{question.text}</Text>
                <SegmentedControl label={question.text} size="sm" value={answers[question.id] ?? ""} onChange={(value) => setAnswers((current) => ({ ...current, [question.id]: value }))} options={question.options.map((option) => ({ value: option.value, label: option.label }))} />
              </Stack>
            ))}
            <Input label="还想说一句吗？（可以不填）" size="sm" value={note} placeholder="比如：上体育课的时候看黑板有点花" onChange={(event) => setNote(event.target.value.slice(0, 120))} />
            {error ? <Text as="p" variant="text-s" tone="secondary">{error}</Text> : null}
            <Inline gap="s"><Button size="sm" disabled={busy || !ready} onClick={() => void submit()}>说完啦，交给爸爸妈妈</Button></Inline>
          </Stack>
        )}
      </CardContent>
    </Card>
  );
}
