import { useCallback, useEffect, useRef, useState } from 'react';
import type { World } from './pixel/terrain';
import {
  advanceExplorer,
  canWalkSegment,
  findWalkPath,
  screenDirection,
  spawnExplorer,
  walkBlock,
  type Explorer,
  type Position,
} from './pixel/explorer';

type Session = { regionId: string; world: World; player: Explorer | null };
const movementKeys = new Set([
  'w',
  'a',
  's',
  'd',
  'arrowup',
  'arrowleft',
  'arrowdown',
  'arrowright',
]);
export function useExplorer(
  world: World,
  regionId: string,
  enabled: boolean,
  rotation: number,
) {
  const [session, setSession] = useState<Session>(() => ({
    regionId,
    world,
    player: spawnExplorer(world),
  }));
  const live = useRef(session);
  const visited = useRef(new Map<string, Explorer>());
  const route = useRef<Position[]>([]);
  const keys = useRef(new Set<string>());
  const [destination, setDestination] = useState<Position | null>(null);
  const [message, setMessage] = useState('');
  const update = useCallback((next: Session) => {
    live.current = next;
    if (next.player) visited.current.set(next.regionId, next.player);
    setSession(next);
  }, []);
  // Hand over the external animation session atomically when the editor replaces
  // its world. The animation refs and visible state must use the same terrain.
  /* oxlint-disable react/react-compiler */
  useEffect(() => {
    route.current = [];
    keys.current.clear();
    setDestination(null);
    setMessage('');
    const previous =
      live.current.regionId === regionId
        ? live.current.player
        : visited.current.get(regionId);
    const player =
      previous && !walkBlock(world, previous)
        ? { ...previous, moving: false }
        : spawnExplorer(world);
    update({ world, regionId, player });
  }, [world, regionId, update]);
  /* oxlint-enable react/react-compiler */
  const walkTo = useCallback(
    (point: Position) => {
      const current = live.current;
      if (!enabled || !current.player || current.world !== world) return;
      const path = findWalkPath(world, current.player, point);
      route.current = path ?? [];
      keys.current.clear();
      setDestination(path?.at(-1) ?? null);
      setMessage(
        path
          ? ''
          : (walkBlock(world, {
              x: Math.floor(point.x) + 0.5,
              y: Math.floor(point.y) + 0.5,
            }) ?? '这里暂时走不到，换一个落脚点'),
      );
    },
    [world, enabled],
  );
  useEffect(() => {
    let frame = 0,
      last = 0;
    const stop = () => {
      keys.current.clear();
      route.current = [];
      setDestination(null);
      if (live.current.player?.moving)
        update({
          ...live.current,
          player: { ...live.current.player, moving: false },
        });
    };
    if (!enabled) {
      stop();
      return;
    }
    const tick = (dt: number) => {
      const current = live.current;
      if (
        !current.player ||
        current.regionId !== regionId ||
        current.world !== world
      )
        return;
      const held = keys.current;
      const dx =
        Number(held.has('d') || held.has('arrowright')) -
        Number(held.has('a') || held.has('arrowleft'));
      const dy =
        Number(held.has('s') || held.has('arrowdown')) -
        Number(held.has('w') || held.has('arrowup'));
      let direction = screenDirection(dx, dy, rotation);
      const target = route.current[0];
      if (!dx && !dy && target) {
        const remaining = Math.hypot(
          target.x - current.player.x,
          target.y - current.player.y,
        );
        if (
          remaining < 0.055 &&
          canWalkSegment(world, current.player, target)
        ) {
          route.current.shift();
          update({
            ...current,
            player: {
              ...current.player,
              ...target,
              distance: current.player.distance + remaining,
              moving: route.current.length > 0,
            },
          });
          if (!route.current.length) setDestination(null);
          return;
        }
        direction = {
          x: target.x - current.player.x,
          y: target.y - current.player.y,
        };
        dt = Math.min(dt, remaining / 3.3);
      }
      if (!direction.x && !direction.y) {
        if (current.player.moving)
          update({ ...current, player: { ...current.player, moving: false } });
        return;
      }
      const result = advanceExplorer(
        world,
        current.player,
        direction,
        dt,
        held.has('shift'),
        rotation,
      );
      setMessage(result.blocked ?? '');
      if (result.blocked && target) {
        route.current = [];
        setDestination(null);
      }
      if (
        result.explorer.moving ||
        current.player.moving ||
        result.explorer.facing !== current.player.facing
      )
        update({ ...current, player: result.explorer });
    };
    const down = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      if (
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        (event.target as HTMLElement).closest(
          'input,textarea,select,[role="slider"],[contenteditable="true"]',
        )
      )
        return;
      // Keep arrow-key navigation available on toolbar buttons and tabs;
      // WASD still works immediately after clicking those controls.
      if (
        key.startsWith('arrow') &&
        (event.target as HTMLElement).closest('button,[role="tab"]')
      )
        return;
      if (!movementKeys.has(key) && key !== 'shift') return;
      event.preventDefault();
      const first = !keys.current.has(key);
      keys.current.add(key);
      if (movementKeys.has(key)) {
        route.current = [];
        setDestination(null);
      }
      if (first && movementKeys.has(key)) tick(1 / 30);
    };
    const up = (event: KeyboardEvent) => {
      keys.current.delete(event.key.toLowerCase());
    };
    const visibility = () => {
      if (document.hidden) stop();
    };
    const animate = (time: number) => {
      if (!document.hidden)
        tick(last ? Math.min(0.05, (time - last) / 1000) : 0);
      last = time;
      frame = requestAnimationFrame(animate);
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', stop);
    document.addEventListener('visibilitychange', visibility);
    frame = requestAnimationFrame(animate);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', stop);
      document.removeEventListener('visibilitychange', visibility);
      stop();
    };
  }, [enabled, world, regionId, rotation, update]);
  return {
    player:
      session.regionId === regionId && session.world === world
        ? session.player
        : null,
    destination,
    message,
    walkTo,
  };
}
