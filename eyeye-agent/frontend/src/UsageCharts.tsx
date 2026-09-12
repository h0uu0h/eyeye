import { useEffect, useRef, useState } from "react";

/** 家长端可视化面板用的轻量 SVG 图表。颜色全部走 CSS 变量，跟随主题。
 *  图表按容器实际像素宽度渲染（ResizeObserver），文字与描边不随窗口缩放。 */

function useMeasuredWidth(): [React.RefObject<HTMLDivElement | null>, number] {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      setWidth(entries[0]?.contentRect.width ?? 0);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

export interface DailyScreenDatum {
  date: string;
  totalMin: number;
  longestMin: number;
  sessionCount: number;
}

function formatMinutes(value: number | null | undefined): string {
  if (value === undefined || value === null) return "—";
  if (value < 60) return `${Math.round(value)} 分钟`;
  return `${Math.floor(value / 60)} 小时 ${Math.round(value % 60)} 分`;
}

function pickStep(max: number): number {
  for (const step of [15, 30, 60, 120, 180, 240]) {
    if (max / step <= 4) return step;
  }
  return 300;
}

function roundedBarPath(x: number, y: number, w: number, h: number, r: number): string {
  const rr = Math.min(r, w / 2, h);
  return [
    `M${x},${y + h}`,
    `L${x},${y + rr}`,
    `Q${x},${y} ${x + rr},${y}`,
    `L${x + w - rr},${y}`,
    `Q${x + w},${y} ${x + w},${y + rr}`,
    `L${x + w},${y + h}`,
    "Z",
  ].join(" ");
}

const CHART_H = 172;
const PAD = { top: 22, right: 12, bottom: 22, left: 38 };

/** 近 N 天每日屏幕时长柱状图：日均虚线参考、峰值直接标注、逐日悬停提示。 */
export function DailyScreenChart({ data, average }: {
  data: readonly DailyScreenDatum[];
  average: number | null | undefined;
}) {
  const [containerRef, measuredWidth] = useMeasuredWidth();
  const [hovered, setHovered] = useState<number | null>(null);
  if (!data.length) return null;

  const width = Math.max(measuredWidth, 320);
  const plotW = width - PAD.left - PAD.right;
  const plotH = CHART_H - PAD.top - PAD.bottom;
  const rawMax = Math.max(...data.map((d) => d.totalMin), average ?? 0, 1);
  const step = pickStep(rawMax);
  const yMax = Math.max(step, Math.ceil(rawMax / step) * step);
  const ticks: number[] = [];
  for (let t = step; t <= yMax; t += step) ticks.push(t);
  const yFor = (value: number) => PAD.top + plotH - (value / yMax) * plotH;

  const slot = plotW / data.length;
  const barW = Math.max(6, Math.min(20, slot * 0.5));
  const xFor = (index: number) => PAD.left + slot * index + (slot - barW) / 2;
  const peakIndex = data.reduce((best, d, i) => (d.totalMin > data[best].totalMin ? i : best), 0);
  const labelEvery = data.length > 20 ? 4 : data.length > 10 ? 2 : 1;
  const hoveredDatum = hovered === null ? null : data[hovered];

  return (
    <div className="eyeye-chart" ref={containerRef}>
      {measuredWidth > 0 ? (
        <svg
          width={width}
          height={CHART_H}
          role="img"
          aria-label={`近 ${data.length} 天每日屏幕时长柱状图`}
          onMouseLeave={() => setHovered(null)}
        >
          {ticks.map((t) => (
            <g key={t}>
              <line x1={PAD.left} x2={width - PAD.right} y1={yFor(t)} y2={yFor(t)} className="eyeye-chart__grid" />
              <text x={PAD.left - 8} y={yFor(t) + 4} textAnchor="end" className="eyeye-chart__axis-label">
                {t >= 60 ? `${t / 60}h` : `${t}m`}
              </text>
            </g>
          ))}
          <line x1={PAD.left} x2={width - PAD.right} y1={yFor(0)} y2={yFor(0)} className="eyeye-chart__baseline" />

          {data.map((d, i) => {
            const h = Math.max(2, (d.totalMin / yMax) * plotH);
            return (
              <path
                key={d.date}
                d={roundedBarPath(xFor(i), yFor(0) - h, barW, h, 3)}
                className={`eyeye-chart__bar${hovered === i ? " is-hovered" : ""}`}
              />
            );
          })}

          {average ? (
            <g>
              <line x1={PAD.left} x2={width - PAD.right} y1={yFor(average)} y2={yFor(average)} className="eyeye-chart__reference" />
              <text x={width - PAD.right} y={yFor(average) - 5} textAnchor="end" className="eyeye-chart__reference-label">
                日均 {formatMinutes(average)}
              </text>
            </g>
          ) : null}

          {hovered !== peakIndex ? (
            <text
              x={Math.min(xFor(peakIndex) + barW / 2, width - 70)}
              y={Math.max(yFor(data[peakIndex].totalMin) - 6, 10)}
              textAnchor="middle"
              className="eyeye-chart__peak-label"
            >
              峰值 {formatMinutes(data[peakIndex].totalMin)}
            </text>
          ) : null}

          {data.map((d, i) => (
            <text
              key={d.date}
              x={PAD.left + slot * i + slot / 2}
              y={CHART_H - 7}
              textAnchor="middle"
              className="eyeye-chart__axis-label"
              opacity={i % labelEvery === 0 ? 1 : 0}
            >
              {d.date.slice(5)}
            </text>
          ))}

          {data.map((d, i) => (
            <rect
              key={d.date}
              x={PAD.left + slot * i}
              y={PAD.top}
              width={slot}
              height={plotH}
              fill="transparent"
              onMouseEnter={() => setHovered(i)}
            />
          ))}
        </svg>
      ) : null}

      {hoveredDatum ? (
        <div
          className="eyeye-chart__tooltip"
          style={{ left: Math.min(Math.max(PAD.left + slot * hovered! + slot / 2, 90), width - 90) }}
          role="status"
        >
          <strong>{hoveredDatum.date}</strong>
          <span>屏幕时长 {formatMinutes(hoveredDatum.totalMin)}</span>
          <span>最长连续 {formatMinutes(hoveredDatum.longestMin)}</span>
          <span>使用 {hoveredDatum.sessionCount} 段</span>
        </div>
      ) : null}
    </div>
  );
}

export interface TrendPoint {
  date: string;
  value: number | null;
}

const TREND_H = 72;
const TREND_PAD = { top: 14, right: 56, bottom: 6, left: 4 };

/** 行为信号的小型趋势线：2px 线、末端标值，可带一条虚线参考线。 */
export function MiniTrend({ title, unit, data, reference, referenceLabel }: {
  title: string;
  unit: string;
  data: readonly TrendPoint[];
  reference?: number;
  referenceLabel?: string;
}) {
  const [containerRef, measuredWidth] = useMeasuredWidth();
  const points = data.filter((p): p is { date: string; value: number } => p.value !== null);
  if (points.length < 2) {
    return (
      <div className="eyeye-minitrend">
        <div className="eyeye-minitrend__head"><span>{title}</span><small>暂无足够趋势数据</small></div>
      </div>
    );
  }

  const width = Math.max(measuredWidth, 200);
  const plotW = width - TREND_PAD.left - TREND_PAD.right;
  const plotH = TREND_H - TREND_PAD.top - TREND_PAD.bottom;
  const values = points.map((p) => p.value);
  const domainMin = Math.min(...values, reference ?? Infinity);
  const domainMax = Math.max(...values, reference ?? -Infinity);
  const span = Math.max(domainMax - domainMin, 1);
  const lo = domainMin - span * 0.15;
  const hi = domainMax + span * 0.15;
  const indexByDate = new Map(data.map((p, i) => [p.date, i]));
  const xFor = (date: string) => TREND_PAD.left + ((indexByDate.get(date) ?? 0) / Math.max(data.length - 1, 1)) * plotW;
  const yFor = (value: number) => TREND_PAD.top + plotH - ((value - lo) / (hi - lo)) * plotH;
  const path = data.map((p, i) => p.value === null ? "" : `${i === 0 || data[i - 1].value === null ? "M" : "L"}${xFor(p.date).toFixed(1)},${yFor(p.value).toFixed(1)}`).join(" ");
  const last = points[points.length - 1];
  const latest = Math.round(last.value * 10) / 10;

  return (
    <div className="eyeye-minitrend" ref={containerRef}>
      <div className="eyeye-minitrend__head">
        <span>{title}</span>
        {reference !== undefined && referenceLabel ? <small>{referenceLabel}</small> : null}
      </div>
      {measuredWidth > 0 ? (
        <svg width={width} height={TREND_H} role="img" aria-label={`${title}趋势，最新 ${latest} ${unit}`}>
          {reference !== undefined ? (
            <line x1={TREND_PAD.left} x2={width - TREND_PAD.right} y1={yFor(reference)} y2={yFor(reference)} className="eyeye-chart__reference" />
          ) : null}
          <path d={path} className="eyeye-minitrend__line" />
          <circle cx={xFor(last.date)} cy={yFor(last.value)} r={3.5} className="eyeye-minitrend__dot" />
          <text x={xFor(last.date) + 8} y={yFor(last.value) + 4} className="eyeye-minitrend__value">
            {latest} {unit}
          </text>
        </svg>
      ) : null}
    </div>
  );
}

/** 应用构成横向占比条。 */
export function AppShareBars({ entries, totalMin }: {
  entries: readonly (readonly [string, number])[];
  totalMin: number;
}) {
  if (!entries.length) return null;
  const max = Math.max(...entries.map(([, value]) => value), 1);
  return (
    <div className="eyeye-share-bars">
      {entries.map(([name, value]) => (
        <div className="eyeye-share-bar" key={name}>
          <div>
            <span className="eyeye-share-bar__name">{name}</span>
            <span className="eyeye-share-bar__value">
              {formatMinutes(value)}{totalMin > 0 ? ` · ${Math.round((value / totalMin) * 100)}%` : ""}
            </span>
          </div>
          <span className="eyeye-share-bar__track"><i style={{ width: `${Math.max(4, (value / max) * 100)}%` }} /></span>
        </div>
      ))}
    </div>
  );
}
