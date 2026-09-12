import { useEffect, useRef, useState } from "react";
import { Badge, Button, Inline, Stack, Text } from "@airjelly/react";
import type { FaceLandmarker } from "@mediapipe/tasks-vision";
import { api, getChildId } from "./childScope";

/* 趣味化知识的交互模板：把"为什么"做成能亲手拨弄、亲身试出来的体验，而不是一段要读的字。 */

export type PlayKind = "distance" | "lookfar" | "quiz-squint" | "quiz-speakup";

/* 任务行的「为什么」入口：跳到知识中心并自动打开对应的卡片。标题需与内容库条目一致。
   peek/clear 分开，避免 StrictMode 的双重挂载把一次性读取提前消费掉。 */
let pendingKnowledgeCard: string | null = null;
export function peekKnowledgeRequest() {
  return pendingKnowledgeCard;
}
export function clearKnowledgeRequest() {
  pendingKnowledgeCard = null;
}
export function openKnowledgeForTask(taskText: string) {
  const rules: [RegExp, string][] = [
    [/出门|户外|公园|外面/, "阳光是眼睛的好朋友"],
    [/眼镜|眼药水|OK镜|阿托品/, "医生的计划像升级装备"],
    [/休息|看远|远眺/, "眼睛也要下课"],
    [/写作业|看书|读书|距离/, "一条手臂的小规则"],
  ];
  pendingKnowledgeCard = rules.find(([pattern]) => pattern.test(taskText))?.[1] ?? "眼睛也要下课";
  window.location.hash = "/knowledge";
}

interface ChallengeResult { challenge_reward: number; challenge_repeat: boolean }
function claimChallenge(id: string, success: (reward: number) => string, repeat: string) {
  return api<ChallengeResult>("/loop/child/world/challenge", { method: "POST", body: JSON.stringify({ challenge_id: id }) })
    .then(payload => payload.challenge_reward > 0 ? success(payload.challenge_reward) : repeat)
    .catch(cause => cause instanceof Error ? cause.message : "完成啦！不过奖励这次没有记上，明天再试试。");
}

/* ---------- 一条手臂：摄像头实测距离 ---------- */
/* 距离信号用双眼瞳距（两个虹膜中心的像素距离，随距离反比缩小）：它比虹膜直径大约 6 倍，
   同样的关键点抖动对结果影响小得多。绝对刻度靠"伸直手臂摸屏幕"的一次标定——
   标定后一切都是和这个孩子自己的手臂比，摄像头焦距、每个人瞳距不同的误差都被消掉。
   没标定时用平均瞳距粗估厘米数，明确标注"大约"。全部在本机浏览器里算，画面不上传。 */
const IPD_MM = 57; // 未标定时的粗估：学龄儿童平均瞳距
const FOCAL_RATIO = 0.9; // focal_px ≈ 0.9 × 画面宽度，对应约 58° 水平视场角
const HOLD_TARGET_MS = 10_000;
const GOOD_CM = 33;
const CALIB_MS = 3_000;
const calibKey = () => `eyeye-arm-ipd:${getChildId()}`;

type CameraPhase = "off" | "loading" | "live" | "done" | "error";
interface Reading { cm: number; ratio: number | null }

function CameraDistancePlay() {
  const [phase, setPhase] = useState<CameraPhase>("off");
  const [error, setError] = useState<string | null>(null);
  const [reading, setReading] = useState<Reading | null>(null);
  const [heldMs, setHeldMs] = useState(0);
  const [result, setResult] = useState<string | null>(null);
  const [calibrated, setCalibrated] = useState(() => { try { return !!window.localStorage.getItem(calibKey()); } catch { return false; } });
  const [calibLeft, setCalibLeft] = useState<number | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const landmarkerRef = useRef<FaceLandmarker | null>(null);
  const rafRef = useRef(0);
  const smoothRef = useRef<number | null>(null); // 平滑后的 瞳距/画面宽 比值
  const refNormRef = useRef<number | null>(null);
  const calibAtRef = useRef<number | null>(null);
  const heldRef = useRef(0);
  const lastTsRef = useRef(0);
  const doneRef = useRef(false);

  const stop = () => {
    cancelAnimationFrame(rafRef.current);
    streamRef.current?.getTracks().forEach(track => track.stop());
    streamRef.current = null;
    landmarkerRef.current?.close();
    landmarkerRef.current = null;
  };
  useEffect(() => stop, []);

  const start = async () => {
    stop(); // 「再来一次」重入时，先关掉上一轮的视频流和模型
    setPhase("loading"); setError(null); setResult(null);
    setHeldMs(0); heldRef.current = 0; doneRef.current = false; smoothRef.current = null;
    try { refNormRef.current = Number(window.localStorage.getItem(calibKey())) || null; } catch { refNormRef.current = null; }
    setCalibrated(refNormRef.current !== null);
    try {
      const [{ FaceLandmarker, FilesetResolver }, stream] = await Promise.all([
        import("@mediapipe/tasks-vision"),
        navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480, facingMode: "user" }, audio: false }),
      ]);
      const fileset = await FilesetResolver.forVisionTasks("/mediapipe/wasm");
      landmarkerRef.current = await FaceLandmarker.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: "/mediapipe/face_landmarker.task" },
        runningMode: "VIDEO",
        numFaces: 1,
      });
      streamRef.current = stream;
      const video = videoRef.current!;
      video.srcObject = stream;
      await video.play();
      lastTsRef.current = performance.now();
      setPhase("live");
      const tick = () => {
        rafRef.current = requestAnimationFrame(tick);
        const landmarker = landmarkerRef.current;
        if (!landmarker || video.readyState < 2) return;
        const now = performance.now();
        const dt = Math.min(200, now - lastTsRef.current);
        lastTsRef.current = now;
        const detection = landmarker.detectForVideo(video, now);
        const face = detection.faceLandmarks?.[0];
        if (!face || face.length < 478) { setReading(null); return; }
        const w = video.videoWidth, h = video.videoHeight;
        // 468/473 是左右虹膜中心：跨度大、落点稳，比虹膜直径抗抖动得多。
        const ipdNorm = Math.hypot(face[468].x - face[473].x, (face[468].y - face[473].y) * (h / w));
        if (ipdNorm < 0.005) { setReading(null); return; }
        smoothRef.current = smoothRef.current === null ? ipdNorm : smoothRef.current * 0.7 + ipdNorm * 0.3;
        const norm = smoothRef.current;
        if (calibAtRef.current !== null) {
          const left = calibAtRef.current - now;
          if (left > 0) { setCalibLeft(Math.ceil(left / 1000)); return; }
          calibAtRef.current = null; setCalibLeft(null);
          refNormRef.current = norm; setCalibrated(true);
          try { window.localStorage.setItem(calibKey(), String(norm)); } catch { /* 存不上也能玩，只是下次要重新标 */ }
        }
        const cm = Math.max(10, Math.min(99, Math.round(IPD_MM * FOCAL_RATIO / norm / 10)));
        const ratio = refNormRef.current === null ? null : refNormRef.current / norm;
        setReading({ cm, ratio });
        const good = ratio !== null ? ratio >= 0.95 : cm >= GOOD_CM;
        if (!doneRef.current && good) {
          heldRef.current = Math.min(HOLD_TARGET_MS, heldRef.current + dt);
          setHeldMs(heldRef.current);
          if (heldRef.current >= HOLD_TARGET_MS) {
            doneRef.current = true;
            setPhase("done");
            void claimChallenge("distance",
              reward => `坚持住了！+${reward} 建造点已经放进你的小世界。`,
              "坚持住了！今天的距离奖励已经领过，明天还可以再领。",
            ).then(setResult);
          }
        }
      };
      rafRef.current = requestAnimationFrame(tick);
    } catch (cause) {
      stop();
      setPhase("error");
      const name = cause instanceof Error ? cause.name : "";
      setError(name === "NotAllowedError"
        ? "摄像头没有被允许。请在系统或应用设置里允许摄像头，或者用下面的拖一拖来玩。"
        : name === "NotFoundError"
          ? "没有找到摄像头，先用下面的拖一拖来玩吧。"
          : name === "NotReadableError" || name === "TrackStartError"
            ? "摄像头正被别的程序占用，稍等一会儿再试，或者用下面的拖一拖来玩。"
            : "小模型没有准备好，先用下面的拖一拖来玩吧。");
    }
  };

  const leave = () => { stop(); setPhase("off"); setReading(null); setHeldMs(0); setCalibLeft(null); calibAtRef.current = null; };
  const calibrate = () => { calibAtRef.current = performance.now() + CALIB_MS; setCalibLeft(Math.ceil(CALIB_MS / 1000)); };
  const ratio = reading?.ratio ?? null;
  const zone = reading === null ? null
    : ratio !== null
      ? (ratio >= 0.95 ? "good" : ratio >= 0.8 ? "close" : "bad")
      : (reading.cm >= GOOD_CM ? "good" : reading.cm >= 25 ? "close" : "bad");
  const holdPct = Math.round(heldMs / HOLD_TARGET_MS * 100);

  const showCamera = phase === "live" || phase === "done";
  return (<Stack gap="s">
    {phase === "off" || phase === "error" ? <>
      <Text as="p" variant="text-s"><Text as="span" weight="semibold">来真的：</Text>打开摄像头，看看你现在离屏幕到底有多远，再挑战保持一条手臂距离 {HOLD_TARGET_MS / 1000} 秒。</Text>
      {error ? <Text as="p" variant="text-s" tone="secondary">{error}</Text> : null}
      <Inline gap="s"><Button size="sm" onClick={() => void start()}>打开摄像头量一量</Button><Badge size="s" tone="neutral">画面只在这台设备上，不会上传</Badge></Inline>
    </> : null}
    {phase === "loading" ? <Text as="p" variant="text-s" tone="secondary" aria-live="polite">正在叫醒摄像头和量距离的小模型…</Text> : null}
    {/* video 常驻挂载：start() 在 loading 阶段就要往 ref 里塞视频流，条件渲染会让 ref 为 null。 */}
    <div className="ek-camera" hidden={!showCamera}>
      <div className="ek-camera-stage">
        <video ref={videoRef} className="ek-camera-video" muted playsInline />
        <span className={`ek-camera-cm ek-camera-cm--${zone ?? "none"}`} aria-live="polite">
          {calibLeft !== null ? `${calibLeft}…` : reading === null ? "找不到你的脸～" : ratio !== null ? `你手臂的 ${Math.round(ratio * 100)}%` : `大约 ${reading.cm} 厘米`}
        </span>
      </div>
      <Stack gap="s">
        <Text as="p" variant="text-s" weight="semibold" aria-live="polite">
          {calibLeft !== null ? "保持这个姿势别动，正在记住你的一条手臂…"
            : phase === "done" ? (result ?? "坚持住了！正在记下来…")
              : reading === null ? "把脸对着屏幕，往镜头前坐一坐"
                : zone === "good" ? "就是这个距离！保持住，进度条在涨～"
                  : zone === "close" ? "还差一点点，身体再往后坐一些"
                    : "太近啦！赶紧往后退，像要够不着屏幕那样"}
        </Text>
        <div className="ek-countbar"><span style={{ width: `${holdPct}%` }} /></div>
        <Text as="p" variant="text-xs" tone="tertiary">
          {calibrated ? "已用你自己的手臂标定过，距离按你的手臂算" : `还没标定：先按平均瞳距粗略估（大约 ${GOOD_CM} 厘米算一条手臂）`} · 已坚持 {Math.floor(heldMs / 1000)} / {HOLD_TARGET_MS / 1000} 秒
        </Text>
        <Inline gap="s">
          {phase === "done" ? <Button size="sm" variant="secondary" onClick={() => void start()}>再来一次</Button> : null}
          {calibLeft === null && phase === "live" ? <Button size="sm" variant="secondary" onClick={calibrate}>{calibrated ? "重新标一条手臂" : "标定：伸直手臂摸到屏幕，点这里"}</Button> : null}
          <Button size="sm" variant="quiet" onClick={leave}>关掉摄像头</Button>
        </Inline>
      </Stack>
    </div>
  </Stack>);
}

/* 拨一拨：没有摄像头时的原理演示。 */
function SliderDistanceDemo() {
  const [cm, setCm] = useState(20);
  const strain = Math.max(0, Math.min(1, (55 - cm) / 40));
  const zone = cm >= 35 ? "good" : cm >= 25 ? "close" : "bad";
  const face = zone === "good" ? "😌" : zone === "close" ? "😅" : "😫";
  const hint = zone === "good" ? "大约一条手臂远，小肌肉很放松，可以一直舒服地看。"
    : zone === "close" ? "有点近了，小肌肉开始悄悄用力。再推远一点试试？"
      : "太近啦！小肌肉一直绷着劲，很快就会喊累。";
  return (
    <>
      <div className="ek-scene" aria-hidden="true">
        <span className="ek-scene-kid">🧒</span>
        <span className="ek-scene-gap"><span className="ek-scene-line" style={{ width: `${(cm - 10) * 2.2}px` }} /></span>
        <span className="ek-scene-book">📖</span>
      </div>
      <label className="ek-slider">
        <Text as="span" variant="text-xs" tone="secondary">拖一拖，把书移远或移近：现在 {cm} 厘米</Text>
        <input type="range" min={10} max={60} step={1} value={cm} onChange={event => setCm(Number(event.target.value))} aria-label="眼睛和书的距离（厘米）" />
      </label>
      <div className="ek-meter-row">
        <span className="ek-meter-face" aria-hidden="true">{face}</span>
        <Stack gap="xs">
          <Text as="span" variant="text-xs" tone="secondary">眼睛里的小肌肉有多用力</Text>
          <div className="ek-meter" role="img" aria-label={`小肌肉用力程度 ${Math.round(strain * 100)}%`}>
            <span className={`ek-meter-fill ek-meter-fill--${zone}`} style={{ width: `${Math.max(6, strain * 100)}%` }} />
          </div>
        </Stack>
      </div>
      <Text as="p" variant="text-s" aria-live="polite">{hint}</Text>
    </>
  );
}

export function DistancePlay() {
  return (
    <div className="ek-play">
      <CameraDistancePlay />
      <div className="ek-divider" role="separator" aria-label="原理演示分隔线" />
      <SliderDistanceDemo />
    </div>
  );
}

/* 试一试：20 秒看远挑战，圆环倒计时，完成后领一次当天的建造点。 */
const LOOKFAR_MS = 20_000;
const RING_R = 52;
const RING_C = 2 * Math.PI * RING_R;

export function LookFarPlay() {
  const [phase, setPhase] = useState<"idle" | "running" | "claiming" | "done">("idle");
  const [leftMs, setLeftMs] = useState(LOOKFAR_MS);
  const [result, setResult] = useState<string | null>(null);
  const timer = useRef<number | null>(null);
  useEffect(() => () => { if (timer.current) window.clearInterval(timer.current); }, []);

  const start = () => {
    setPhase("running"); setLeftMs(LOOKFAR_MS); setResult(null);
    const startedAt = Date.now();
    timer.current = window.setInterval(() => {
      const remaining = LOOKFAR_MS - (Date.now() - startedAt);
      if (remaining > 0) { setLeftMs(remaining); return; }
      if (timer.current) window.clearInterval(timer.current);
      timer.current = null;
      setLeftMs(0); setPhase("claiming");
      void claimChallenge("lookfar",
        reward => `太棒了！+${reward} 建造点已经放进你的小世界。`,
        "完成！今天的看远奖励已经领过了，明天还可以再领。",
      ).then(message => { setResult(message); setPhase("done"); });
    }, 100);
  };
  const stopChallenge = () => {
    if (timer.current) window.clearInterval(timer.current);
    timer.current = null;
    setPhase("idle"); setLeftMs(LOOKFAR_MS);
  };

  if (phase === "idle") return (
    <div className="ek-play">
      <Text as="p" variant="text-s">找到窗外或者房间里<Text as="span" weight="semibold">最远</Text>的一样东西——一棵树、一栋楼都可以。准备好了就开始，盯着它看 {LOOKFAR_MS / 1000} 秒。</Text>
      <Inline gap="s"><Button size="sm" onClick={start}>开始看远挑战</Button><Badge size="s" tone="neutral">完成 +2 建造点</Badge></Inline>
    </div>
  );
  const seconds = Math.ceil(leftMs / 1000);
  return (
    <div className="ek-play ek-play--center">
      {phase === "running" ? <>
        <div className="ek-ring" role="img" aria-label={`还剩 ${seconds} 秒`}>
          <svg viewBox="0 0 120 120" aria-hidden="true">
            <circle className="ek-ring-track" cx="60" cy="60" r={RING_R} />
            <circle className="ek-ring-fill" cx="60" cy="60" r={RING_R} strokeDasharray={RING_C} strokeDashoffset={RING_C * leftMs / LOOKFAR_MS} />
          </svg>
          <span className="ek-ring-num" aria-live="polite">{seconds}</span>
        </div>
        <Text as="p" variant="text-s" tone="secondary" aria-live="polite">
          {seconds > 14 ? "眼睛离开屏幕，看住那个最远的东西～" : seconds > 7 ? "很好！眼睛里的小肌肉正在慢慢松开" : "快好了，再坚持一下！"}
        </Text>
        <Button size="sm" variant="quiet" onClick={stopChallenge}>先不做了</Button>
      </> : <>
        <span className="ek-count ek-pop" aria-hidden="true">🎉</span>
        <Text as="p" variant="text-s" aria-live="polite">{phase === "claiming" ? "看远完成，正在记下来…" : result}</Text>
        {phase === "done" ? <Button size="sm" variant="secondary" onClick={stopChallenge}>再来一次</Button> : null}
      </>}
    </div>
  );
}

/* 猜一猜：一道有反转感的小问题，用于信号识别类知识。答错不批评，答对讲缘由。 */
interface Quiz { question: string; options: string[]; answer: number; explain: string }
const QUIZZES: Record<string, Quiz> = {
  "quiz-squint": {
    question: "看黑板有点模糊，小明一眯眼睛就清楚多了。眯眼睛说明什么？",
    options: ["眯一眯就能把眼睛治好", "眼睛在发信号：我可能看不清了", "是个坏习惯，忍住不眯就行"],
    answer: 1,
    explain: "答对啦！眯眼确实能暂时看清一点，所以它是眼睛最诚实的报信方式。发现自己最近老眯眼，记得告诉爸爸妈妈——这是很棒的观察。",
  },
  "quiz-speakup": {
    question: "新眼镜戴着有点晕，最好怎么做？",
    options: ["忍着，戴久了总会习惯", "偷偷少戴一会儿", "告诉爸爸妈妈和医生"],
    answer: 2,
    explain: "答对啦！说出来不是抱怨，是帮医生把装备调得更合适。硬忍着或者偷偷不戴，医生就不知道计划要不要改了。",
  },
};

export function QuizPlay({ kind }: { kind: string }) {
  const quiz = QUIZZES[kind];
  const [picked, setPicked] = useState<number | null>(null);
  if (!quiz) return null;
  const correct = picked === quiz.answer;
  return (
    <div className="ek-play">
      <Text as="p" variant="text-s" weight="semibold">猜一猜：{quiz.question}</Text>
      <div className="ek-quiz-options">
        {quiz.options.map((option, index) => {
          const state = picked === null ? "" : index === quiz.answer && correct ? " is-right" : index === picked ? " is-wrong" : "";
          return <button key={option} type="button" className={`ek-quiz-option${state}`} onClick={() => setPicked(index)}>
            <Text as="span" variant="text-s">{option}</Text>
          </button>;
        })}
      </div>
      <Text as="p" variant="text-s" aria-live="polite">
        {picked === null ? "点一个你觉得对的答案。" : correct ? quiz.explain : "嗯……再想想？眼睛为什么会这样做呢，再猜一次试试。"}
      </Text>
    </div>
  );
}

export function KnowledgePlay({ kind }: { kind: PlayKind }) {
  if (kind === "distance") return <DistancePlay />;
  if (kind === "lookfar") return <LookFarPlay />;
  return <QuizPlay kind={kind} />;
}
