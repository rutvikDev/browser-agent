import { FaceDetector, FilesetResolver } from '@mediapipe/tasks-vision'

export type PreparedPhoto = { name: string; file: File; blob?: Blob }
export type SelectPhotoResult = { photos: PreparedPhoto[]; skippedNoFace: string[]; blurErrors: string[]; totalClusters: number }
export type AttachPhotoResult = { attached: number; skippedNoFace: string[]; blurErrors: string[]; attachFailed: number }

const blurredNamePattern = /(?:^|[\s_()-])blurred(?:$|[\s_().-])/i
const privateDocPattern = /\b(?:id|pass\d*|passport|verif(?:i?ca?tion|y)|holding|hold|selfie|front|back)\b/i

export function isBlurredName(name: string) {
  return blurredNamePattern.test(name)
}

export function isPrivateDocPath(part: string) {
  return privateDocPattern.test(part.replace(/[_-]+/g, ' '))
}

type VisualSample = { bits: boolean[]; luma: number[] }

function sampleRegion(image: ImageBitmap, sx: number, sy: number, sw: number, sh: number): VisualSample {
  const hashCanvas = new OffscreenCanvas(9, 8)
  const hashCtx = hashCanvas.getContext('2d', { willReadFrequently: true })!
  hashCtx.drawImage(image, sx, sy, sw, sh, 0, 0, 9, 8)
  const hashPixels = hashCtx.getImageData(0, 0, 9, 8).data
  const light = (data: Uint8ClampedArray, i: number) => 3 * data[i]! + 6 * data[i + 1]! + data[i + 2]!
  const bits = Array.from({ length: 64 }, (_, i) => {
    const offset = (i + Math.floor(i / 8)) * 4
    return light(hashPixels, offset) > light(hashPixels, offset + 4)
  })

  const lumaCanvas = new OffscreenCanvas(16, 16)
  const lumaCtx = lumaCanvas.getContext('2d', { willReadFrequently: true })!
  lumaCtx.drawImage(image, sx, sy, sw, sh, 0, 0, 16, 16)
  const lumaPixels = lumaCtx.getImageData(0, 0, 16, 16).data
  const luma = Array.from({ length: 256 }, (_, i) => light(lumaPixels, i * 4) / 10)
  return { bits, luma }
}

function scoreEyeCatching(image: ImageBitmap): number {
  const w = image.width
  const h = image.height
  if (w <= 0 || h <= 0) return -Infinity
  const ratio = w / h

  // Skipthegames requires vertical ("Instagram style") photos: strongly prefer portrait.
  let score = 0
  if (h > w) {
    score += 1000
    if (ratio >= 0.5 && ratio <= 0.85) score += 200
  } else if (w === h) {
    score += 300
  } else {
    score -= 1000
  }

  score += Math.min(Math.min(w, h), 1200) * 0.25

  const canvas = new OffscreenCanvas(64, 64)
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return score
  ctx.drawImage(image, 0, 0, 64, 64)
  const data = ctx.getImageData(0, 0, 64, 64).data

  let edgeSum = 0
  let chromaSum = 0
  let lumaSum = 0
  let lumaSqSum = 0
  const n = 64 * 64
  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 64; x++) {
      const idx = (y * 64 + x) * 4
      const r = data[idx]!
      const g = data[idx + 1]!
      const b = data[idx + 2]!
      const luma = (3 * r + 6 * g + b) / 10
      lumaSum += luma
      lumaSqSum += luma * luma
      chromaSum += Math.max(r, g, b) - Math.min(r, g, b)
      if (x + 1 < 64) {
        const right = (y * 64 + x + 1) * 4
        const lumaR = (3 * data[right]! + 6 * data[right + 1]! + data[right + 2]!) / 10
        edgeSum += Math.abs(luma - lumaR)
      }
      if (y + 1 < 64) {
        const down = ((y + 1) * 64 + x) * 4
        const lumaD = (3 * data[down]! + 6 * data[down + 1]! + data[down + 2]!) / 10
        edgeSum += Math.abs(luma - lumaD)
      }
    }
  }
  const meanLuma = lumaSum / n
  const contrast = Math.sqrt(Math.max(0, lumaSqSum / n - meanLuma * meanLuma))
  const sharpness = edgeSum / n
  const chroma = chromaSum / n

  const exposurePenalty = Math.abs(meanLuma - 135) * 0.4
  score += Math.min(sharpness, 40) * 4 + Math.min(contrast, 80) * 2 + Math.min(chroma, 70) * 1.5 - exposurePenalty
  return score
}

function hamming(a: readonly boolean[], b: readonly boolean[]) {
  let diff = 0
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diff++
  return diff
}

function meanAbsDiff(a: readonly number[], b: readonly number[]) {
  let sum = 0
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i]! - b[i]!)
  return sum / a.length
}

async function digest(blob: Blob) {
  const bytes = await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())
  return Array.from(new Uint8Array(bytes)).join(',')
}

type FaceBox = { originX: number; originY: number; width: number; height: number }
type BrowserFaceDetector = { detect(image: ImageBitmapSource): Promise<{ boundingBox: DOMRectReadOnly }[]> }

function formatDetectorError(error: unknown): Error {
  const message = error instanceof Error ? error.message : String(error)
  if (/Content Security Policy|wasm-unsafe-eval|wasm-eval|WebAssembly\.instantiate/i.test(message)) {
    const csp = typeof chrome !== 'undefined' ? chrome.runtime?.getManifest?.().content_security_policy : undefined
    const policy = typeof csp === 'string' ? csp : csp?.extension_pages ?? ''
    if (!policy.includes('wasm-unsafe-eval')) {
      return new Error('Extension manifest is missing wasm-unsafe-eval CSP. Reload or re-add the dist folder in chrome://extensions, reopen this tab, and retry.')
    }
    return new Error('Chrome has not applied the updated WebAssembly CSP to this tab yet. Open chrome://extensions, click Reload on the extension (or remove and re-add dist/), close and reopen this tab, and retry.')
  }
  return error instanceof Error ? error : new Error(message)
}

let detector: Promise<FaceDetector> | undefined

async function getMediaPipeDetector() {
  detector ??= (async () => {
    const [files, modelResp] = await Promise.all([
      FilesetResolver.forVisionTasks(chrome.runtime.getURL('face-detector')),
      fetch(chrome.runtime.getURL('face-detector/model.tflite')),
    ])
    if (!modelResp.ok) throw new Error('Could not load face-detector/model.tflite (HTTP ' + modelResp.status + ').')
    const modelAssetBuffer = new Uint8Array(await modelResp.arrayBuffer())
    return await FaceDetector.createFromOptions(files, {
      baseOptions: { modelAssetBuffer, delegate: 'CPU' },
      runningMode: 'IMAGE',
      minDetectionConfidence: 0.3,
    })
  })().catch(error => {
    detector = undefined
    throw formatDetectorError(error)
  })
  return detector
}

async function detectFaceBoxes(image: ImageBitmap): Promise<FaceBox[]> {
  // Normalize onto an HTMLCanvasElement (<= 960px) so MediaPipe/WebGL handles large images cleanly.
  const maxDim = Math.max(image.width, image.height)
  const ratio = maxDim > 960 ? 960 / maxDim : 1
  const dw = Math.max(1, Math.round(image.width * ratio))
  const dh = Math.max(1, Math.round(image.height * ratio))
  const work = typeof document !== 'undefined' ? document.createElement('canvas') : new OffscreenCanvas(dw, dh)
  work.width = dw
  work.height = dh
  const wctx = work.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null
  if (!wctx) return []
  wctx.drawImage(image, 0, 0, dw, dh)

  const scaleX = image.width / dw
  const scaleY = image.height / dh
  type ScoredBox = FaceBox & { score: number }
  const rawBoxes: ScoredBox[] = []

  const filterFaces = (items: ScoredBox[]): FaceBox[] => {
    const plausible = items.filter(b => b.score >= 0.45 && b.width <= image.width * 0.72)
    if (!plausible.length) return []
    const highConf = plausible.filter(b => b.score >= 0.62)
    if (highConf.length) {
      // Drop secondary lower-body false positives when a clear face exists in the upper frame.
      const topY = Math.min(...highConf.map(b => b.originY))
      return highConf
        .filter(b => b.originY <= Math.max(image.height * 0.55, topY + image.height * 0.25))
        .map(({ originX, originY, width, height }) => ({ originX, originY, width, height }))
    }
    const best = plausible.sort((a, b) => b.score - a.score)[0]!
    return [{ originX: best.originX, originY: best.originY, width: best.width, height: best.height }]
  }

  try {
    const engine = await getMediaPipeDetector()
    for (const face of engine.detect(work).detections) {
      const b = face.boundingBox
      const score = face.categories?.[0]?.score ?? 0
      if (b && b.width > 0 && b.height > 0 && score >= 0.45) {
        rawBoxes.push({ originX: b.originX * scaleX, originY: b.originY * scaleY, width: b.width * scaleX, height: b.height * scaleY, score })
      }
    }
    for (const scale of [0.65, 0.45]) {
      if (rawBoxes.some(b => b.score >= 0.55)) break
      const cw = Math.max(1, Math.ceil(dw * scale))
      const ch = Math.max(1, Math.ceil(dh * scale))
      const crop = typeof document !== 'undefined' ? document.createElement('canvas') : new OffscreenCanvas(cw, ch)
      crop.width = cw
      crop.height = ch
      const cctx = crop.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null
      if (!cctx) break
      const xs = scale === 0.65
        ? new Set([0, Math.max(0, dw - cw)])
        : new Set([0, Math.floor((dw - cw) / 2), Math.max(0, dw - cw)])
      const ys = scale === 0.65
        ? new Set([0, Math.max(0, dh - ch)])
        : new Set([0, Math.floor((dh - ch) * 0.35), Math.max(0, dh - ch)])
      for (const x of xs) {
        for (const y of ys) {
          cctx.clearRect(0, 0, cw, ch)
          cctx.drawImage(work, x, y, cw, ch, 0, 0, cw, ch)
          for (const face of engine.detect(crop).detections) {
            const b = face.boundingBox
            const score = face.categories?.[0]?.score ?? 0
            if (b && b.width > 0 && b.height > 0 && score >= 0.45) {
              rawBoxes.push({
                originX: (b.originX + x) * scaleX,
                originY: (b.originY + y) * scaleY,
                width: b.width * scaleX,
                height: b.height * scaleY,
                score,
              })
            }
          }
        }
      }
    }
    return filterFaces(rawBoxes)
  } catch (mpError) {
    const boxes: FaceBox[] = []
    // Fallback to Chrome's native Shape Detection FaceDetector if MediaPipe fails in this browser profile.
    const NativeFaceDetector = (globalThis as { FaceDetector?: new (opts?: { fastMode?: boolean; maxDetectedFaces?: number }) => BrowserFaceDetector }).FaceDetector
    if (NativeFaceDetector) {
      try {
        const native = new NativeFaceDetector({ fastMode: false, maxDetectedFaces: 5 })
        const detected = await native.detect(work)
        for (const face of detected) {
          const b = face.boundingBox
          if (b && b.width > 0 && b.height > 0) {
            boxes.push({ originX: b.x * scaleX, originY: b.y * scaleY, width: b.width * scaleX, height: b.height * scaleY })
          }
        }
        return boxes
      } catch {
        // Fall through and surface MediaPipe error below.
      }
    }
    throw mpError
  }
}

async function reencodeAsJpeg(file: File) {
  const image = await createImageBitmap(file)
  try {
    const canvas = new OffscreenCanvas(image.width, image.height)
    const context = canvas.getContext('2d')
    if (!context) return
    context.drawImage(image, 0, 0)
    return canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 })
  } finally {
    image.close()
  }
}

async function blurFaces(file: File): Promise<{ blob?: Blob; error?: string }> {
  if (isBlurredName(file.name)) {
    const blob = file.type === 'image/jpeg' ? file : await reencodeAsJpeg(file)
    return { blob }
  }
  const image = await createImageBitmap(file)
  try {
    const boxes = await detectFaceBoxes(image)
    if (!boxes.length) return {}

    const canvas = new OffscreenCanvas(image.width, image.height)
    const context = canvas.getContext('2d')
    if (!context) return { error: 'Could not create 2D canvas context.' }
    context.drawImage(image, 0, 0)

    // Lightly blur only the inner face features (eyes/nose/mouth) inside a tight, feathered oval.
    for (const box of boxes) {
      const cx = box.originX + box.width / 2
      const cy = box.originY + box.height * 0.48
      const rx = Math.max(8, box.width * 0.43)
      const ry = Math.max(8, box.height * 0.44)
      const x = Math.max(0, Math.floor(cx - rx))
      const y = Math.max(0, Math.floor(cy - ry))
      const right = Math.min(image.width, Math.ceil(cx + rx))
      const bottom = Math.min(image.height, Math.ceil(cy + ry))
      const width = right - x
      const height = bottom - y
      if (width <= 0 || height <= 0) continue

      const blurRadius = Math.max(6, Math.round(Math.min(width, height) * 0.065))
      const patch = new OffscreenCanvas(width, height)
      const pctx = patch.getContext('2d')
      if (!pctx) continue
      if (typeof pctx.filter === 'string') {
        pctx.filter = `blur(${blurRadius}px)`
        pctx.drawImage(image, Math.max(0, x - blurRadius), Math.max(0, y - blurRadius),
          Math.min(image.width - Math.max(0, x - blurRadius), width + blurRadius * 2),
          Math.min(image.height - Math.max(0, y - blurRadius), height + blurRadius * 2),
          Math.max(0, x - blurRadius) - x, Math.max(0, y - blurRadius) - y,
          Math.min(image.width - Math.max(0, x - blurRadius), width + blurRadius * 2),
          Math.min(image.height - Math.max(0, y - blurRadius), height + blurRadius * 2))
      } else {
        const reduced = new OffscreenCanvas(6, 6)
        const small = reduced.getContext('2d')
        if (small) {
          small.drawImage(image, x, y, width, height, 0, 0, 6, 6)
          pctx.drawImage(reduced, 0, 0, width, height)
        }
      }
      // Feather the oval edge softly so contours, hair, and jawline blend naturally.
      pctx.filter = 'none'
      pctx.globalCompositeOperation = 'destination-in'
      pctx.save()
      pctx.translate(width / 2, height / 2)
      pctx.scale(1, height / width)
      const grad = pctx.createRadialGradient(0, 0, (width / 2) * 0.35, 0, 0, width / 2)
      grad.addColorStop(0, 'rgba(0,0,0,1)')
      grad.addColorStop(0.7, 'rgba(0,0,0,0.85)')
      grad.addColorStop(1, 'rgba(0,0,0,0)')
      pctx.fillStyle = grad
      pctx.beginPath()
      pctx.arc(0, 0, width / 2, 0, Math.PI * 2)
      pctx.fill()
      pctx.restore()
      context.drawImage(patch, x, y)
    }
    return { blob: await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 }) }
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) }
  } finally {
    image.close()
  }
}

type AnalyzedCandidate = {
  file: File
  digest: string
  sample: VisualSample
  score: number
  blurred: boolean
  cluster: number
}

export async function selectBlurredModelPhotos(candidateFiles: File[], privateFiles: File[] = [], targetCount = 3): Promise<SelectPhotoResult> {
  const privateDigests = new Set<string>()
  const privateSamples: VisualSample[] = []
  for (const file of privateFiles) {
    try {
      privateDigests.add(await digest(file))
      const bmp = await createImageBitmap(file)
      try {
        privateSamples.push(sampleRegion(bmp, 0, 0, bmp.width, bmp.height))
      } finally {
        bmp.close()
      }
    } catch {
      // Ignore unreadable private files (e.g. HEIC).
    }
  }

  const analyzed: AnalyzedCandidate[] = []
  for (const file of candidateFiles) {
    try {
      const hash = await digest(file)
      if (privateDigests.has(hash)) continue
      const bmp = await createImageBitmap(file)
      let sample: VisualSample
      let score: number
      try {
        sample = sampleRegion(bmp, 0, 0, bmp.width, bmp.height)
        score = scoreEyeCatching(bmp)
      } finally {
        bmp.close()
      }
      if (privateSamples.some(priv => hamming(priv.bits, sample.bits) <= 3 && meanAbsDiff(priv.luma, sample.luma) <= 22)) {
        continue
      }
      analyzed.push({ file, digest: hash, sample, score, blurred: isBlurredName(file.name), cluster: -1 })
    } catch {
      // Skip unreadable or unsupported image formats (such as HEIC).
    }
  }

  let nextCluster = 0
  for (let i = 0; i < analyzed.length; i++) {
    if (analyzed[i]!.cluster !== -1) continue
    const cluster = nextCluster++
    analyzed[i]!.cluster = cluster
    const queue = [analyzed[i]!]
    while (queue.length) {
      const current = queue.pop()!
      for (const other of analyzed) {
        if (other.cluster !== -1) continue
        if (other.digest === current.digest ||
          (hamming(other.sample.bits, current.sample.bits) <= 3 && meanAbsDiff(other.sample.luma, current.sample.luma) <= 22)) {
          other.cluster = cluster
          queue.push(other)
        }
      }
    }
  }

  const clusters = Array.from({ length: nextCluster }, (_, cluster) => {
    const members = analyzed.filter(item => item.cluster === cluster)
    const blurred = members.filter(item => item.blurred).sort((a, b) => b.score - a.score || b.file.size - a.file.size)
    const unblurred = members.filter(item => !item.blurred).sort((a, b) => b.score - a.score || b.file.size - a.file.size)
    const bestScore = Math.max(...members.map(m => m.score)) + (blurred.length ? 120 : 0)
    return { cluster, blurred, unblurred, bestScore }
  }).sort((a, b) => b.bestScore - a.bestScore)

  const photos: PreparedPhoto[] = []
  const skippedNoFace: string[] = []
  const blurErrors = new Set<string>()

  for (const group of clusters) {
    if (photos.length >= targetCount) break
    const preBlurred = group.blurred[0]?.file
    if (preBlurred) {
      const res = await blurFaces(preBlurred)
      if (res.blob) {
        photos.push({ name: preBlurred.name, file: preBlurred, blob: res.blob })
        continue
      }
      if (res.error) blurErrors.add(res.error)
    }
    const raw = group.unblurred[0]?.file
    if (raw) {
      const res = await blurFaces(raw)
      if (res.blob) {
        photos.push({ name: raw.name, file: raw, blob: res.blob })
      } else {
        if (res.error) blurErrors.add(res.error)
        else skippedNoFace.push(raw.name)
      }
    }
  }

  return { photos, skippedNoFace, blurErrors: [...blurErrors], totalClusters: clusters.length }
}

export async function attachTemplatePhotos(tabId: number, photos: readonly PreparedPhoto[]): Promise<AttachPhotoResult> {
  let attached = 0
  let attachFailed = 0
  const skippedNoFace: string[] = []
  const blurErrors = new Set<string>()
  for (const [slotIndex, item] of photos.entries()) {
    let processed = item.blob
    if (!processed) {
      const res = await blurFaces(item.file)
      processed = res.blob
      if (res.error) blurErrors.add(res.error)
    }
    if (!processed) {
      skippedNoFace.push(item.name)
      continue
    }
    const data = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result))
      reader.onerror = reject
      reader.readAsDataURL(processed)
    })
    const uploadName = item.name.replace(/\.[^.]+$/, '') + '-blurred.jpg'
    const [upload] = await chrome.scripting.executeScript({
      target: { tabId },
      world: 'MAIN',
      args: [uploadName, data, slotIndex],
      func: async (name: string, encoded: string, index: number) => {
        const path = location.pathname.replace(/\/$/, '')
        const params = new URLSearchParams(location.search)
        if (location.origin !== 'https://skipthegames.com' || path !== '/account/create_your_post' ||
          params.get('new') !== 'true' || params.has('template_id')) return false
        const inputs = [...document.querySelectorAll<HTMLInputElement>('input[type=file]')].filter(input =>
          input.getClientRects().length > 0 && !input.disabled && (!input.accept || /image|\.(?:jpe?g|png|webp)/i.test(input.accept)))
        const target = inputs[index]
        const hasPreview = (control: HTMLInputElement) => Boolean(control.closest('form')?.querySelector('img.preview'))
        if (inputs.some(input => Array.from(input.files ?? []).some(attachedFile => attachedFile.name === name))) return true
        if (target && hasPreview(target)) return true
        const input = inputs.find(control => !control.files?.length && !hasPreview(control))
        if (!input) return false
        if (!encoded.startsWith('data:image/jpeg;base64,')) return false
        const bytes = Uint8Array.from(atob(encoded.slice(encoded.indexOf(',') + 1)), char => char.charCodeAt(0))
        const transfer = new DataTransfer()
        transfer.items.add(new File([bytes], name, { type: 'image/jpeg' }))
        input.files = transfer.files
        input.dispatchEvent(new Event('input', { bubbles: true }))
        input.dispatchEvent(new Event('change', { bubbles: true }))
        const form = input.closest('form')
        const isAjaxImage = Boolean(form && /\/ws\/ajaximage\b/.test(form.getAttribute('action') ?? ''))
        if (isAjaxImage && form) {
          const deadline = Date.now() + 15000
          while (Date.now() < deadline) {
            if (form.querySelector('img.preview')) return true
            if (!form.querySelector('img[src*="loader.gif"]') && Date.now() > deadline - 14200) {
              await new Promise(resolve => setTimeout(resolve, 250))
              return Boolean(form.querySelector('img.preview'))
            }
            await new Promise(resolve => setTimeout(resolve, 200))
          }
          return Boolean(form.querySelector('img.preview'))
        }
        await new Promise(resolve => setTimeout(resolve, 150))
        return Boolean(input.files?.length && input.files[0]?.name === name)
      },
    })
    if (upload?.result) attached++
    else attachFailed++
  }
  return { attached, skippedNoFace, blurErrors: [...blurErrors], attachFailed }
}
