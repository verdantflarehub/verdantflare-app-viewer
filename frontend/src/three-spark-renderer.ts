// VF World Factory Phase 1: Unified Three.js + @sparkjsdev/spark (WebGL2) Viewport Renderer.
// Replaces legacy hand-rolled WebGL2 renderer while keeping 100% v1.0 / v1.1 GLB compatibility
// and adding v1.2 .spz 3DGS realistic walkthrough, whitebox/overlay fusion, and Export A sRGB capture.

import * as THREE from 'three'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { SparkRenderer, SplatFileType, SplatMesh } from '@sparkjsdev/spark'
import type { ParsedGlbScene, SetCamera, SetLightingPreset, Vec3 } from './set-package.ts'
import type { BrowseMode, ViewportMetrics } from './glb-renderer.ts'
import type { ViewerRenderMode } from './splat-renderer.ts'

export interface RenderFrameParams {
  cameraPos: Vec3
  cameraTarget: Vec3
  cameraUp: Vec3
  fovYDeg: number
  projection?: 'PERSP' | 'ORTHO'
  orthoScale?: number
  cameraAspect?: number
  overscanY?: number
  hiddenObjects?: string[]
  hiddenPrefixes?: string[]
  indoorTileGrid?: boolean
  near: number
  far: number
  preset: SetLightingPreset
  showHelpers: boolean
  renderMode?: ViewerRenderMode
  overlayOpacity?: number
  overrideWidth?: number
  overrideHeight?: number
}

export interface CaptureScreenshotParams {
  cameraPos: Vec3
  cameraTarget: Vec3
  cameraUp: Vec3
  fovYDeg: number
  projection?: 'PERSP' | 'ORTHO'
  orthoScale?: number
  cameraAspect?: number
  hiddenObjects?: string[]
  hiddenPrefixes?: string[]
  indoorTileGrid?: boolean
  near: number
  far: number
  preset: SetLightingPreset
  renderMode?: ViewerRenderMode
  overlayOpacity?: number
  width?: number
  height?: number
}

function toLocalBytes(src: ArrayBuffer): Uint8Array {
  // Allocate in current JS realm so Wujie cross-realm ArrayBuffers pass Three.js / SparkJS instanceof checks.
  const local = new Uint8Array(src.byteLength)
  local.set(new Uint8Array(src))
  return local
}

export class ThreeSparkViewportRenderer {
  private readonly canvas: HTMLCanvasElement
  private webglRenderer: THREE.WebGLRenderer | null = null
  private sparkRenderer: SparkRenderer | null = null
  private scene: THREE.Scene | null = null
  private perspCamera: THREE.PerspectiveCamera | null = null
  private orthoCamera: THREE.OrthographicCamera | null = null
  private ambientLight: THREE.AmbientLight | null = null
  private hemiLight: THREE.HemisphereLight | null = null
  private keyLight: THREE.DirectionalLight | null = null
  private fillLight: THREE.DirectionalLight | null = null

  private glbGroup: THREE.Group | null = null
  private splatMesh: SplatMesh | null = null
  private helperGroup: THREE.Group | null = null
  private gridHelper: THREE.LineSegments | null = null
  private frustumHelper: THREE.LineSegments | null = null
  private parsedMeta: ParsedGlbScene | null = null
  private originalMaterials = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>()
  private overlayMaterial: THREE.MeshBasicMaterial | null = null
  private clayMaterial: THREE.MeshStandardMaterial | null = null

  private backendLabel: ViewportMetrics['backend'] = 'WebGL2'
  private fallbackActive = false
  private lastFrameTime = 0
  private fpsSamples: number[] = []
  private splatTransformApplied = false
  private hasSplatAsset = false
  private disposed = false

  constructor(canvas: HTMLCanvasElement) {
    this.canvas = canvas
  }

  hasSplat(): boolean {
    return this.hasSplatAsset
  }

  async init(_rendererHint: 'auto' | 'webgl2' = 'webgl2'): Promise<void> {
    if (this.disposed) throw new Error('RENDERER_DISPOSED')
    const gl = this.canvas.getContext('webgl2', {
      antialias: false,
      alpha: false,
      depth: true,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    })
    if (!gl) {
      throw new Error('当前浏览器不支持 WebGL2 渲染上下文。')
    }

    const renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      context: gl,
      antialias: false,
      alpha: false,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    })
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.toneMapping = THREE.NoToneMapping
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    this.webglRenderer = renderer
    this.backendLabel = 'WebGL2'
    this.fallbackActive = false

    const scene = new THREE.Scene()
    scene.background = new THREE.Color(0x16181a)
    this.scene = scene

    // SparkRenderer integrates 3DGS sorting & depth compositing with Three.js WebGL2
    this.sparkRenderer = new SparkRenderer({
      renderer,
      premultipliedAlpha: true,
      autoUpdate: true,
      preUpdate: true,
    })
    scene.add(this.sparkRenderer)

    this.perspCamera = new THREE.PerspectiveCamera(45, 16 / 9, 0.05, 200)
    this.orthoCamera = new THREE.OrthographicCamera(-10, 10, 6, -6, 0.05, 200)

    this.ambientLight = new THREE.AmbientLight(0xffffff, 0.65)
    this.hemiLight = new THREE.HemisphereLight(0xdbe8ff, 0x3b3530, 0.45)
    this.keyLight = new THREE.DirectionalLight(0xfff5e8, 1.35)
    this.keyLight.position.set(4, 7, 5)
    this.fillLight = new THREE.DirectionalLight(0x9ec5ff, 0.55)
    this.fillLight.position.set(-5, 3, -4)
    scene.add(this.ambientLight, this.hemiLight, this.keyLight, this.fillLight)

    this.helperGroup = new THREE.Group()
    this.helperGroup.name = '__VF_HELPERS__'
    scene.add(this.helperGroup)

    this.overlayMaterial = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      wireframe: true,
      transparent: true,
      opacity: 0.45,
      depthTest: true,
      depthWrite: false,
    })
    this.clayMaterial = new THREE.MeshStandardMaterial({
      color: 0xd6d9de,
      roughness: 0.85,
      metalness: 0.02,
      side: THREE.DoubleSide,
    })
  }

  async loadScene(
    glbBytes: ArrayBuffer,
    parsed: ParsedGlbScene,
    cameras: SetCamera[],
    spzBytes?: ArrayBuffer | null,
    splatTransform?: number[][]
  ): Promise<void> {
    if (!this.scene || !this.webglRenderer) throw new Error('RENDERER_NOT_INITIALIZED')
    this.clearSceneObjects()
    this.parsedMeta = parsed

    const loader = new GLTFLoader()
    const localGlbBuffer = toLocalBytes(glbBytes).buffer
    const gltf = await new Promise<{ scene: THREE.Group }>((resolve, reject) => {
      loader.parse(
        localGlbBuffer,
        '',
        result => resolve({ scene: result.scene }),
        err => reject(err instanceof Error ? err : new Error(String(err)))
      )
    })

    const group = new THREE.Group()
    group.name = '__VF_GLB_ROOT__'
    group.add(gltf.scene)
    gltf.scene.traverse(obj => {
      if ((obj as THREE.Mesh).isMesh) {
        const mesh = obj as THREE.Mesh
        this.originalMaterials.set(mesh, mesh.material)
        const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
        for (const m of mats) {
          if (m) m.side = THREE.DoubleSide
        }
      }
    })
    this.glbGroup = group
    this.scene.add(group)

    this.buildHelpers(parsed, cameras)

    // Optional v1.2 .spz Gaussian Splat layer
    this.hasSplatAsset = false
    this.splatTransformApplied = false
    if (spzBytes && spzBytes.byteLength > 0) {
      const splat = new SplatMesh({
        fileBytes: toLocalBytes(spzBytes),
        fileType: SplatFileType.SPZ,
      })
      splat.name = '__VF_SPLAT_ROOT__'
      await splat.initialized
      if (splatTransform && !this.splatTransformApplied) {
        const m4 = new THREE.Matrix4()
        // Row-major 4x4 array -> Three.js Matrix4.set(n11..n44)
        const flat = splatTransform.flat()
        if (flat.length === 16) {
          m4.set(
            flat[0], flat[1], flat[2], flat[3],
            flat[4], flat[5], flat[6], flat[7],
            flat[8], flat[9], flat[10], flat[11],
            flat[12], flat[13], flat[14], flat[15]
          )
          splat.applyMatrix4(m4)
          this.splatTransformApplied = true
        }
      }
      this.splatMesh = splat
      this.hasSplatAsset = true
      this.scene.add(splat)
    }
  }

  private buildHelpers(parsed: ParsedGlbScene, cameras: SetCamera[]): void {
    if (!this.helperGroup) return
    const box = new THREE.Box3().setFromObject(this.glbGroup || new THREE.Object3D())
    const bMin = box.isEmpty() ? new THREE.Vector3(-4, 0, -4) : box.min
    const bMax = box.isEmpty() ? new THREE.Vector3(4, 3, 4) : box.max
    const sizeX = Math.max(4, bMax.x - bMin.x)
    const sizeZ = Math.max(4, bMax.z - bMin.z)
    const halfSpan = Math.min(40, Math.ceil(Math.max(sizeX, sizeZ) * 0.75))
    const step = halfSpan > 15 ? 1.0 : 0.5
    const y = bMin.y + 0.002

    const gridPts: number[] = []
    for (let v = -halfSpan; v <= halfSpan + 1e-4; v += step) {
      gridPts.push(-halfSpan, y, v, halfSpan, y, v)
      gridPts.push(v, y, -halfSpan, v, y, halfSpan)
    }
    const gridGeo = new THREE.BufferGeometry()
    gridGeo.setAttribute('position', new THREE.Float32BufferAttribute(gridPts, 3))
    const gridMat = new THREE.LineBasicMaterial({
      color: 0x62707d,
      transparent: true,
      opacity: 0.3,
    })
    this.gridHelper = new THREE.LineSegments(gridGeo, gridMat)
    this.helperGroup.add(this.gridHelper)

    const frustumPts: number[] = []
    for (const cam of cameras) {
      const p = cam.position
      const t = cam.target
      const dx = t[0] - p[0]
      const dy = t[1] - p[1]
      const dz = t[2] - p[2]
      const len = Math.hypot(dx, dy, dz) || 1
      const scale = Math.min(0.8, len * 0.3)
      const tip: Vec3 = [p[0] + (dx / len) * scale, p[1] + (dy / len) * scale, p[2] + (dz / len) * scale]
      frustumPts.push(p[0], p[1], p[2], tip[0], tip[1], tip[2])
    }
    if (frustumPts.length > 0) {
      const fGeo = new THREE.BufferGeometry()
      fGeo.setAttribute('position', new THREE.Float32BufferAttribute(frustumPts, 3))
      const fMat = new THREE.LineBasicMaterial({
        color: 0x75c7ab,
        transparent: true,
        opacity: 0.72,
      })
      this.frustumHelper = new THREE.LineSegments(fGeo, fMat)
      this.helperGroup.add(this.frustumHelper)
    }
  }

  private applyLayerVisibilityAndMaterials(params: RenderFrameParams): void {
    const mode: ViewerRenderMode = !this.hasSplatAsset
      ? 'whitebox'
      : (params.renderMode ?? 'realistic')

    if (this.splatMesh) {
      this.splatMesh.visible = mode === 'realistic' || mode === 'overlay'
      this.splatMesh.opacity = 1.0
    }

    if (this.glbGroup) {
      const showGlb = mode === 'whitebox' || mode === 'overlay'
      this.glbGroup.visible = showGlb
      const hiddenSet = new Set(params.hiddenObjects || [])
      const hiddenPrefixes = params.hiddenPrefixes || []
      const useOverlay = mode === 'overlay'
      const useClay = !useOverlay && params.preset.id === 'wireframe-clay'

      if (this.overlayMaterial) {
        this.overlayMaterial.opacity = Math.max(0.1, Math.min(0.95, params.overlayOpacity ?? 0.45))
      }

      this.glbGroup.traverse(obj => {
        if (obj === this.glbGroup) return
        const name = obj.name || ''
        const hiddenByExact = hiddenSet.has(name)
        const hiddenByPrefix = hiddenPrefixes.some(pref => name.startsWith(pref))
        obj.visible = !(hiddenByExact || hiddenByPrefix)

        if ((obj as THREE.Mesh).isMesh) {
          const mesh = obj as THREE.Mesh
          if (useOverlay && this.overlayMaterial) {
            mesh.material = this.overlayMaterial
          } else if (useClay && this.clayMaterial) {
            mesh.material = this.clayMaterial
          } else {
            const orig = this.originalMaterials.get(mesh)
            if (orig) mesh.material = orig
          }
        }
      })
    }

    if (this.helperGroup) {
      this.helperGroup.visible = params.showHelpers
    }
  }

  renderFrame(params: RenderFrameParams): ViewportMetrics {
    const now = performance.now()
    const dt = this.lastFrameTime > 0 ? Math.max(0.5, now - this.lastFrameTime) : 16.67
    this.lastFrameTime = now
    const instantFps = Math.min(240, 1000 / dt)
    this.fpsSamples.push(instantFps)
    if (this.fpsSamples.length > 24) this.fpsSamples.shift()
    const avgFps = Math.round(this.fpsSamples.reduce((a, b) => a + b, 0) / this.fpsSamples.length)

    if (!this.webglRenderer || !this.scene || !this.perspCamera || !this.orthoCamera) {
      return {
        backend: this.backendLabel,
        fallbackActive: this.fallbackActive,
        fps: avgFps,
        frameTimeMs: Number(dt.toFixed(2)),
        drawCalls: 0,
        triangles: 0,
        nodes: 0,
        textures: 0,
      }
    }

    const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1
    const isOverride = params.overrideWidth !== undefined && params.overrideHeight !== undefined
    const targetW = params.overrideWidth ?? Math.max(320, Math.floor(this.canvas.clientWidth || 1280))
    const targetH = params.overrideHeight ?? Math.max(200, Math.floor(this.canvas.clientHeight || 720))

    if (isOverride) {
      this.webglRenderer.setPixelRatio(1)
      this.webglRenderer.setSize(targetW, targetH, false)
    } else {
      this.webglRenderer.setPixelRatio(dpr)
      if (
        this.canvas.width !== Math.floor(targetW * dpr) ||
        this.canvas.height !== Math.floor(targetH * dpr)
      ) {
        this.webglRenderer.setSize(targetW, targetH, false)
      }
    }

    // Lighting & background
    const ambColor = new THREE.Color(params.preset.ambient_color || '#c8d6d0')
    const keyColor = new THREE.Color(params.preset.key_light_color || '#fff3e0')
    if (this.ambientLight) {
      this.ambientLight.color.copy(ambColor)
      this.ambientLight.intensity = Math.max(0.25, params.preset.ambient_intensity * 0.75)
    }
    if (this.keyLight) {
      this.keyLight.color.copy(keyColor)
      this.keyLight.intensity = Math.max(0.4, params.preset.key_light_intensity * 1.1)
    }
    const indoor = params.indoorTileGrid !== false
    if (indoor) {
      this.scene.background = new THREE.Color(
        ambColor.r * 0.14,
        ambColor.g * 0.15,
        ambColor.b * 0.14
      )
    } else {
      this.scene.background = new THREE.Color(
        Math.min(0.76, ambColor.r * 0.88 + 0.18),
        Math.min(0.78, ambColor.g * 0.88 + 0.19),
        Math.min(0.80, ambColor.b * 0.88 + 0.21)
      )
    }

    this.applyLayerVisibilityAndMaterials(params)

    const aspect = targetW / Math.max(1, targetH)
    const overscanY = Math.max(1.0, params.overscanY ?? 1.0)
    const camAspect = params.cameraAspect && params.cameraAspect > 0 ? params.cameraAspect : 16 / 9
    const far = Math.max(20, params.far)
    const near = Math.max(0.05, params.near)

    let activeCamera: THREE.Camera
    if (params.projection === 'ORTHO') {
      const oScale = Math.max(1.0, params.orthoScale ?? 24)
      const safeFrameWorldH = oScale / camAspect
      const canvasWorldH = safeFrameWorldH * overscanY
      const canvasWorldW = canvasWorldH * aspect
      this.orthoCamera.left = -canvasWorldW * 0.5
      this.orthoCamera.right = canvasWorldW * 0.5
      this.orthoCamera.top = canvasWorldH * 0.5
      this.orthoCamera.bottom = -canvasWorldH * 0.5
      this.orthoCamera.near = near
      this.orthoCamera.far = far
      this.orthoCamera.position.set(params.cameraPos[0], params.cameraPos[1], params.cameraPos[2])
      this.orthoCamera.up.set(params.cameraUp[0], params.cameraUp[1], params.cameraUp[2])
      this.orthoCamera.lookAt(params.cameraTarget[0], params.cameraTarget[1], params.cameraTarget[2])
      this.orthoCamera.updateProjectionMatrix()
      activeCamera = this.orthoCamera
    } else {
      const baseTanHalfY = Math.tan(((params.fovYDeg * Math.PI) / 180) * 0.5)
      const effectiveFovYDeg = (2 * Math.atan(baseTanHalfY * overscanY) * 180) / Math.PI
      this.perspCamera.fov = effectiveFovYDeg
      this.perspCamera.aspect = aspect
      this.perspCamera.near = near
      this.perspCamera.far = far
      this.perspCamera.position.set(params.cameraPos[0], params.cameraPos[1], params.cameraPos[2])
      this.perspCamera.up.set(params.cameraUp[0], params.cameraUp[1], params.cameraUp[2])
      this.perspCamera.lookAt(params.cameraTarget[0], params.cameraTarget[1], params.cameraTarget[2])
      this.perspCamera.updateProjectionMatrix()
      activeCamera = this.perspCamera
    }

    this.webglRenderer.render(this.scene, activeCamera)
    const info = this.webglRenderer.info

    return {
      backend: this.backendLabel,
      fallbackActive: this.fallbackActive,
      fps: avgFps,
      frameTimeMs: Number(dt.toFixed(2)),
      drawCalls: info.render.calls,
      triangles: this.parsedMeta?.triangleCount ?? info.render.triangles,
      nodes: this.parsedMeta?.nodeCount ?? 0,
      textures: this.parsedMeta?.textureCount ?? info.memory.textures,
    }
  }

  async captureCleanScreenshot(
    params: CaptureScreenshotParams
  ): Promise<{ blob: Blob; bytes: ArrayBuffer; dataUrl: string }> {
    const prevW = this.canvas.clientWidth || 1280
    const prevH = this.canvas.clientHeight || 720
    const capW = params.width ?? 1920
    const capH = params.height ?? 1080

    this.renderFrame({
      ...params,
      overscanY: 1.0,
      showHelpers: false,
      overrideWidth: capW,
      overrideHeight: capH,
    })

    const dataUrl = this.canvas.toDataURL('image/png')
    const blob = await new Promise<Blob>((resolve, reject) => {
      this.canvas.toBlob(b => {
        if (b) resolve(b)
        else reject(new Error('截图导出失败。'))
      }, 'image/png')
    })
    const bytes = await blob.arrayBuffer()

    // Restore viewport size
    const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1
    this.webglRenderer?.setPixelRatio(dpr)
    this.webglRenderer?.setSize(prevW, prevH, false)
    return { blob, bytes, dataUrl }
  }

  private clearSceneObjects(): void {
    if (this.glbGroup && this.scene) {
      this.scene.remove(this.glbGroup)
      this.glbGroup.traverse(obj => {
        if ((obj as THREE.Mesh).isMesh) {
          const mesh = obj as THREE.Mesh
          mesh.geometry?.dispose()
          const orig = this.originalMaterials.get(mesh) ?? mesh.material
          const mats = Array.isArray(orig) ? orig : [orig]
          for (const m of mats) {
            if (!m) continue
            const matRecord = m as unknown as Record<string, unknown>
            for (const key of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap']) {
              const tex = matRecord[key] as THREE.Texture | undefined
              if (tex && typeof tex.dispose === 'function') tex.dispose()
            }
            m.dispose()
          }
        }
      })
      this.glbGroup = null
      this.originalMaterials.clear()
    }
    if (this.splatMesh && this.scene) {
      this.scene.remove(this.splatMesh)
      this.splatMesh.dispose()
      this.splatMesh = null
      this.hasSplatAsset = false
    }
    if (this.gridHelper && this.helperGroup) {
      this.helperGroup.remove(this.gridHelper)
      this.gridHelper.geometry.dispose()
      ;(this.gridHelper.material as THREE.Material).dispose()
      this.gridHelper = null
    }
    if (this.frustumHelper && this.helperGroup) {
      this.helperGroup.remove(this.frustumHelper)
      this.frustumHelper.geometry.dispose()
      ;(this.frustumHelper.material as THREE.Material).dispose()
      this.frustumHelper = null
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.clearSceneObjects()
    this.overlayMaterial?.dispose()
    this.clayMaterial?.dispose()
    if (this.sparkRenderer && this.scene) {
      this.scene.remove(this.sparkRenderer)
      this.sparkRenderer.dispose()
      this.sparkRenderer = null
    }
    if (this.webglRenderer) {
      this.webglRenderer.dispose()
      this.webglRenderer.forceContextLoss()
      this.webglRenderer = null
    }
    this.scene = null
    this.perspCamera = null
    this.orthoCamera = null
  }
}

export type { BrowseMode, ViewportMetrics }
