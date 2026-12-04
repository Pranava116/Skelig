import type { Mask } from '../segmentation/mask'

const MAX_SMALL = 256
const ITERATIONS = 400
const DILATE = 3

export function canvas(w: number, h: number) {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return c
}

/** Union of all masks as an alpha canvas, dilated to swallow edge halos. */
export function dilatedUnion(w: number, h: number, masks: Mask[]): HTMLCanvasElement {
  const union = canvas(w, h)
  const uctx = union.getContext('2d')!
  const ud = uctx.createImageData(w, h)
  for (const m of masks) for (let i = 0; i < m.length; i++) if (m[i]) ud.data[i * 4 + 3] = 255
  uctx.putImageData(ud, 0, 0)
  const dil = canvas(w, h)
  const dctx = dil.getContext('2d')!
  for (let dy = -DILATE; dy <= DILATE; dy += DILATE)
    for (let dx = -DILATE; dx <= DILATE; dx += DILATE) dctx.drawImage(union, dx, dy)
  return dil
}

/**
 * Background layer for a posed render: the original with all masked regions
 * filled by diffusing surrounding colour inwards (cheap hole fill, computed on
 * a downscaled copy). The original image is never modified.
 */
export function fillBackground(img: HTMLCanvasElement, masks: Mask[]): HTMLCanvasElement {
  const w = img.width
  const h = img.height
  const out = canvas(w, h)
  const octx = out.getContext('2d')!
  octx.drawImage(img, 0, 0)
  if (!masks.length) return out

  const dil = dilatedUnion(w, h, masks)

  // Small-scale diffusion fill.
  const s = Math.min(1, MAX_SMALL / Math.max(w, h))
  const sw = Math.max(1, Math.round(w * s))
  const sh = Math.max(1, Math.round(h * s))
  const small = canvas(sw, sh)
  const sctx = small.getContext('2d', { willReadFrequently: true })!
  sctx.drawImage(img, 0, 0, sw, sh)
  const color = sctx.getImageData(0, 0, sw, sh)
  const maskSmall = canvas(sw, sh)
  const msctx = maskSmall.getContext('2d', { willReadFrequently: true })!
  msctx.drawImage(dil, 0, 0, sw, sh)
  const ma = msctx.getImageData(0, 0, sw, sh).data
  const hole = new Uint8Array(sw * sh)
  const sum = [0, 0, 0]
  let n = 0
  for (let i = 0; i < hole.length; i++) {
    hole[i] = ma[i * 4 + 3] > 20 ? 1 : 0
    if (!hole[i]) {
      for (let c = 0; c < 3; c++) sum[c] += color.data[i * 4 + c]
      n++
    }
  }
  const px = color.data
  for (let i = 0; i < hole.length; i++)
    if (hole[i]) for (let c = 0; c < 3; c++) px[i * 4 + c] = n ? sum[c] / n : 128
  for (let it = 0; it < ITERATIONS; it++) {
    const rev = it & 1
    for (let k = 0; k < hole.length; k++) {
      const i = rev ? hole.length - 1 - k : k
      if (!hole[i]) continue
      const x = i % sw
      const y = (i - x) / sw
      for (let c = 0; c < 3; c++) {
        let t = 0
        let cnt = 0
        if (x > 0) (t += px[(i - 1) * 4 + c]), cnt++
        if (x < sw - 1) (t += px[(i + 1) * 4 + c]), cnt++
        if (y > 0) (t += px[(i - sw) * 4 + c]), cnt++
        if (y < sh - 1) (t += px[(i + sw) * 4 + c]), cnt++
        px[i * 4 + c] = t / cnt
      }
    }
  }
  sctx.putImageData(color, 0, 0)

  // Upscale fill, keep only the dilated mask area, paste over the original.
  const fill = canvas(w, h)
  const fctx = fill.getContext('2d')!
  fctx.imageSmoothingQuality = 'high'
  fctx.drawImage(small, 0, 0, w, h)
  fctx.globalCompositeOperation = 'destination-in'
  fctx.drawImage(dil, 0, 0)
  octx.drawImage(fill, 0, 0)
  return out
}
