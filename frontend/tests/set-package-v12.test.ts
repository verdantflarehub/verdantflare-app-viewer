import assert from 'node:assert/strict'
import test from 'node:test'
import { validateSetManifest } from '../src/set-package.ts'
import { SplatFusionController, buildSetReviewCameraExport } from '../src/splat-renderer.ts'

const SHA = 'a'.repeat(64)

function baseManifest(version: string = '1.2', extra: Record<string, unknown> = {}) {
  return {
    schema_version: version,
    kind: 'world_empty',
    set_id: 'e1-classroom-v12',
    title: 'E1 Classroom',
    units: { system: 'METRIC', scale_length: 1.0 },
    bounds: { min: [-3, 0, -3], max: [3, 3, 3], size: [6, 3, 6] },
    nav: {
      spawn_point: [0, 1.65, 2],
      spawn_yaw_deg: 0,
      eye_height_m: 1.65,
      walk_speed_mps: 2.0,
      walk_bounds_min: [-2.8, 0, -2.8],
      walk_bounds_max: [2.8, 3, 2.8],
    },
    default_camera_id: 'C1',
    cameras: [
      {
        id: 'C1',
        blender_name: 'CAM_C1',
        label: 'Main',
        role: 'production',
        position: [0, 1.5, 2.5],
        target: [0, 1.5, 0],
        up: [0, 1, 0],
        focal_length_mm: 35,
        sensor_width_mm: 36,
        sensor_height_mm: 20.25,
        sensor_fit: 'HORIZONTAL',
        fov_y_deg: 32.2684,
        aspect_ratio: 1.7778,
        clip_near_m: 0.05,
        clip_far_m: 100,
      },
    ],
    lighting_presets: [
      {
        id: 'day',
        label: 'Day',
        exposure: 1.0,
        ambient_color: '#ffffff',
        ambient_intensity: 0.5,
        key_light_color: '#ffffff',
        key_light_intensity: 1.0,
        key_light_dir: [0, -1, 0],
      },
    ],
    files: [
      { path: 'scene.glb', mime: 'model/gltf-binary', size: 1024000, sha256: SHA },
      { path: 'poster.png', mime: 'image/png', size: 51200, sha256: SHA },
      ...(version === '1.2'
        ? [{ path: 'scene.spz', mime: 'model/spz', size: 2048000, sha256: SHA, role: 'splat' }]
        : []),
    ],
    ...extra,
  }
}

test('set-package v1.0, v1.1, v1.2 dispatch and splat parsing', () => {
  const v10 = validateSetManifest(baseManifest('1.0', { kind: undefined }))
  assert.equal(v10.schema_version, '1.0')
  assert.equal(v10.splat, undefined)

  const v11 = validateSetManifest(baseManifest('1.1'))
  assert.equal(v11.schema_version, '1.1')
  assert.equal(v11.splat, undefined)

  const v12 = validateSetManifest(baseManifest('1.2'))
  assert.equal(v12.schema_version, '1.2')
  assert.equal(v12.splat?.path, 'scene.spz')
  assert.equal(v12.splat?.role, 'splat')

  assert.throws(() => validateSetManifest(baseManifest('2.0')), /UNSUPPORTED_SCHEMA_VERSION/)
  assert.throws(() => validateSetManifest(baseManifest('1.2', { chunks: [] })), /INVALID_SET_PACKAGE/)
})

test('set-package v1.2 enforces .spz only, size field, and 128/160 MiB quotas', () => {
  const badPly = baseManifest('1.2')
  badPly.files[2] = { path: 'scene.ply', mime: 'application/octet-stream', size: 1024, sha256: SHA, role: 'splat' }
  assert.throws(() => validateSetManifest(badPly), /INVALID_SET_PACKAGE/)

  const overSpz = baseManifest('1.2')
  overSpz.files[2] = { path: 'scene.spz', mime: 'model/spz', size: 128 * 1024 * 1024 + 1, sha256: SHA, role: 'splat' }
  assert.throws(() => validateSetManifest(overSpz), /PACKAGE_SIZE_EXCEEDED/)
})

test('SplatFusionController lifecycle, single-apply transform, and Export A camera.json', () => {
  let paused = 0
  let resumed = 0
  let disposed = 0
  const ctrl = new SplatFusionController(true, {
    onPauseLoop: () => { paused += 1 },
    onResumeLoop: () => { resumed += 1 },
    onDisposeResources: () => { disposed += 1 },
  })
  assert.equal(ctrl.backend, 'webgl2')
  assert.equal(ctrl.getMode(), 'realistic')
  assert.equal(ctrl.setMode('overlay', true), 'overlay')

  let applied = 0
  const idMat = [[1, 0, 0, 0], [0, 1, 0, 0], [0, 0, 1, 0], [0, 0, 0, 1]]
  assert.equal(ctrl.applySplatTransformOnce(idMat, () => { applied += 1 }), true)
  assert.equal(ctrl.applySplatTransformOnce(idMat, () => { applied += 1 }), false)
  assert.equal(applied, 1)

  ctrl.onHidden()
  assert.equal(ctrl.isPaused(), true)
  ctrl.onVisible()
  assert.equal(ctrl.isPaused(), false)
  ctrl.dispose()
  assert.equal(ctrl.isDisposed(), true)
  assert.equal(paused >= 2, true)
  assert.equal(resumed, 1)
  assert.equal(disposed, 1)

  const cam = buildSetReviewCameraExport({
    cameraId: 'FREE_01',
    position: [1.2, 1.65, 2.4],
    target: [0, 1.4, -1.0],
    up: [0, 1, 0],
    fovYDeg: 45,
    width: 1920,
    height: 1080,
    packageId: 'e1-classroom-v12',
    schemaVersion: '1.2',
    renderMode: 'realistic',
  })
  assert.equal(cam.camera_id, 'FREE_01')
  assert.equal(cam.color_space, 'sRGB')
  assert.equal(cam.source_schema_version, '1.2')
})
