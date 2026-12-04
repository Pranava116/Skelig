import { byId, computePose, isPosed, type Joint, type Vec } from '../kinematics/skeleton'
import type { Doc } from '../doc'
import type { Mask } from '../segmentation/mask'
import { fillBackground } from './background'
import { inpaintBackground } from './inpaint'

const K = 4 // max bones influencing a vertex
const TARGET_TRIS = 1400

interface Mesh {
  joint: number
  tex: HTMLCanvasElement
  ox: number
  oy: number
  /** rest vertex positions (image space) */
  rx: Float32Array
  ry: Float32Array
  wBone: Int32Array
  wVal: Float32Array
  tris: Uint32Array
  depth: number
}

const textures = new WeakMap<Mask, { tex: HTMLCanvasElement; ox: number; oy: number; x1: number; y1: number }>()
const maskIds = new WeakMap<Mask, number>()
let maskIdCounter = 0
const maskId = (m: Mask) => {
  let id = maskIds.get(m)
  if (id === undefined) maskIds.set(m, (id = maskIdCounter++))
  return id
}

function segDist(p: Vec, a: Vec, b: Vec) {
  const vx = b.x - a.x
  const vy = b.y - a.y
  const l2 = vx * vx + vy * vy
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.y - a.y) * vy) / l2)) : 0
  return Math.hypot(p.x - (a.x + t * vx), p.y - (a.y + t * vy))
}

/** Cut the masked pixels out of the image into a bbox-sized texture. */
function cutout(img: HTMLCanvasElement, mask: Mask) {
  const hit = textures.get(mask)
  if (hit) return hit
  const w = img.width
  const h = img.height
  let x0 = w, y0 = h, x1 = -1, y1 = -1
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (mask[y * w + x]) {
        if (x < x0) x0 = x
        if (x > x1) x1 = x
        if (y < y0) y0 = y
        if (y > y1) y1 = y
      }
  const tw = x1 - x0 + 1
  const th = y1 - y0 + 1
  const tex = document.createElement('canvas')
  tex.width = tw
  tex.height = th
  const ctx = tex.getContext('2d', { willReadFrequently: true })!
  ctx.drawImage(img, x0, y0, tw, th, 0, 0, tw, th)
  const data = ctx.getImageData(0, 0, tw, th)
  for (let y = 0; y < th; y++)
    for (let x = 0; x < tw; x++) if (!mask[(y + y0) * w + x + x0]) data.data[(y * tw + x) * 4 + 3] = 0
  ctx.putImageData(data, 0, 0)
  const res = { tex, ox: x0, oy: y0, x1: x1 + 1, y1: y1 + 1 }
  textures.set(mask, res)
  return res
}

function buildMesh(img: HTMLCanvasElement, joint: Joint, mask: Mask, joints: Joint[], depth: number): Mesh | null {
  if (!mask.some((v) => v)) return null
  const w = img.width
  const { tex, ox, oy, x1, y1 } = cutout(img, mask)
  const bw = x1 - ox
  const bh = y1 - oy
  const cell = Math.max(5, Math.ceil(Math.sqrt((bw * bh) / (TARGET_TRIS / 2))))
  const cols = Math.ceil(bw / cell)
  const rows = Math.ceil(bh / cell)
  const vIndex = new Int32Array((cols + 1) * (rows + 1)).fill(-1)
  const verts: number[] = []
  const tris: number[] = []
  const vid = (c: number, r: number) => {
    const k = r * (cols + 1) + c
    if (vIndex[k] < 0) {
      vIndex[k] = verts.length / 2
      verts.push(ox + Math.min(c * cell, bw), oy + Math.min(r * cell, bh))
    }
    return vIndex[k]
  }
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      let any = false
      for (let y = oy + r * cell; y < Math.min(oy + (r + 1) * cell, y1) && !any; y++)
        for (let x = ox + c * cell; x < Math.min(ox + (c + 1) * cell, x1); x++)
          if (mask[y * w + x]) {
            any = true
            break
          }
      if (!any) continue
      const a = vid(c, r), b = vid(c + 1, r), d = vid(c, r + 1), e = vid(c + 1, r + 1)
      tris.push(a, b, d, b, e, d)
    }

  // Skin weights: own bone + parent bone + child bones, inverse-distance^4.
  const map = byId(joints)
  const parent = map.get(joint.parent!)!
  const cands = [joint, ...(parent.parent !== null ? [parent] : []), ...joints.filter((j) => j.parent === joint.id)]
  const n = verts.length / 2
  const rx = new Float32Array(n), ry = new Float32Array(n)
  const wBone = new Int32Array(n * K).fill(-1)
  const wVal = new Float32Array(n * K)
  const eps = 1 + 0.01 * Math.max(bw, bh)
  for (let i = 0; i < n; i++) {
    rx[i] = verts[i * 2]
    ry[i] = verts[i * 2 + 1]
    const scored = cands
      .map((c) => ({ id: c.id, d: segDist({ x: rx[i], y: ry[i] }, map.get(c.parent!)!.rest, c.rest) }))
      .sort((a, b) => a.d - b.d)
      .slice(0, K)
    let sum = 0
    scored.forEach((s, k) => {
      const wt = 1 / Math.pow(s.d + eps, 4)
      wBone[i * K + k] = s.id
      wVal[i * K + k] = wt
      sum += wt
    })
    scored.forEach((_, k) => (wVal[i * K + k] /= sum))
  }
  return { joint: joint.id, tex, ox, oy, rx, ry, wBone, wVal, tris: new Uint32Array(tris), depth }
}

function drawTriangle(
  ctx: CanvasRenderingContext2D,
  tex: HTMLCanvasElement,
  s: number[],
  d: number[],
) {
  const [s0x, s0y, s1x, s1y, s2x, s2y] = s
  const [d0x, d0y, d1x, d1y, d2x, d2y] = d
  const det = s0x * (s1y - s2y) + s1x * (s2y - s0y) + s2x * (s0y - s1y)
  if (Math.abs(det) < 1e-9) return
  const a = (d0x * (s1y - s2y) + d1x * (s2y - s0y) + d2x * (s0y - s1y)) / det
  const c = (d0x * (s2x - s1x) + d1x * (s0x - s2x) + d2x * (s1x - s0x)) / det
  const e = (d0x * (s1x * s2y - s2x * s1y) + d1x * (s2x * s0y - s0x * s2y) + d2x * (s0x * s1y - s1x * s0y)) / det
  const b = (d0y * (s1y - s2y) + d1y * (s2y - s0y) + d2y * (s0y - s1y)) / det
  const dd = (d0y * (s2x - s1x) + d1y * (s0x - s2x) + d2y * (s1x - s0x)) / det
  const f = (d0y * (s1x * s2y - s2x * s1y) + d1y * (s2x * s0y - s0x * s2y) + d2y * (s0x * s1y - s1x * s0y)) / det

  // Clip to the destination triangle, grown slightly to hide seams.
  const cx = (d0x + d1x + d2x) / 3
  const cy = (d0y + d1y + d2y) / 3
  const grow = (x: number, y: number): [number, number] => {
    const l = Math.hypot(x - cx, y - cy) || 1
    return [x + ((x - cx) / l) * 0.75, y + ((y - cy) / l) * 0.75]
  }
  ctx.save()
  ctx.beginPath()
  const g0 = grow(d0x, d0y), g1 = grow(d1x, d1y), g2 = grow(d2x, d2y)
  ctx.moveTo(g0[0], g0[1])
  ctx.lineTo(g1[0], g1[1])
  ctx.lineTo(g2[0], g2[1])
  ctx.closePath()
  ctx.clip()
  ctx.transform(a, b, c, dd, e, f)
  const sx = Math.max(0, Math.floor(Math.min(s0x, s1x, s2x)) - 1)
  const sy = Math.max(0, Math.floor(Math.min(s0y, s1y, s2y)) - 1)
  const ex = Math.min(tex.width, Math.ceil(Math.max(s0x, s1x, s2x)) + 1)
  const ey = Math.min(tex.height, Math.ceil(Math.max(s0y, s1y, s2y)) + 1)
  if (ex > sx && ey > sy) ctx.drawImage(tex, sx, sy, ex - sx, ey - sy, sx, sy, ex - sx, ey - sy)
  ctx.restore()
}

/**
 * Owns the image and the derived render caches. Segmentation and skeleton stay
 * independent; this is the only place that joins them.
 */
export class Scene {
  readonly width: number
  readonly height: number
  private bg: HTMLCanvasElement | null = null
  private bgKey = ''
  /** Called when an async background upgrade (MI-GAN) lands, so the view can redraw. */
  onUpdate: (() => void) | null = null
  private inpainting = false
  private latestMasks: Mask[] = []
  private meshes: Mesh[] = []
  private meshKey = ''

  constructor(readonly image: HTMLCanvasElement) {
    this.width = image.width
    this.height = image.height
  }

  /** Replace the cheap diffusion fill with MI-GAN once ready; keeps the cheap fill on failure. Latest masks win. */
  private upgradeBackground(masks: Mask[], key: string) {
    if (this.inpainting) return
    this.inpainting = true
    inpaintBackground(this.image, masks)
      .then((bg) => {
        if (this.bgKey === key) {
          this.bg = bg
          this.onUpdate?.()
        }
      })
      .catch((e) => console.warn('MI-GAN inpainting failed, using diffusion fill', e))
      .finally(() => {
        this.inpainting = false
        if (this.bgKey !== key) this.upgradeBackground(this.latestMasks, this.bgKey)
      })
  }

  private sync(doc: Doc) {
    const entries = Object.entries(doc.masks).map(([k, m]) => [Number(k), m] as const)
    const maskKey = entries.map(([k, m]) => `${k}:${maskId(m)}`).join()
    if (maskKey !== this.bgKey) {
      const masks = entries.map(([, m]) => m)
      this.bg = fillBackground(this.image, masks)
      this.bgKey = maskKey
      this.latestMasks = masks
      this.upgradeBackground(masks, maskKey)
    }
    const rigKey = maskKey + '|' + doc.joints.map((j) => `${j.id}:${j.parent}:${j.rest.x},${j.rest.y}`).join(';')
    if (rigKey !== this.meshKey) {
      const map = byId(doc.joints)
      const depthOf = (j: Joint) => {
        let d = 0
        for (let c: Joint | undefined = j; c && c.parent !== null && d <= doc.joints.length; c = map.get(c.parent)) d++
        return d
      }
      this.meshes = entries
        .map(([id, m]) => {
          const j = map.get(id)
          return j && j.parent !== null && map.has(j.parent) ? buildMesh(this.image, j, m, doc.joints, depthOf(j)) : null
        })
        .filter((m): m is Mesh => m !== null)
        .sort((a, b) => a.depth - b.depth)
      this.meshKey = rigKey
    }
  }

  /** Draw the posed image in image-space coordinates (caller sets the view transform). */
  draw(ctx: CanvasRenderingContext2D, doc: Doc, showOriginal = false) {
    if (showOriginal || !isPosed(doc.joints) || !Object.keys(doc.masks).length) {
      ctx.drawImage(this.image, 0, 0)
      return
    }
    this.sync(doc)
    ctx.drawImage(this.bg!, 0, 0)
    const { pos, acc } = computePose(doc.joints)
    const map = byId(doc.joints)
    // Per-bone rigid transform rest -> current.
    const xf = new Map<number, { rx: number; ry: number; cx: number; cy: number; c: number; s: number }>()
    for (const j of doc.joints) {
      if (j.parent === null) continue
      const p = map.get(j.parent)
      if (!p) continue
      const a = acc.get(j.id) ?? 0
      const cp = pos.get(p.id)!
      xf.set(j.id, { rx: p.rest.x, ry: p.rest.y, cx: cp.x, cy: cp.y, c: Math.cos(a), s: Math.sin(a) })
    }
    const s = new Array<number>(6)
    const d = new Array<number>(6)
    for (const m of this.meshes) {
      const n = m.rx.length
      const px = new Float32Array(n)
      const py = new Float32Array(n)
      for (let i = 0; i < n; i++) {
        let x = 0, y = 0
        for (let k = 0; k < K; k++) {
          const bone = m.wBone[i * K + k]
          if (bone < 0) break
          const t = xf.get(bone)!
          const dx = m.rx[i] - t.rx
          const dy = m.ry[i] - t.ry
          const w = m.wVal[i * K + k]
          x += w * (t.cx + t.c * dx - t.s * dy)
          y += w * (t.cy + t.s * dx + t.c * dy)
        }
        px[i] = x
        py[i] = y
      }
      for (let t = 0; t < m.tris.length; t += 3) {
        for (let k = 0; k < 3; k++) {
          const v = m.tris[t + k]
          s[k * 2] = m.rx[v] - m.ox
          s[k * 2 + 1] = m.ry[v] - m.oy
          d[k * 2] = px[v]
          d[k * 2 + 1] = py[v]
        }
        drawTriangle(ctx, m.tex, s, d)
      }
    }
  }

  /** Render the final composition at full image resolution. */
  renderExport(doc: Doc): HTMLCanvasElement {
    const c = document.createElement('canvas')
    c.width = this.width
    c.height = this.height
    this.draw(c.getContext('2d')!, doc)
    return c
  }
}
