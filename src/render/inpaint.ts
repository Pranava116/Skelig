import * as ort from 'onnxruntime-web'
import mjsUrl from 'onnxruntime-web/ort-wasm-simd-threaded.jsep.mjs?url'
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.jsep.wasm?url'
import type { Mask } from '../segmentation/mask'
import { canvas, dilatedUnion } from './background'

ort.env.wasm.wasmPaths = { mjs: mjsUrl, wasm: wasmUrl }

let session: Promise<ort.InferenceSession> | null = null

/** Lazily load the local MI-GAN 512 (Places2) pipeline; model + wasm are served from /public, nothing leaves the browser. */
function getSession() {
  session ??= ort.InferenceSession.create(`${import.meta.env.BASE_URL}models/migan_pipeline_v2.onnx`, {
    executionProviders: ['wasm'],
  }).catch((e) => {
    session = null
    throw e
  })
  return session
}

/**
 * Background layer with every masked region (dilated) reconstructed by MI-GAN.
 * The pipeline model takes uint8 NCHW `image` (RGB) and `mask` (255 = keep, 0 = hole)
 * at any resolution and handles cropping, 512px resize and blending itself.
 * Pixels outside the hole stay byte-identical to the original.
 */
export async function inpaintBackground(img: HTMLCanvasElement, masks: Mask[]): Promise<HTMLCanvasElement> {
  const w = img.width
  const h = img.height
  const dil = dilatedUnion(w, h, masks)
  const sess = await getSession()

  const rgba = img.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, w, h).data
  const hole = dil.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, w, h).data
  const n = w * h
  const image = new Uint8Array(3 * n)
  const mask = new Uint8Array(n)
  for (let i = 0; i < n; i++) {
    image[i] = rgba[i * 4]
    image[n + i] = rgba[i * 4 + 1]
    image[2 * n + i] = rgba[i * 4 + 2]
    mask[i] = hole[i * 4 + 3] > 20 ? 0 : 255
  }

  const out = await sess.run({
    image: new ort.Tensor('uint8', image, [1, 3, h, w]),
    mask: new ort.Tensor('uint8', mask, [1, 1, h, w]),
  })
  const res = out.result
  const [, , rh, rw] = res.dims
  if (rh !== h || rw !== w) throw new Error(`MI-GAN output ${rw}x${rh}, expected ${w}x${h}`)
  const data = res.data as Uint8Array
  const px = new ImageData(w, h)
  for (let i = 0; i < n; i++) {
    px.data[i * 4] = data[i]
    px.data[i * 4 + 1] = data[n + i]
    px.data[i * 4 + 2] = data[2 * n + i]
    px.data[i * 4 + 3] = 255
  }
  const fill = canvas(w, h)
  const fctx = fill.getContext('2d')!
  fctx.putImageData(px, 0, 0)
  fctx.globalCompositeOperation = 'destination-in'
  fctx.drawImage(dil, 0, 0)

  const result = canvas(w, h)
  const rctx = result.getContext('2d')!
  rctx.drawImage(img, 0, 0)
  rctx.drawImage(fill, 0, 0)
  return result
}
