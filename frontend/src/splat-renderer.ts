// VF World Factory Phase 1 (T3.3): Three.js + Spark (WebGL2) fusion controller & Export A helper.
// - Renderer backend locked to WebGL2 (THREE.WebGLRenderer + @sparkjsdev/spark) for Phase 1.
// - Single shared scene matrix: GLB owns 1.65m Walk AABB collision & ray picking; splat transform applied once on load.
// - Export A is strictly read-only (session tray download, zero project write path), reusing set-review-camera schema.

import type { Vec3 } from './set-package.ts'

export type ViewerRenderMode = 'realistic' | 'whitebox' | 'overlay'

export interface SetReviewCameraExport {
  camera_id: string
  coordinate_system: 'gltf-y-up-meters'
  position: Vec3
  target: Vec3
  up: Vec3
  fov_y_deg: number
  aspect_ratio: number
  clip_near_m: number
  clip_far_m: number
  width: number
  height: number
  source_package_id: string
  source_schema_version: '1.0' | '1.1' | '1.2'
  render_mode: ViewerRenderMode
  color_space: 'sRGB'
  exported_at: string
}

export interface FusionLifecycleHooks {
  onPauseLoop: () => void
  onResumeLoop: () => void
  onDisposeResources: () => void
}

export class SplatFusionController {
  readonly backend = 'webgl2' as const
  private mode: ViewerRenderMode
  private paused = false
  private disposed = false
  private splatTransformApplied = false
  private readonly hooks: FusionLifecycleHooks

  constructor(hasSplat: boolean, hooks: FusionLifecycleHooks) {
    this.mode = hasSplat ? 'realistic' : 'whitebox'
    this.hooks = hooks
  }

  getMode(): ViewerRenderMode {
    return this.mode
  }

  isPaused(): boolean {
    return this.paused
  }

  isDisposed(): boolean {
    return this.disposed
  }

  setMode(next: ViewerRenderMode, hasSplat: boolean): ViewerRenderMode {
    if (this.disposed) throw new Error('RENDERER_DISPOSED')
    this.mode = !hasSplat && next !== 'whitebox' ? 'whitebox' : next
    return this.mode
  }

  /** Guarantee splat optional 4x4 transform is applied strictly once on load (WF05). */
  applySplatTransformOnce(matrix: number[][] | undefined, applyFn: (m: number[][]) => void): boolean {
    if (this.splatTransformApplied || !matrix) return false
    applyFn(matrix)
    this.splatTransformApplied = true
    return true
  }

  /** Lifecycle: hidden -> immediately cancelAnimationFrame (0% background GPU). */
  onHidden(): void {
    if (this.disposed || this.paused) return
    this.paused = true
    this.hooks.onPauseLoop()
  }

  onVisible(): void {
    if (this.disposed || !this.paused) return
    this.paused = false
    this.hooks.onResumeLoop()
  }

  /** Lifecycle: disposing -> dispose GLB geometry/material/texture, Spark buffers & WebGL context. */
  dispose(): void {
    if (this.disposed) return
    this.paused = true
    this.disposed = true
    this.hooks.onPauseLoop()
    this.hooks.onDisposeResources()
  }
}

export function buildSetReviewCameraExport(input: {
  cameraId: string
  position: Vec3
  target: Vec3
  up: Vec3
  fovYDeg: number
  width: number
  height: number
  clipNearM?: number
  clipFarM?: number
  packageId: string
  schemaVersion: '1.0' | '1.1' | '1.2'
  renderMode: ViewerRenderMode
}): SetReviewCameraExport {
  if (!/^[A-Za-z0-9_-]{1,32}$/.test(input.cameraId)) {
    throw new Error('INVALID_CAMERA_ID')
  }
  if (!(input.width > 0 && input.height > 0 && input.fovYDeg > 1 && input.fovYDeg < 179)) {
    throw new Error('INVALID_CAMERA_INTRINSICS')
  }
  return {
    camera_id: input.cameraId,
    coordinate_system: 'gltf-y-up-meters',
    position: [...input.position] as Vec3,
    target: [...input.target] as Vec3,
    up: [...input.up] as Vec3,
    fov_y_deg: Number(input.fovYDeg.toFixed(4)),
    aspect_ratio: Number((input.width / input.height).toFixed(6)),
    clip_near_m: input.clipNearM ?? 0.05,
    clip_far_m: input.clipFarM ?? 200.0,
    width: Math.round(input.width),
    height: Math.round(input.height),
    source_package_id: input.packageId,
    source_schema_version: input.schemaVersion,
    render_mode: input.renderMode,
    color_space: 'sRGB',
    exported_at: new Date().toISOString(),
  }
}
