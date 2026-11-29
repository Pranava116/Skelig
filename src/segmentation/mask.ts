/** Binary region mask, one byte per pixel (0 or 255), immutable by convention. */
export type Mask = Uint8Array

let scratch: HTMLCanvasElement | null = null

/** Rasterize white shapes drawn by `draw` into a mask-sized boolean array. */
function rasterize(w: number, h: number, draw: (ctx: CanvasRenderingContext2D) => void): Uint8Array {
  scratch ??= document.createElement('canvas')
  scratch.width = w
  scratch.height = h
  const ctx = scratch.getContext('2d', { willReadFrequently: true })!
  ctx.clearRect(0, 0, w, h)
  ctx.fillStyle = ctx.strokeStyle = '#fff'
  draw(ctx)
  const data = ctx.getImageData(0, 0, w, h).data
  const out = new Uint8Array(w * h)
  for (let i = 0; i < out.length; i++) out[i] = data[i * 4 + 3] > 127 ? 255 : 0
  return out
}

export const strokeShape = (points: { x: number; y: number }[], size: number) => (ctx: CanvasRenderingContext2D) => {
  ctx.lineWidth = size
  ctx.lineCap = ctx.lineJoin = 'round'
  ctx.beginPath()
  points.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)))
  if (points.length === 1) ctx.lineTo(points[0].x + 0.01, points[0].y)
  ctx.stroke()
}

export const polygonShape = (points: { x: number; y: number }[]) => (ctx: CanvasRenderingContext2D) => {
  ctx.beginPath()
  points.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)))
  ctx.closePath()
  ctx.fill()
}

/**
 * Add (or erase) a shape to the mask of `target`. Regions are exclusive: added
 * pixels are removed from every other mask. Returns a new masks record; masks
 * that did not change keep their identity.
 */
export function editMask(
  masks: Record<number, Mask>,
  target: number,
  w: number,
  h: number,
  draw: (ctx: CanvasRenderingContext2D) => void,
  erase: boolean,
): Record<number, Mask> {
  const shape = rasterize(w, h, draw)
  const next: Record<number, Mask> = { ...masks }
  const cur = new Uint8Array(masks[target] ?? w * h)
  for (let i = 0; i < cur.length; i++) if (shape[i]) cur[i] = erase ? 0 : 255
  if (cur.some((v) => v)) next[target] = cur
  else delete next[target]
  if (!erase) {
    for (const key of Object.keys(next)) {
      const id = Number(key)
      if (id === target) continue
      const m = next[id]
      let copy: Uint8Array | null = null
      for (let i = 0; i < m.length; i++) {
        if (shape[i] && m[i]) (copy ??= new Uint8Array(m))[i] = 0
      }
      if (copy) next[id] = copy
    }
  }
  return next
}

const overlays = new WeakMap<Mask, Map<string, HTMLCanvasElement>>()

/** Tinted RGBA canvas of the mask, cached per mask identity + colour. */
export function maskOverlay(mask: Mask, w: number, h: number, color: [number, number, number]): HTMLCanvasElement {
  const key = color.join(',')
  let byColor = overlays.get(mask)
  if (!byColor) overlays.set(mask, (byColor = new Map()))
  let c = byColor.get(key)
  if (!c) {
    c = document.createElement('canvas')
    c.width = w
    c.height = h
    const ctx = c.getContext('2d')!
    const img = ctx.createImageData(w, h)
    for (let i = 0; i < mask.length; i++) {
      if (!mask[i]) continue
      img.data[i * 4] = color[0]
      img.data[i * 4 + 1] = color[1]
      img.data[i * 4 + 2] = color[2]
      img.data[i * 4 + 3] = 255
    }
    ctx.putImageData(img, 0, 0)
    byColor.set(key, c)
  }
  return c
}
