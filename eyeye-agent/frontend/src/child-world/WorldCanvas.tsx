'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Button, Icon } from '@airjelly/react';
import {
  worldBounds,
  pixelPolygon,
  renderWorld,
  project,
  rotate,
  type Point,
  type TerrainViewMode,
  type LightDirection,
} from './pixel/terrain-renderer';
import { HEIGHT_METERS, TERRAIN_INFO, type World } from './pixel/terrain';
import { groundHeight, explorerTile } from './pixel/explorer';
import {
  drawExplorerSprite,
  drawMapExplorerSprite,
  explorerPhase,
} from './pixel/explorer-sprite';
import { useExplorer } from './use-explorer';
import {
  sceneLayout,
  sceneTransform,
  hitTestScene,
  regionLabel,
  type TerrainRegion,
  type RegionHit,
} from './pixel/terrain-scene';

type Props = {
  regions: TerrainRegion[];
  activeId: string;
  onRegionSelect: (id: string) => void;
  zoom: number;
  onZoom: (zoom: number) => void;
  rotation: number;
  lightDirection: LightDirection;
  grid: boolean;
  vegetation: boolean;
  viewMode: TerrainViewMode;
  rawMax: number;
  selected: string | null;
  onSelect: (hit: RegionHit) => void;
  painting: boolean;
  walking: boolean;
  resetToken: number;
  onHover: (hit: RegionHit | null) => void;
};
export default function WorldCanvas(props: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const layers = useRef(
    new Map<
      string,
      {
        canvas: HTMLCanvasElement;
        front?: HTMLCanvasElement;
        world: World;
        key: string;
      }
    >(),
  );
  const spriteRef = useRef<HTMLCanvasElement | null>(null);
  const portraitRef = useRef<HTMLCanvasElement>(null);
  const activeWorld = props.regions.find((r) => r.id === props.activeId)!.world;
  const { player, destination, message, walkTo } = useExplorer(
    activeWorld,
    props.activeId,
    props.walking,
    props.rotation,
  );
  const cameraKey = `${props.activeId}:${props.resetToken}:${props.walking}`;
  const [cameraState, setCameraState] = useState({
    key: cameraKey,
    pan: { x: 0, y: 0 },
    follow: true,
  });
  const { pan, follow } = cameraState;
  if (cameraState.key !== cameraKey) {
    setCameraState({ key: cameraKey, pan: { x: 0, y: 0 }, follow: true });
  }
  const setPan = (point: Point) =>
    setCameraState((state) => ({ ...state, pan: point }));
  const setFollow = (value: boolean) =>
    setCameraState((state) => ({ ...state, follow: value }));
  const latest = useRef(props);
  useEffect(() => {
    latest.current = props;
  }, [props]);
  const [size, setSize] = useState({ width: 1000, height: 700, pixelRatio: 1 });
  const [hovered, setHovered] = useState<RegionHit | null>(null);
  const drag = useRef<{
    x: number;
    y: number;
    pan: Point;
    moved: boolean;
    paint: boolean;
    last: string | null;
  } | null>(null);
  const space = useRef(false);
  const baseCamera = useMemo(
    () => ({ ...size, zoom: props.zoom, pan, rotation: props.rotation }),
    [size, props.zoom, pan, props.rotation],
  );
  const layout = useMemo(
    () => sceneLayout(props.regions, props.rotation),
    [props.regions, props.rotation],
  );
  const baseTransform = useMemo(
    () => sceneTransform(props.regions, baseCamera),
    [props.regions, baseCamera],
  );
  const actorItem = layout.items.find(
    ({ region }) => region.id === props.activeId,
  )!;
  const transform = useMemo(() => {
    if (!props.walking || !follow || !player) return baseTransform;
    const position = project(
      ...rotate(player.x, player.y, activeWorld.size, props.rotation),
      groundHeight(activeWorld, player),
    );
    return {
      ...baseTransform,
      x:
        size.width / 2 -
        (actorItem.origin.x + position.x) * baseTransform.scale,
      y:
        size.height * 0.42 -
        (actorItem.origin.y + position.y) * baseTransform.scale,
    };
  }, [
    props.walking,
    props.rotation,
    follow,
    player,
    baseTransform,
    activeWorld,
    actorItem,
    size.width,
    size.height,
  ]);
  const camera = {
    ...baseCamera,
    pan: {
      x: pan.x + transform.x - baseTransform.x,
      y: pan.y + transform.y - baseTransform.y,
    },
  };
  const destinationPoint = destination
    ? project(
        ...rotate(
          destination.x,
          destination.y,
          activeWorld.size,
          props.rotation,
        ),
        groundHeight(activeWorld, destination),
      )
    : null;
  useEffect(() => {
    if (props.walking) {
      ref.current?.focus({ preventScroll: true });
    }
    const ctx = portraitRef.current?.getContext('2d');
    if (ctx) {
      ctx.clearRect(0, 0, 32, 32);
      drawExplorerSprite(ctx, 16, 28, 'south', -1);
    }
  }, [props.walking, props.resetToken, props.rotation]);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) =>
      setSize({
        width: entry.contentRect.width,
        height: entry.contentRect.height,
        pixelRatio: window.devicePixelRatio || 1,
      }),
    );
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const canvas = ref.current!,
      dpr = size.pixelRatio;
    if (size.width < 1 || size.height < 1) return;
    canvas.width = Math.round(size.width * dpr);
    canvas.height = Math.round(size.height * dpr);
    const ctx = canvas.getContext('2d')!;
    ctx.imageSmoothingEnabled = false;
    for (const id of layers.current.keys())
      if (!props.regions.some((r) => r.id === id)) layers.current.delete(id);
    for (const { region, bounds, origin } of layout.items) {
      const actor =
        props.walking && props.activeId === region.id ? player : null;
      const host = actor ? explorerTile(region.world, actor) : null;
      const foot = actor
        ? rotate(actor.x, actor.y, region.world.size, props.rotation)
        : null;
      const center = host
        ? rotate(host.x + 0.5, host.y + 0.5, region.world.size, props.rotation)
        : null;
      const split =
        actor && host && foot && center
          ? {
              x: host.x,
              y: host.y,
              front: false,
              objectsInFront: foot[0] + foot[1] < center[0] + center[1],
            }
          : undefined;
      const selected = props.activeId === region.id ? props.selected : null;
      const hoverKey =
        hovered?.regionId === region.id
          ? `${hovered.tile.x},${hovered.tile.y}`
          : null;
      const key = [
        props.rotation,
        props.lightDirection,
        props.grid,
        props.vegetation,
        props.viewMode,
        props.rawMax,
        selected,
        hoverKey,
        split ? `${split.x},${split.y}:${split.objectsInFront}` : '',
      ].join('|');
      let layer = layers.current.get(region.id);
      if (!layer || layer.world !== region.world || layer.key !== key) {
        const buffer = layer?.canvas ?? document.createElement('canvas');
        const b = worldBounds(region.world);
        buffer.width = b.width;
        buffer.height = b.height;
        const renderView = {
          rotation: props.rotation,
          lightDirection: props.lightDirection,
          grid: props.grid,
          vegetation: props.vegetation,
          mode: props.viewMode,
          rawMax: props.rawMax,
          selected,
          hovered: hoverKey,
        };
        renderWorld(buffer.getContext('2d')!, region.world, renderView, split);
        let front: HTMLCanvasElement | undefined;
        if (split) {
          front = layer?.front ?? document.createElement('canvas');
          front.width = b.width;
          front.height = b.height;
          renderWorld(front.getContext('2d')!, region.world, renderView, {
            ...split,
            front: true,
          });
        }
        layer = { canvas: buffer, front, world: region.world, key };
        layers.current.set(region.id, layer);
      }
      ctx.drawImage(
        layer.canvas,
        Math.round((transform.x + bounds.x * transform.scale) * dpr),
        Math.round((transform.y + bounds.y * transform.scale) * dpr),
        Math.round(bounds.width * transform.scale * dpr),
        Math.round(bounds.height * transform.scale * dpr),
      );
      if (actor && foot) {
        const sprite = spriteRef.current ?? document.createElement('canvas');
        spriteRef.current = sprite;
        if (sprite.width !== 32) {
          sprite.width = 32;
          sprite.height = 32;
        }
        const spriteCtx = sprite.getContext('2d')!;
        spriteCtx.clearRect(0, 0, 32, 32);
        drawMapExplorerSprite(
          spriteCtx,
          16,
          28,
          actor.facing,
          explorerPhase(actor),
        );
        const position = project(...foot, groundHeight(region.world, actor));
        ctx.drawImage(
          sprite,
          Math.round(
            (transform.x + (origin.x + position.x - 16) * transform.scale) *
              dpr,
          ),
          Math.round(
            (transform.y + (origin.y + position.y - 28) * transform.scale) *
              dpr,
          ),
          Math.round(32 * transform.scale * dpr),
          Math.round(32 * transform.scale * dpr),
        );
      }
      if (layer.front)
        ctx.drawImage(
          layer.front,
          Math.round((transform.x + bounds.x * transform.scale) * dpr),
          Math.round((transform.y + bounds.y * transform.scale) * dpr),
          Math.round(bounds.width * transform.scale * dpr),
          Math.round(bounds.height * transform.scale * dpr),
        );
    }
  }, [
    props.regions,
    props.activeId,
    props.selected,
    props.rotation,
    props.lightDirection,
    props.grid,
    props.vegetation,
    props.viewMode,
    props.rawMax,
    props.walking,
    player,
    size,
    hovered,
    layout,
    transform,
  ]);
  useEffect(() => {
    const canvas = ref.current!;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      latest.current.onZoom(
        Math.min(
          6,
          Math.max(0.5, latest.current.zoom * Math.exp(-e.deltaY * 0.0013)),
        ),
      );
    };
    const down = (e: KeyboardEvent) => {
      if (e.code === 'Space' && e.target === canvas) {
        space.current = true;
        e.preventDefault();
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === 'Space') space.current = false;
    };
    const blur = () => {
      space.current = false;
    };
    canvas.addEventListener('wheel', wheel, { passive: false });
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    return () => {
      canvas.removeEventListener('wheel', wheel);
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
    };
  }, []);
  const getHit = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    return hitTestScene(
      props.regions,
      camera,
      e.clientX - rect.left,
      e.clientY - rect.top,
    );
  };
  const keyOf = (hit: RegionHit | null) =>
    hit ? `${hit.regionId}:${hit.tile.x},${hit.tile.y}` : null;
  return (
    <div className="scene-canvas-wrap">
      <canvas
        ref={ref}
        className={`world-canvas ${props.painting ? 'painting' : props.walking ? 'walking' : ''}`}
        tabIndex={0}
        aria-label={
          props.walking
            ? '角色探索画布。WASD 或方向键移动，Shift 奔跑，点击地面自动寻路，拖动查看周围。'
            : `多区域地形画布，${props.regions.length} 个区域。拖动平移，滚轮缩放，方向键检查当前区域地块，回车选取。`
        }
        onContextMenu={(e) => e.preventDefault()}
        onPointerDown={(e) => {
          e.currentTarget.focus();
          e.currentTarget.setPointerCapture(e.pointerId);
          const hit = getHit(e),
            paint = props.painting && !space.current && e.button === 0;
          drag.current = {
            x: e.clientX,
            y: e.clientY,
            pan: camera.pan,
            moved: false,
            paint,
            last: keyOf(hit),
          };
          if (paint && hit) props.onSelect(hit);
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (d) {
            if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 4)
              d.moved = true;
            if (d.paint) {
              const hit = getHit(e);
              if (hit && keyOf(hit) !== d.last) {
                props.onSelect(hit);
                d.last = keyOf(hit);
              }
            } else if (d.moved) {
              setFollow(false);
              setPan({
                x: d.pan.x + e.clientX - d.x,
                y: d.pan.y + e.clientY - d.y,
              });
            }
          }
          const hit = getHit(e);
          setHovered(hit);
          if (!props.walking) props.onHover(hit);
        }}
        onPointerUp={(e) => {
          const d = drag.current;
          if (d && !d.moved && !d.paint) {
            const hit = getHit(e);
            if (hit && props.walking) {
              if (hit.regionId !== props.activeId)
                props.onRegionSelect(hit.regionId);
              else walkTo({ x: hit.tile.x + 0.5, y: hit.tile.y + 0.5 });
            } else if (hit) props.onSelect(hit);
          }
          drag.current = null;
          if (e.currentTarget.hasPointerCapture(e.pointerId))
            e.currentTarget.releasePointerCapture(e.pointerId);
        }}
        onPointerCancel={() => {
          drag.current = null;
        }}
        onLostPointerCapture={() => {
          drag.current = null;
        }}
        onPointerLeave={() => {
          setHovered(null);
          props.onHover(null);
        }}
        onKeyDown={(e) => {
          if (props.walking) return;
          const region = props.regions.find((r) => r.id === props.activeId)!;
          if (
            ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)
          ) {
            e.preventDefault();
            const current =
              hovered?.regionId === region.id
                ? `${hovered.tile.x},${hovered.tile.y}`
                : (props.selected ?? '8,8');
            const [x, y] = current.split(',').map(Number);
            const nx = Math.max(
              0,
              Math.min(
                region.world.size - 1,
                x +
                  (e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0),
              ),
            );
            const ny = Math.max(
              0,
              Math.min(
                region.world.size - 1,
                y + (e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0),
              ),
            );
            const tile = region.world.tiles.find(
              (t) => t.x === nx && t.y === ny,
            )!;
            const hit = { regionId: region.id, tile };
            setHovered(hit);
            props.onHover(hit);
          }
          if (e.key === 'Enter' && hovered?.regionId === region.id) {
            const tile = region.world.tiles.find(
              (t) => t.x === hovered.tile.x && t.y === hovered.tile.y,
            );
            if (tile) props.onSelect({ regionId: region.id, tile });
          }
        }}
      />
      {props.walking && destinationPoint && (
        <span
          className="walk-destination"
          aria-label="行走目的地"
          style={{
            left:
              transform.x +
              (actorItem.origin.x + destinationPoint.x) * transform.scale,
            top:
              transform.y +
              (actorItem.origin.y + destinationPoint.y) * transform.scale,
          }}
        />
      )}
      {props.walking && (
        <section className="explorer-hud" aria-label="角色状态">
          <canvas
            ref={portraitRef}
            width={32}
            height={32}
            className="explorer-portrait"
            aria-label="阿苔，青绿兜帽和橙色围巾的像素旅人"
          />
          <div className="explorer-details">
            <div className="explorer-heading">
              <strong>阿苔</strong>
              <span>林间旅人</span>
            </div>
            {player ? (
              <output className="explorer-position" aria-label="角色坐标">
                {TERRAIN_INFO[explorerTile(activeWorld, player)!.kind].name} ·{' '}
                {player.x.toFixed(1)}, {player.y.toFixed(1)} ·{' '}
                {(groundHeight(activeWorld, player) * HEIGHT_METERS).toFixed(0)}{' '}
                m
              </output>
            ) : (
              <span>当前区域没有落脚点，请切换区域或调整地形</span>
            )}
            <p>WASD / 方向键移动 · Shift 奔跑 · 点击地面寻路</p>
            <output className="explorer-message">
              {message ||
                (destination
                  ? '正在前往目的地'
                  : player?.moving
                    ? '探索中'
                    : '准备出发')}
            </output>
          </div>
          <Button variant="quiet" size="sm" label="镜头回到角色" icon={<Icon name="user" size="s" />} onClick={() => {
            setFollow(true);
            ref.current?.focus({ preventScroll: true });
          }}>{follow ? '跟随角色' : '回到角色'}</Button>
        </section>
      )}
      {props.regions.length > 1 && <div className="region-labels">
        {layout.items.map(({ region, origin }) => (
          <button
            key={region.id}
            className={`region-map-label ${props.activeId === region.id ? 'active' : ''}`}
            style={{
              left: transform.x + origin.x * transform.scale,
              top:
                transform.y +
                (origin.y + region.world.size * 16 + 14) * transform.scale,
            }}
            aria-label={`选择区域 ${regionLabel(region)}`}
            aria-pressed={props.activeId === region.id}
            onClick={() => props.onRegionSelect(region.id)}
          >
            {regionLabel(region)}
            <span>{region.world.seed}</span>
          </button>
        ))}
      </div>}
    </div>
  );
}
export function MiniMap({
  world,
  selected,
}: {
  world: World;
  selected: string | null;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current!;
    const draw = () => {
      const dpr = window.devicePixelRatio || 1,
        box = canvas.getBoundingClientRect();
      if (box.width < 1 || box.height < 1) return;
      canvas.width = Math.round(box.width * dpr);
      canvas.height = Math.round(box.height * dpr);
      const ctx = canvas.getContext('2d')!;
      const unit = Math.min(
        canvas.width / (world.size * 2 + 5),
        canvas.height / (world.size + 5),
      );
      for (const tile of world.tiles) {
        const x = canvas.width / 2 + (tile.x - tile.y) * unit,
          y = 3 * unit + ((tile.x + tile.y) * unit) / 2;
        pixelPolygon(
          ctx,
          [
            { x, y },
            { x: x + unit, y: y + unit / 2 },
            { x, y: y + unit },
            { x: x - unit, y: y + unit / 2 },
          ],
          `${tile.x},${tile.y}` === selected
            ? '#f1eabd'
            : TERRAIN_INFO[tile.kind].color,
        );
      }
    };
    const observer = new ResizeObserver(draw);
    observer.observe(canvas);
    draw();
    return () => observer.disconnect();
  }, [world, selected]);
  return (
    <canvas
      ref={ref}
      width={160}
      height={94}
      className="minimap"
      aria-label="完整地图概览"
    />
  );
}
