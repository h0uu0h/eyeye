import {
  Alert,
  Badge,
  Button,
  Container,
  Conversation,
  ConversationContent,
  Dialog,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  EmptyState,
  Icon,
  Inline,
  Input,
  Markdown,
  Message,
  MessageContent,
  PromptInput,
  PromptInputActions,
  PromptInputSubmit,
  PromptInputTextarea,
  type RunPhase,
  RunStatus,
  Sheet,
  Text,
  type TurnBlock,
  resolveRunPhase,
} from "@airjelly/react";
import {
  type FormEvent,
  type KeyboardEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import { EYEYE_LOGO_URL } from "./brand";
import { renderMarkdown } from "./markdown";
import { AUDIENCE_LABEL, type Audience } from "./model";
import { ToolBody, hasRichResult, toolLabel } from "./tools";
import { TurnView } from "./turn";

type ToolStatus = "running" | "completed" | "error";

interface ReasoningStep {
  id: number;
  kind: "reasoning";
  text: string;
}

interface ToolStep {
  id: number;
  kind: "tool";
  callId: string | null;
  name: string;
  status: ToolStatus;
  arguments: unknown;
  preview?: unknown;
  hasResult: boolean;
}

type AssistantStep = ReasoningStep | ToolStep;

interface UserMessage {
  id: number;
  role: "user";
  content: string;
}

interface AssistantMessage {
  id: number;
  role: "assistant";
  content: string;
  steps: AssistantStep[];
  pending: boolean;
  startedAt: number;
  failure?: { message: string; prompt: string };
}

type ChatMessage = UserMessage | AssistantMessage;

interface StreamEvent {
  type: "reasoning" | "tool_call" | "tool_result" | "reply" | "error";
  text?: string;
  name?: string;
  call_id?: string | null;
  arguments?: unknown;
  preview?: unknown;
  ok?: boolean;
  content?: string;
  session_id?: string;
  conversation_id?: string;
  message?: string;
  code?: string;
}

interface ConversationSummary {
  id: string;
  audience: Audience;
  title: string;
  created_at: string;
  updated_at: string;
  message_count: number;
}

interface PersistedMessage {
  id: number;
  role: "user" | "assistant";
  content: string;
  steps: StreamEvent[];
  created_at: string;
}

interface ConversationDetail {
  id: string;
  audience: Audience;
  title: string;
  created_at: string;
  updated_at: string;
  messages: PersistedMessage[];
}

const PROMPTS: Record<Audience, string[]> = {
  doctor: ["总结这个儿童最近两周的用眼数据", "眨眼与视距数据有什么需要留意", "帮我准备家长沟通要点"],
  parent: ["帮我解读孩子最近一周的用眼档案", "哪些变化值得继续观察", "怎样和孩子一起改进用眼习惯"],
  child: ["我今天的护眼任务是什么", "为什么要多眨眼", "20-20-20 怎么做"],
};
const ACTIVE_CONVERSATION_KEY = "eyeye-active-conversation";

function toBlocks(message: AssistantMessage): TurnBlock[] {
  const blocks: TurnBlock[] = message.steps.map((step) => step.kind === "reasoning"
    ? { type: "thinking", content: <Markdown tone="quiet">{renderMarkdown(step.text)}</Markdown> }
    : {
      type: "tool",
      name: toolLabel(step.name),
      status: step.status,
      rich: step.status === "completed" && hasRichResult(step.name, step.preview),
      output: (
        <ToolBody
          name={step.name}
          args={step.arguments}
          preview={step.preview}
          hasResult={step.hasResult}
        />
      ),
    });
  if (message.content) {
    blocks.push({ type: "text", content: <Markdown>{renderMarkdown(message.content)}</Markdown> });
  }
  return blocks;
}

function hydrateSteps(events: StreamEvent[]): AssistantStep[] {
  let stepId = 1;
  const steps: AssistantStep[] = [];
  for (const event of events) {
    if (event.type === "reasoning") {
      steps.push({ id: stepId++, kind: "reasoning", text: event.text ?? "" });
    } else if (event.type === "tool_call") {
      steps.push({
        id: stepId++,
        kind: "tool",
        callId: event.call_id ?? null,
        name: event.name ?? "tool",
        status: "running",
        arguments: event.arguments,
        hasResult: false,
      });
    } else if (event.type === "tool_result") {
      const index = steps.findIndex((step) => step.kind === "tool" && (
        event.call_id ? step.callId === event.call_id : step.status === "running"
      ));
      const step = steps[index];
      if (index >= 0 && step?.kind === "tool") {
        steps[index] = {
          ...step,
          status: event.ok === false ? "error" : "completed",
          preview: event.preview,
          hasResult: true,
        };
      }
    }
  }
  return steps;
}

function hydrateMessages(messages: PersistedMessage[]): ChatMessage[] {
  return messages.map((message) => message.role === "user"
    ? { id: message.id, role: "user", content: message.content }
    : {
      id: message.id,
      role: "assistant",
      content: message.content,
      steps: hydrateSteps(message.steps ?? []),
      pending: false,
      startedAt: Date.parse(message.created_at) || Date.now(),
    });
}

const PHASE_LABEL: Record<RunPhase, string> = {
  retrying: "重试中",
  compacting: "整理上下文",
  tool: "正在调用",
  thinking: "正在思考",
  responding: "正在回复",
  running: "处理中",
};

function runProgress(message: AssistantMessage) {
  const last = message.steps[message.steps.length - 1];
  const activeTool = last?.kind === "tool" && last.status === "running" ? last : null;
  const phase = resolveRunPhase({
    activeTool: Boolean(activeTool),
    lastBlock: last?.kind === "reasoning" ? "thinking" : "text",
  });
  return { phase, label: PHASE_LABEL[phase], tool: activeTool ? toolLabel(activeTool.name) : undefined };
}

function ConnectionBadge({ online }: { online: boolean | null }) {
  if (online === null) return <Badge size="sm" tone="neutral">连接中</Badge>;
  return online
    ? <Badge size="sm" tone="positive">服务正常</Badge>
    : <Badge size="sm" tone="notice">服务离线</Badge>;
}

function groupLabel(timestamp: string): string {
  const value = new Date(timestamp);
  const today = new Date();
  const day = new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const todayDay = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const difference = Math.round((todayDay - day) / 86_400_000);
  if (difference <= 0) return "今天";
  if (difference === 1) return "昨天";
  if (difference < 7) return "最近 7 天";
  if (difference < 30) return "最近 30 天";
  return "更早";
}

interface SidebarProps {
  conversations: ConversationSummary[];
  activeId: string | null;
  search: string;
  disabled: boolean;
  onSearch: (value: string) => void;
  onNew: () => void;
  onSelect: (conversation: ConversationSummary) => void;
  onRename: (conversation: ConversationSummary) => void;
  onDelete: (conversation: ConversationSummary) => void;
}

function ConversationSidebar({
  conversations,
  activeId,
  search,
  disabled,
  onSearch,
  onNew,
  onSelect,
  onRename,
  onDelete,
}: SidebarProps) {
  const normalizedSearch = search.trim().toLowerCase();
  const filtered = conversations.filter((conversation) => (
    !normalizedSearch || conversation.title.toLowerCase().includes(normalizedSearch)
  ));
  const groups = filtered.reduce<Map<string, ConversationSummary[]>>((result, conversation) => {
    const label = groupLabel(conversation.updated_at);
    result.set(label, [...(result.get(label) ?? []), conversation]);
    return result;
  }, new Map());

  return (
    <div className="eyeye-sidebar__content">
      <div className="eyeye-sidebar__brand">
        <Text as="span" variant="text-s" weight="semibold">EyeEye 助手</Text>
      </div>

      <Button
        variant="secondary"
        size="sm"
        icon={<Icon name="pencil-simple" size="s" />}
        className="eyeye-new-chat"
        disabled={disabled}
        onClick={onNew}
      >
        新对话
      </Button>

      <Input
        type="search"
        size="sm"
        variant="outline"
        label="搜索对话"
        placeholder="搜索对话"
        prefix={<Icon name="magnifying-glass" size="s" tone="tertiary" />}
        value={search}
        clearable={search.length > 0}
        onClear={() => onSearch("")}
        onChange={(event) => onSearch(event.currentTarget.value)}
      />

      <nav className="eyeye-history" aria-label="历史对话">
        {filtered.length === 0 ? (
          <Text as="p" variant="text-xs" tone="tertiary" className="eyeye-history__empty">
            {conversations.length === 0 ? "对话会在发送第一条消息后出现在这里" : "没有匹配的对话"}
          </Text>
        ) : Array.from(groups).map(([label, items]) => (
          <section key={label} className="eyeye-history-group" aria-labelledby={`history-${label}`}>
            <Text as="h2" id={`history-${label}`} variant="text-xs" tone="tertiary" weight="semibold">
              {label}
            </Text>
            <div className="eyeye-history-group__items">
              {items.map((conversation) => (
                <div
                  key={conversation.id}
                  className={`eyeye-chat-row${activeId === conversation.id ? " is-active" : ""}`}
                >
                  <Button
                    variant="quiet"
                    size="sm"
                    className="eyeye-chat-row__select"
                    disabled={disabled}
                    onClick={() => onSelect(conversation)}
                  >
                    <span className="eyeye-chat-row__copy">
                      <span>{conversation.title}</span>
                      <small>{AUDIENCE_LABEL[conversation.audience]}</small>
                    </span>
                  </Button>
                  <DropdownMenu side="right" align="start">
                    <DropdownMenuTrigger variant="quiet" size="sm" className="eyeye-chat-row__menu">
                      <Icon name="dots-three" size="s" />
                      <span className="eyeye-sr-only">管理“{conversation.title}”</span>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent label={`管理“${conversation.title}”`}>
                      <DropdownMenuItem icon="pencil-simple" onSelect={() => onRename(conversation)}>
                        重命名
                      </DropdownMenuItem>
                      <DropdownMenuItem icon="trash" danger onSelect={() => onDelete(conversation)}>
                        删除
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              ))}
            </div>
          </section>
        ))}
      </nav>

      <div className="eyeye-sidebar__footer">
        <Icon name="lock" size="s" tone="tertiary" />
        <Text as="span" variant="text-xs" tone="tertiary">对话保存在这台设备</Text>
      </div>
    </div>
  );
}

export function ChatWorkspace({ audience }: { audience: Audience }) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [activeTitle, setActiveTitle] = useState("新对话");
  const [activeAudience, setActiveAudience] = useState<Audience>(audience);
  const [input, setInput] = useState("");
  const [search, setSearch] = useState("");
  const [sending, setSending] = useState(false);
  const [loadingHistory, setLoadingHistory] = useState(true);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [online, setOnline] = useState<boolean | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [renameTarget, setRenameTarget] = useState<ConversationSummary | null>(null);
  const [renameValue, setRenameValue] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<ConversationSummary | null>(null);
  const nextId = useRef(1);
  const transcriptRef = useRef<HTMLElement>(null);

  const refreshConversations = async (): Promise<ConversationSummary[]> => {
    const response = await fetch("/conversations", { cache: "no-store" });
    if (!response.ok) throw new Error("无法读取会话列表");
    const payload = await response.json() as { conversations: ConversationSummary[] };
    setConversations(payload.conversations);
    return payload.conversations;
  };

  const loadConversation = async (conversation: ConversationSummary, closeSidebar = true) => {
    if (sending) return;
    setLoadingHistory(true);
    try {
      const response = await fetch(`/conversations/${conversation.id}`, { cache: "no-store" });
      if (!response.ok) throw new Error("无法读取会话");
      const detail = await response.json() as ConversationDetail;
      const hydrated = hydrateMessages(detail.messages);
      nextId.current = Math.max(1, ...hydrated.map((message) => message.id + 1));
      setMessages(hydrated);
      setActiveConversationId(detail.id);
      setActiveTitle(detail.title);
      setActiveAudience(detail.audience);
      setInput("");
      window.localStorage.setItem(ACTIVE_CONVERSATION_KEY, detail.id);
      if (closeSidebar) setSidebarOpen(false);
    } finally {
      setLoadingHistory(false);
    }
  };

  useEffect(() => {
    let active = true;
    const initialize = async () => {
      try {
        const items = await refreshConversations();
        if (!active) return;
        const savedId = window.localStorage.getItem(ACTIVE_CONVERSATION_KEY);
        const initial = items.find((item) => item.id === savedId) ?? items[0];
        if (initial) await loadConversation(initial, false);
        else setLoadingHistory(false);
      } catch {
        if (active) {
          setOnline(false);
          setLoadingHistory(false);
        }
      }
    };
    void initialize();
    return () => { active = false; };
    // Initialization intentionally runs once for the local single-user app.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!activeConversationId) setActiveAudience(audience);
  }, [activeConversationId, audience]);

  useEffect(() => {
    const transcript = transcriptRef.current;
    if (transcript) transcript.scrollTop = transcript.scrollHeight;
  }, [messages]);

  useEffect(() => {
    if (!sending) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [sending]);

  useEffect(() => {
    let active = true;
    const checkConnection = async () => {
      try {
        const response = await fetch("/health", { cache: "no-store" });
        if (!response.ok) throw new Error("offline");
        if (active) setOnline(true);
      } catch {
        if (active) setOnline(false);
      }
    };
    void checkConnection();
    const timer = window.setInterval(checkConnection, 15_000);
    return () => {
      active = false;
      window.clearInterval(timer);
    };
  }, []);

  const updateAssistant = (
    messageId: number,
    update: (message: AssistantMessage) => AssistantMessage,
  ) => {
    setMessages((current) => current.map((message) => (
      message.id === messageId && message.role === "assistant" ? update(message) : message
    )));
  };

  const applyStreamEvent = (messageId: number, event: StreamEvent) => {
    if (event.type === "reasoning") {
      updateAssistant(messageId, (message) => ({
        ...message,
        steps: [...message.steps, { id: nextId.current++, kind: "reasoning", text: event.text ?? "" }],
      }));
      return;
    }
    if (event.type === "tool_call") {
      updateAssistant(messageId, (message) => ({
        ...message,
        steps: [...message.steps, {
          id: nextId.current++,
          kind: "tool",
          callId: event.call_id ?? null,
          name: event.name ?? "tool",
          status: "running",
          arguments: event.arguments,
          hasResult: false,
        }],
      }));
      return;
    }
    if (event.type === "tool_result") {
      updateAssistant(messageId, (message) => {
        let matched = false;
        const steps = message.steps.map((step) => {
          if (step.kind !== "tool" || matched) return step;
          const callMatches = event.call_id ? step.callId === event.call_id : step.status === "running";
          if (!callMatches) return step;
          matched = true;
          return {
            ...step,
            status: event.ok === false ? "error" as const : "completed" as const,
            preview: event.preview,
            hasResult: true,
          };
        });
        return { ...message, steps };
      });
      return;
    }
    if (event.type === "reply") {
      updateAssistant(messageId, (message) => ({
        ...message,
        content: event.content ?? "",
        pending: false,
      }));
    }
  };

  const ensureConversation = async (text: string): Promise<string> => {
    if (activeConversationId) return activeConversationId;
    const response = await fetch("/conversations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ first_message: text, user_id: 1, audience: activeAudience }),
    });
    if (!response.ok) throw new Error("无法创建新对话");
    const conversation = await response.json() as ConversationSummary;
    setActiveConversationId(conversation.id);
    setActiveTitle(conversation.title);
    setActiveAudience(conversation.audience);
    setConversations((current) => [conversation, ...current]);
    window.localStorage.setItem(ACTIVE_CONVERSATION_KEY, conversation.id);
    return conversation.id;
  };

  const sendMessage = async (rawMessage: string) => {
    const text = rawMessage.trim();
    if (!text || sending) return;

    const userId = nextId.current++;
    const assistantId = nextId.current++;
    setMessages((current) => [
      ...current,
      { id: userId, role: "user", content: text },
      { id: assistantId, role: "assistant", content: "", steps: [], pending: true, startedAt: Date.now() },
    ]);
    setInput("");
    setSending(true);

    let replyReceived = false;
    try {
      const conversationId = await ensureConversation(text);
      const response = await fetch(`/conversations/${conversationId}/chat/stream`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: text, user_id: 1, audience: activeAudience }),
      });
      if (!response.ok || !response.body) {
        let detail = "请求失败，请稍后重试";
        try {
          const payload = await response.json() as { detail?: string | { message?: string } };
          detail = typeof payload.detail === "string" ? payload.detail : payload.detail?.message ?? detail;
        } catch {
          // Keep the transport-level fallback.
        }
        throw new Error(detail);
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let boundary = buffer.indexOf("\n\n");
        while (boundary !== -1) {
          const chunk = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          for (const line of chunk.split("\n")) {
            if (!line.startsWith("data: ")) continue;
            const event = JSON.parse(line.slice(6)) as StreamEvent;
            if (event.type === "error") throw new Error(event.message || "请求失败，请稍后重试");
            applyStreamEvent(assistantId, event);
            if (event.type === "reply") replyReceived = true;
          }
          boundary = buffer.indexOf("\n\n");
        }
      }
      if (!replyReceived) throw new Error("连接中断，请重试");
      const items = await refreshConversations();
      const current = items.find((item) => item.id === conversationId);
      if (current) setActiveTitle(current.title);
    } catch (error) {
      const message = error instanceof Error ? error.message : "未知错误";
      updateAssistant(assistantId, (assistant) => ({
        ...assistant,
        pending: false,
        failure: { message, prompt: text },
      }));
    } finally {
      setSending(false);
    }
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void sendMessage(input);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      event.currentTarget.form?.requestSubmit();
    }
  };

  const startNewChat = () => {
    if (sending) return;
    setMessages([]);
    setActiveConversationId(null);
    setActiveTitle("新对话");
    setActiveAudience(audience);
    setInput("");
    setSidebarOpen(false);
    window.localStorage.removeItem(ACTIVE_CONVERSATION_KEY);
  };

  const openRename = (conversation: ConversationSummary) => {
    setRenameTarget(conversation);
    setRenameValue(conversation.title);
  };

  const saveRename = async () => {
    if (!renameTarget || !renameValue.trim()) return;
    const response = await fetch(`/conversations/${renameTarget.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: renameValue.trim(), user_id: 1 }),
    });
    if (!response.ok) return;
    const updated = await response.json() as { id: string; title: string };
    setConversations((current) => current.map((conversation) => (
      conversation.id === updated.id ? { ...conversation, title: updated.title } : conversation
    )));
    if (activeConversationId === updated.id) setActiveTitle(updated.title);
    setRenameTarget(null);
  };

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    const response = await fetch(`/conversations/${deleteTarget.id}?user_id=1`, { method: "DELETE" });
    if (!response.ok) return;
    setConversations((current) => current.filter((conversation) => conversation.id !== deleteTarget.id));
    if (activeConversationId === deleteTarget.id) startNewChat();
    setDeleteTarget(null);
  };

  const sidebarProps: SidebarProps = {
    conversations,
    activeId: activeConversationId,
    search,
    disabled: sending,
    onSearch: setSearch,
    onNew: startNewChat,
    onSelect: (conversation) => { void loadConversation(conversation); },
    onRename: openRename,
    onDelete: setDeleteTarget,
  };

  return (
    <div className="eyeye-chat-shell">
      <aside className="eyeye-sidebar"><ConversationSidebar {...sidebarProps} /></aside>

      <section className="eyeye-chat-panel">
        <header className="eyeye-topbar">
          <Inline gap="s" align="center" className="eyeye-topbar__title">
            <Button
              variant="quiet"
              size="sm"
              iconOnly
              label="打开会话列表"
              icon={<Icon name="sidebar-simple" size="m" />}
              className="eyeye-mobile-menu"
              onClick={() => setSidebarOpen(true)}
            />
            <Text as="h1" variant="text-s" weight="semibold">{activeTitle}</Text>
            <Badge size="sm" tone="neutral">{AUDIENCE_LABEL[activeAudience]}</Badge>
          </Inline>
          <ConnectionBadge online={online} />
        </header>

        <main className="eyeye-transcript" ref={transcriptRef} aria-live="polite">
          <Container size="content" inset="l" className="eyeye-transcript__inner">
            {online === false ? (
              <Alert severity="warning" title="本地服务离线">页面会每 15 秒自动重试连接。</Alert>
            ) : null}

            {loadingHistory ? (
              <div className="eyeye-loading"><Text tone="tertiary">正在载入对话…</Text></div>
            ) : messages.length === 0 ? (
              <div className="eyeye-empty">
                <span className="eyeye-empty__mark" aria-hidden="true">
                  <img className="eyeye-brand-logo" src={EYEYE_LOGO_URL} alt="" />
                </span>
                <EmptyState
                  size="lg"
                  headingLevel={2}
                  title={`${AUDIENCE_LABEL[activeAudience]}端护眼助手`}
                  description="可以查询本地聚合数据、解释行为变化，并把可追溯的护眼知识带进对话。"
                  actions={PROMPTS[activeAudience].map((prompt) => (
                    <Button key={prompt} size="sm" variant="secondary" disabled={sending} onClick={() => void sendMessage(prompt)}>
                      {prompt}
                    </Button>
                  ))}
                />
              </div>
            ) : (
              <Conversation label="对话内容">
                <ConversationContent>
                  {messages.map((message) => (
                    <Message key={message.id} from={message.role}>
                      <MessageContent>
                        {message.role === "user" ? message.content : (
                          <>
                            <TurnView blocks={toBlocks(message)} settled={!message.pending && !message.failure} streaming={message.pending} />
                            {message.pending && !message.content ? (
                              <RunStatus {...runProgress(message)} placement="inline" elapsedMs={Math.max(0, now - message.startedAt)} />
                            ) : null}
                            {message.failure ? (
                              <Alert
                                severity="error"
                                title="暂时无法完成请求"
                                actions={<Button size="sm" variant="secondary" disabled={sending} onClick={() => void sendMessage(message.failure!.prompt)}>重试</Button>}
                              >
                                {message.failure.message}
                              </Alert>
                            ) : null}
                          </>
                        )}
                      </MessageContent>
                    </Message>
                  ))}
                </ConversationContent>
              </Conversation>
            )}
          </Container>
        </main>

        <footer className="eyeye-composer-wrap">
          <Container size="content" inset="l">
            <PromptInput label="发送消息" onSubmit={handleSubmit}>
              <PromptInputTextarea
                placeholder="询问护眼助手"
                label="输入问题"
                name="message"
                value={input}
                rows={2}
                disabled={sending || loadingHistory}
                onChange={(event) => setInput(event.currentTarget.value)}
                onKeyDown={handleKeyDown}
              />
              <PromptInputActions>
                <Text as="span" variant="text-xs" tone="tertiary">
                  回答仅供参考，不构成医疗诊断或治疗建议。
                </Text>
                <PromptInputSubmit label={sending ? "回复中" : "发送"} disabled={sending || loadingHistory || !input.trim()} />
              </PromptInputActions>
            </PromptInput>
          </Container>
        </footer>
      </section>

      <Sheet
        open={sidebarOpen}
        onOpenChange={setSidebarOpen}
        side="left"
        label="会话列表"
        showClose
        closeLabel="关闭会话列表"
        className="eyeye-mobile-sheet"
      >
        <ConversationSidebar {...sidebarProps} />
      </Sheet>

      <Dialog
        open={renameTarget !== null}
        onOpenChange={(open) => { if (!open) setRenameTarget(null); }}
        title="重命名对话"
        description="用一个容易识别的名称保存这段对话。"
        size="sm"
        showClose
        actions={(
          <Inline gap="s" align="center">
            <Button variant="secondary" onClick={() => setRenameTarget(null)}>取消</Button>
            <Button disabled={!renameValue.trim()} onClick={() => void saveRename()}>保存</Button>
          </Inline>
        )}
      >
        <Input label="对话名称" value={renameValue} onChange={(event) => setRenameValue(event.currentTarget.value)} />
      </Dialog>

      <Dialog
        open={deleteTarget !== null}
        onOpenChange={(open) => { if (!open) setDeleteTarget(null); }}
        title="删除这段对话？"
        description={deleteTarget ? `“${deleteTarget.title}”及其中的消息将从这台设备永久删除。` : ""}
        size="sm"
        showClose
        actions={(
          <Inline gap="s" align="center">
            <Button variant="secondary" onClick={() => setDeleteTarget(null)}>取消</Button>
            <Button tone="negative" onClick={() => void confirmDelete()}>删除</Button>
          </Inline>
        )}
      />
    </div>
  );
}
