import { FilesetResolver, ImageSegmenter } from '@mediapipe/tasks-vision'
import { byId, type Joint } from '../kinematics/skeleton'
import type { Mask } from './mask'

let segmenter: Promise<ImageSegmenter> | null = null

/** Lazily load the local selfie segmenter (wasm + model are served from /public, nothing leaves the browser). */
function getSegmenter() {
  segmenter ??= FilesetResolver.forVisionTasks(`${import.meta.env.BASE_URL}mediapipe`)
    .then((fileset) =>
      ImageSegmenter.createFromOptions(fileset, {
        baseOptions: { modelAssetPath: `${import.meta.env.BASE_URL}models/selfie_segmenter.tflite` },
        runningMode: 'IMAGE',
        outputConfidenceMasks: true,
        outputCategoryMask: false,
      }),
    )
    .catch((e) => {
      segmenter = null
      throw e
    })
  return segmenter
}

/** Person foreground mask, one byte per pixel (0 or 255), same size as `img`. */
export async function segmentPerson(img: HTMLCanvasElement): Promise<Uint8Array> {
  const seg = await getSegmenter()
  const result = seg.segment(img)
  try {
    const conf = result.confidenceMasks?.[0]
    if (!conf) throw new Error('Segmentation returned no mask')
    const src = conf.getAsFloat32Array()
    // Resample the model output to image size (bilinear on a canvas would blur; nearest is enough after threshold).
    const w = img.width
    const h = img.height
    const out = new Uint8Array(w * h)
    for (let y = 0; y < h; y++) {
      const sy = Math.min(conf.height - 1, Math.floor((y * conf.height) / h))
      for (let x = 0; x < w; x++) {
        const sx = Math.min(conf.width - 1, Math.floor((x * conf.width) / w))
        out[y * w + x] = src[sy * conf.width + sx] > 0.5 ? 255 : 0
      }
    }
    return out
  } finally {
    result.close()
  }
}

/** Distance from p to segment ab. */
function segDist(px: number, py: number, ax: number, ay: number, bx: number, by: number) {
  const vx = bx - ax
  const vy = by - ay
  const l2 = vx * vx + vy * vy
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / l2)) : 0
  return Math.hypot(px - (ax + t * vx), py - (ay + t * vy))
}

/** Pixels farther than this fraction of a bone's length from it are not assigned to it. */
const REACH = 0.6

/**
 * Split a person mask among bones: each person pixel goes to the nearest bone
 * (rest pose), unless it lies beyond REACH * bone length from it. Regions come
 * out exclusive by construction. Bones that get no pixels are omitted.
 */
export function splitByBones(person: Uint8Array, w: number, h: number, joints: Joint[]): Record<number, Mask> {
  const map = byId(joints)
  const bones = joints
    .filter((j) => j.parent !== null && map.has(j.parent))
    .map((j) => {
      const a = map.get(j.parent!)!.rest
      const b = j.rest
      return { id: j.id, ax: a.x, ay: a.y, bx: b.x, by: b.y, reach: REACH * Math.hypot(b.x - a.x, b.y - a.y) }
    })
  const masks = new Map<number, Uint8Array>()
  if (!bones.length) return {}
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      if (!person[i]) continue
      let best = -1
      let bestD = Infinity
      for (let k = 0; k < bones.length; k++) {
        const b = bones[k]
        const d = segDist(x, y, b.ax, b.ay, b.bx, b.by)
        if (d < bestD && d <= b.reach) {
          bestD = d
          best = k
        }
      }
      if (best < 0) continue
      const id = bones[best].id
      let m = masks.get(id)
      if (!m) masks.set(id, (m = new Uint8Array(w * h)))
      m[i] = 255
    }
  }
  return Object.fromEntries(masks)
}
