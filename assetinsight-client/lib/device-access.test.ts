/**
 * Device access camera check: a blocked camera says how to allow it, as short
 * steps plus one line for iPhone and iPad Safari (owner, 2026-11-28, "do 5-9").
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CAMERA_ALLOW_STEPS,
  CAMERA_BLOCKED_MESSAGE,
  CameraVerificationError,
  collectVerifiedDeviceContext,
} from "./device-access";

const originalMediaDevices = Object.getOwnPropertyDescriptor(window.navigator, "mediaDevices");

function cameraThatRejects(name: string) {
  Object.defineProperty(window.navigator, "mediaDevices", {
    configurable: true,
    value: {
      enumerateDevices: vi.fn(async () => [{ kind: "videoinput", deviceId: "cam-1", label: "Camera" }]),
      getUserMedia: vi.fn(async () => {
        throw new DOMException("The camera was refused", name);
      }),
    },
  });
}

describe("camera verification", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    if (originalMediaDevices) Object.defineProperty(window.navigator, "mediaDevices", originalMediaDevices);
    else Reflect.deleteProperty(window.navigator, "mediaDevices");
  });

  it.each(["NotAllowedError", "SecurityError"])(
    "explains how to allow a camera blocked with %s",
    async (name) => {
      cameraThatRejects(name);
      const error = await collectVerifiedDeviceContext().catch((caught: unknown) => caught);

      expect(error).toBeInstanceOf(CameraVerificationError);
      expect((error as CameraVerificationError).code).toBe("denied");
      expect((error as CameraVerificationError).message).toBe(CAMERA_BLOCKED_MESSAGE);
      expect(CAMERA_BLOCKED_MESSAGE).toBe(
        "Camera access is blocked. To allow it: " +
          "1. Click the icon at the left of the address bar. " +
          "2. Set Camera to Allow. " +
          "3. Reload the page, then press Allow camera access. " +
          "On iPhone or iPad: Settings › Safari › Camera › Allow, then reload."
      );
      expect(CAMERA_ALLOW_STEPS).toHaveLength(3);
    }
  );

  it("keeps a camera that fails for another reason on its own message", async () => {
    cameraThatRejects("NotReadableError");
    const error = await collectVerifiedDeviceContext().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(CameraVerificationError);
    expect((error as CameraVerificationError).code).toBe("unavailable");
    expect((error as CameraVerificationError).message).toBe(
      "Camera access could not be verified. Check the camera and try again."
    );
  });
});
