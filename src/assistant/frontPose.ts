/// <reference types="vite/client" />
import { PoseLandmarker, type Landmark } from '@mediapipe/tasks-vision'
import wasmLoaderPath from '@mediapipe/tasks-vision/vision_wasm_internal.js?url'
import wasmBinaryPath from '@mediapipe/tasks-vision/vision_wasm_internal.wasm?url'

function facesCamera(left: Landmark, right: Landmark) {
  // A front view places the person's anatomical left on the viewer's right.
  // Require both sides to be visible and reject narrow, side-on poses.
  const width = left.x - right.x
  return left.visibility >= 0.8 && right.visibility >= 0.8 &&
    width > Math.hypot(left.y - right.y, left.z - right.z)
}

export async function createFrontPoseCheck() {
  const detector = await PoseLandmarker.createFromOptions({ wasmLoaderPath, wasmBinaryPath }, {
    baseOptions: { modelAssetPath: chrome.runtime.getURL('pose_landmarker_lite.task'), delegate: 'CPU' },
    runningMode: 'IMAGE',
    numPoses: 2,
  })
  return {
    async accepts(photo: Blob) {
      const image = await createImageBitmap(photo)
      try {
        const result = detector.detect(image)
        try {
          if (result.worldLandmarks.length !== 1) return false
          const [pose] = result.worldLandmarks
          return facesCamera(pose[11], pose[12]) && facesCamera(pose[23], pose[24])
        } finally {
          result.close()
        }
      } finally {
        image.close()
      }
    },
    close: () => detector.close(),
  }
}
