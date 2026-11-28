/*
 * The Android camera turned round (owner, 2026-11-28, a phone screenshot of the
 * left-hand layout: "make sure that the camera is not showing object upside
 * down"). A 90 <-> 270 turn is not a configuration change, so the activity's
 * onConfigurationChanged (and updatePreviewSurface) never ran and the preview
 * kept its old rotation: the picture showed upside down. The engine now listens
 * for the display turning and gives the preview, photo and video use cases the
 * new rotation.
 */
import fs from 'node:fs';
import path from 'node:path';

const engine = fs.readFileSync(
  path.resolve(__dirname, '../../modules/auction-camera/android/src/main/java/expo/modules/auctioncamera/viewextensions/CameraViewEngine.kt'),
  'utf8',
).replace(/\r\n/g, '\n');

describe('Android camera turned round (rail on the left)', () => {
  it('gives every use case the display rotation as soon as the screen turns', () => {
    expect(engine).toContain('private val displayRotationListener = object : DisplayManager.DisplayListener {');
    expect(engine).toContain('if (rotation != appliedDisplayRotation) applyDisplayRotation(rotation)');
    const apply = engine.slice(engine.indexOf('private fun applyDisplayRotation(rotation: Int) {'), engine.indexOf('private fun setupDisplayRotationListener()'));
    expect(apply).toContain('if (::preview.isInitialized) preview.targetRotation = rotation');
    expect(apply).toContain('if (::imageCapture.isInitialized) imageCapture.targetRotation = rotation');
    expect(apply).toContain('if (::videoCapture.isInitialized) videoCapture.targetRotation = rotation');
  });

  it('registers the listener when the engine starts and removes it on shutdown', () => {
    expect(engine).toContain('setupOrientationListener()\n        setupDisplayRotationListener()');
    expect(engine).toContain('?.registerDisplayListener(displayRotationListener, Handler(Looper.getMainLooper()))');
    const shutdown = engine.slice(engine.indexOf('fun shutdown() {'), engine.indexOf('cameraExecutor.shutdown()', engine.indexOf('fun shutdown() {')));
    expect(shutdown).toContain('unregisterDisplayListener(displayRotationListener)');
  });

  it('declares the listener before init registers it (Kotlin runs them in file order)', () => {
    const field = engine.indexOf('private val displayRotationListener = object');
    const init = engine.indexOf('    init {\n        setupOrientationListener()');
    expect(field).toBeGreaterThan(0);
    expect(init).toBeGreaterThan(field);
  });

  it('a portrait-landscape turn takes the same step', () => {
    const update = engine.slice(engine.indexOf('fun updatePreviewSurface(previewView: PreviewView) {'), engine.indexOf('fun getUltraWideLabel()'));
    expect(update).toContain('applyDisplayRotation(displayRotation)');
  });
});
