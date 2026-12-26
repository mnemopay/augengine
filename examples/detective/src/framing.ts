/**
 * Framing a searchable room: put the camera where every clue object lands
 * inside the part of the screen the panels leave free, so what can be tapped
 * can be seen. Pure math (no DOM, no engine), so it is tested on its own; the
 * picking code reads the same camera, so hit-testing follows the framing.
 *
 * The camera keeps a fixed orientation (a gentle look down at the table) and
 * only moves: right/left, up/down, and back. For a fixed distance back, the
 * offsets that keep a point inside the window form an interval, so the fit is
 * a binary search on the distance with interval intersection for the offsets.
 */
import { rotate, type Q4, type V3 } from "@mnemopay/augengine-detective";

/** The free part of the screen in normalised device coordinates (x right, y up, both −1…1). */
export interface NdcWindow {
  l: number;
  r: number;
  b: number;
  t: number;
}

export interface FrameLimits {
  /** Furthest forward-to-back the camera may stand (world z), so it stays inside the room. */
  zMax: number;
  yMin: number;
  yMax: number;
  /** Closest and furthest distance back from the base point. */
  wMin: number;
  wMax: number;
}

export interface FrameResult {
  eye: V3;
  /** Points that land inside the window. */
  inside: number;
}

/** Project a world point through a camera to NDC (null when behind it). */
export function project(p: V3, eye: V3, rot: Q4, fovY: number, aspect: number): [number, number] | null {
  const inv: Q4 = [-rot[0], -rot[1], -rot[2], rot[3]];
  const c = rotate(inv, [p[0] - eye[0], p[1] - eye[1], p[2] - eye[2]]);
  if (c[2] >= -1e-6) return null;
  const t = Math.tan(fovY / 2);
  return [c[0] / (-c[2] * t * aspect), c[1] / (-c[2] * t)];
}

/**
 * Where to stand. `base` is a point near the objects (the camera starts there
 * and moves along its own right / up / back axes).
 */
export function fitPoints(points: readonly V3[], rot: Q4, fovY: number, aspect: number, win: NdcWindow, base: V3, lim: FrameLimits): FrameResult {
  const inv: Q4 = [-rot[0], -rot[1], -rot[2], rot[3]];
  const t = Math.tan(fovY / 2);
  const tx = t * aspect;
  // Each point in the base camera's frame; moving the camera by (u, v, w) in its own frame subtracts (u, v, w).
  const local = points.map((p) => rotate(inv, [p[0] - base[0], p[1] - base[1], p[2] - base[2]]));
  const solve = (w: number) => {
    let uLo = -Infinity;
    let uHi = Infinity;
    let vLo = -Infinity;
    let vHi = Infinity;
    for (const c of local) {
      const depth = w - c[2];
      if (depth <= 0.05) return null;
      uLo = Math.max(uLo, c[0] - win.r * depth * tx);
      uHi = Math.min(uHi, c[0] - win.l * depth * tx);
      vLo = Math.max(vLo, c[1] - win.t * depth * t);
      vHi = Math.min(vHi, c[1] - win.b * depth * t);
    }
    const u = (uLo + uHi) / 2;
    let v = (vLo + vHi) / 2;
    const at = (vv: number): V3 => {
      const off = rotate(rot, [u, vv, w]);
      return [base[0] + off[0], base[1] + off[1], base[2] + off[2]];
    };
    let eye = at(v);
    // Too high or too low for the room: slide along the camera's up axis, as far as the fit allows.
    const upY = rotate(rot, [0, 1, 0])[1];
    if (Math.abs(upY) > 1e-6 && (eye[1] < lim.yMin || eye[1] > lim.yMax)) {
      const want = Math.min(lim.yMax, Math.max(lim.yMin, eye[1]));
      const shifted = v + (want - eye[1]) / upY;
      v = vLo <= vHi ? Math.min(vHi, Math.max(vLo, shifted)) : shifted;
      eye = at(v);
    }
    const fits = uLo <= uHi && vLo <= vHi && v >= vLo - 1e-9 && v <= vHi + 1e-9;
    const legal = eye[2] <= lim.zMax + 1e-9 && eye[1] >= lim.yMin - 1e-9 && eye[1] <= lim.yMax + 1e-9;
    return { eye, fits, legal };
  };
  // Smallest legal distance at which everything fits; else the furthest legal one (centred on the objects).
  let lo = lim.wMin;
  let hi = lim.wMax;
  let best: V3 | null = null;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    const s = solve(mid);
    if (s && s.fits && s.legal) {
      best = s.eye;
      hi = mid;
    } else lo = mid;
  }
  if (!best) {
    // Nothing fits everything: stand as far back as the room allows.
    for (let w = lim.wMax; w >= lim.wMin; w -= 0.05) {
      const s = solve(w);
      if (s && s.legal) {
        best = s.eye;
        break;
      }
    }
  }
  const eye: V3 = best ?? [base[0], Math.min(lim.yMax, Math.max(lim.yMin, base[1])), Math.min(lim.zMax, base[2] + lim.wMin)];
  const inside = points.filter((p) => {
    const n = project(p, eye, rot, fovY, aspect);
    return !!n && n[0] >= win.l - 1e-6 && n[0] <= win.r + 1e-6 && n[1] >= win.b - 1e-6 && n[1] <= win.t + 1e-6;
  }).length;
  return { eye, inside };
}

/** The room camera's limits: inside the room, below the ceiling, above the table. */
export const ROOM_LIMITS: FrameLimits = { zMax: 5.6, yMin: 1.1, yMax: 3.0, wMin: 2.2, wMax: 8 };

/**
 * Frame a room's objects: start from the layout's lens and widen it a little at
 * a time (to 1.5 rad upright, 1.25 rad sideways) until everything fits.
 */
export function fitRoom(points: readonly V3[], rot: Q4, aspect: number, win: NdcWindow, base: V3, lim: FrameLimits = ROOM_LIMITS): FrameResult & { fovY: number } {
  const upright = aspect < 1;
  let fovY = upright ? 1.15 : 0.95;
  const maxFov = upright ? 1.5 : 1.25;
  let fit = fitPoints(points, rot, fovY, aspect, win, base, lim);
  while (fit.inside < points.length && fovY < maxFov - 1e-9) {
    fovY = Math.min(maxFov, fovY + 0.05);
    fit = fitPoints(points, rot, fovY, aspect, win, base, lim);
  }
  return { ...fit, fovY };
}
