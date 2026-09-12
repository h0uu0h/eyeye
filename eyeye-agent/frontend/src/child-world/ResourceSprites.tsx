import { useEffect, useRef } from "react";
import { renderResource, type TerrainResource } from "./pixel/terrain-resources";
import type { LightDirection } from "./pixel/terrain-renderer";
import { drawExplorerSprite } from "./pixel/explorer-sprite";
import type { Facing } from "./pixel/explorer";

// Draw at the source's native resolution, then enlarge with nearest-neighbor sampling.
export function ResourceSprite({ resource, scale = 2, rotation = 0, lightDirection = 0 }: {
  resource: TerrainResource; scale?: number; rotation?: number; lightDirection?: LightDirection;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!;
    const native = document.createElement("canvas");
    native.width = native.height = 64;
    renderResource(native.getContext("2d")!, resource, rotation, lightDirection);
    const draw = () => {
      const box = canvas.getBoundingClientRect();
      if (!box.width || !box.height) return;
      canvas.width = Math.round(box.width * (window.devicePixelRatio || 1));
      canvas.height = Math.round(box.height * (window.devicePixelRatio || 1));
      const ctx = canvas.getContext("2d")!;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(native, 0, 0, canvas.width, canvas.height);
    };
    const observer = new ResizeObserver(draw);
    observer.observe(canvas); draw();
    return () => observer.disconnect();
  }, [resource, scale, rotation, lightDirection]);
  return <canvas ref={ref} width={64} height={64} style={{ width: 64 * scale, height: 64 * scale }}
    className="ew-resource-sprite" role="img" aria-label={`${resource.name} ${resource.id} 像素预览`} />;
}

export function CharacterSprite({ facing = "south", walking = false, scale = 4 }: { facing?: Facing; walking?: boolean; scale?: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!;
    const native = document.createElement("canvas");
    native.width = native.height = 32;
    const nativeContext = native.getContext("2d")!;
    let frame = 0, last = -1;
    const motion = !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const draw = (time: number) => {
      const phase = walking && motion ? Math.floor(time / 100) % 8 : -1;
      if (last !== phase || !time) {
        last = phase;
        const box = canvas.getBoundingClientRect();
        canvas.width = Math.round(box.width * (window.devicePixelRatio || 1));
        canvas.height = Math.round(box.height * (window.devicePixelRatio || 1));
        nativeContext.clearRect(0, 0, 32, 32);
        drawExplorerSprite(nativeContext, 16, 28, facing, phase);
        const ctx = canvas.getContext("2d")!;
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(native, 0, 0, canvas.width, canvas.height);
      }
      if (walking && motion) frame = requestAnimationFrame(draw);
    };
    draw(0);
    return () => cancelAnimationFrame(frame);
  }, [facing, walking, scale]);
  return <canvas ref={ref} width={32} height={32} style={{ width: 32 * scale, height: 32 * scale }}
    className="ew-resource-sprite" role="img" aria-label={`阿苔角色 · ${facing} · ${walking ? "行走动画" : "站立"}`} />;
}
