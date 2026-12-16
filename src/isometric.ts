import type { MeshBody } from "./import/mesh.ts";
import type { Shape } from "./import/parts.ts";

// Selection changes shallow-copy each shape. Its transform stays unique to
// the body and scale, and is shared by the review and part list.
// Drawn in the body's filament colour, when it has one (cached per colour).
const cache = new WeakMap<number[], Map<string, ImageData>>();
const DEFAULT: [number, number, number] = [106, 177, 218];

export function isometric(shape: Shape, body: MeshBody): HTMLCanvasElement {
  const move = shape.move!;
  const colour = shape.material?.colour ?? "";
  let byColour = cache.get(move);
  if (!byColour) cache.set(move, (byColour = new Map()));
  let image = byColour.get(colour);
  if (!image) {
    const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(colour);
    image = render(body.tri, move, m ? [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)] : DEFAULT);
    byColour.set(colour, image);
  }
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = image.width;
  canvas.setAttribute("role", "img");
  canvas.setAttribute("aria-label", body.name);
  canvas.getContext("2d")!.putImageData(image, 0, 0);
  return canvas;
}

// Orthographic camera at (1, -1, 1). Fitting the projected bounds cancels
// translation and uniform unit scaling, so only the rotation is needed.
function render(tri: Float64Array, m: number[], rgb: [number, number, number]): ImageData {
  const size = 240, image = new ImageData(size, size);
  const depth = new Float32Array(size * size).fill(-Infinity);
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
  const project = (i: number) => {
    const row = (k: number) => m[k] * tri[i] + m[k + 1] * tri[i + 1] + m[k + 2] * tri[i + 2];
    const x = row(0), y = row(4), z = row(8);
    return { u: (x + y) / Math.sqrt(2), v: (x - y - 2*z) / Math.sqrt(6), d: (x - y + z) / Math.sqrt(3) };
  };
  for (let i = 0; i < tri.length; i += 3) {
    const { u, v } = project(i);
    left = Math.min(left, u); right = Math.max(right, u);
    top = Math.min(top, v); bottom = Math.max(bottom, v);
  }
  const scale = (size - 12) / Math.max(right - left, bottom - top);
  const vertex = (i: number) => {
    const { u, v, d } = project(i);
    return { x: (u - (right + left)/2)*scale + size/2, y: (v - (top + bottom)/2)*scale + size/2, z: d*scale };
  };
  // Two-sided flat shading and a depth buffer for pockets and overhangs.
  for (let i = 0; i < tri.length; i += 9) {
    const a = vertex(i), b = vertex(i+3), c = vertex(i+6);
    const bx = b.x-a.x, by = b.y-a.y, bz = b.z-a.z;
    const cx = c.x-a.x, cy = c.y-a.y, cz = c.z-a.z;
    const area = bx*cy - by*cx;
    if (!area) continue;
    const nx = (by*cz - bz*cy)/area, ny = (bz*cx - bx*cz)/area;
    const light = 0.45 + 0.55*Math.max(0, (0.55 - 0.4*nx - 0.73*ny)/Math.hypot(nx, ny, 1));
    for (let y = Math.ceil(Math.min(a.y,b.y,c.y)); y <= Math.max(a.y,b.y,c.y); y++) {
      for (let x = Math.ceil(Math.min(a.x,b.x,c.x)); x <= Math.max(a.x,b.x,c.x); x++) {
        const u = ((x-a.x)*cy - (y-a.y)*cx)/area, v = ((y-a.y)*bx - (x-a.x)*by)/area;
        if (u < -1e-8 || v < -1e-8 || u+v > 1.00000001) continue;
        const k = y*size+x, z = a.z + u*bz + v*cz;
        if (depth[k] >= z) continue;
        depth[k] = z;
        // (lit faces lifted a little, so a black filament still shows its shape)
        const lift = rgb === DEFAULT ? 0 : 90*(light - 0.45);
        image.data.set([Math.min(255, rgb[0]*light + lift), Math.min(255, rgb[1]*light + lift), Math.min(255, rgb[2]*light + lift), 255], k*4);
      }
    }
  }
  return image;
}
