import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import DeviceAccessView from "./DeviceAccessView";
import { useAuthContext } from "@/context/AuthContext";
import { CAMERA_BLOCKED_MESSAGE, CameraVerificationError } from "@/lib/device-access";

const replace = vi.fn();

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace }),
}));

vi.mock("next/image", () => ({
  default: () => null,
}));

vi.mock("@/context/AuthContext", () => ({
  useAuthContext: vi.fn(),
}));

vi.mock("@/components/auth/ThemeToggle", () => ({
  default: () => null,
}));

// The real camera error and its wording; only the browser reading is held.
vi.mock("@/lib/device-access", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/device-access")>()),
  buildBasicDeviceContext: vi.fn(() => new Promise(() => undefined)),
}));

const base = {
  user: null,
  sessionPresent: false,
  loading: false,
  error: null,
  loggingOut: false,
  refresh: vi.fn(),
  login: vi.fn(),
  acceptAuthResponse: vi.fn(),
  registerDevice: vi.fn(),
  refreshDeviceStatus: vi.fn(),
  rerequestDevice: vi.fn(),
  logout: vi.fn(),
};

describe("DeviceAccessView", () => {
  beforeEach(() => {
    replace.mockReset();
  });

  it("renders a pending request without redirecting away", () => {
    vi.mocked(useAuthContext).mockReturnValue({
      ...base,
      deviceAccess: {
        authState: "pending",
        challengeToken: "challenge",
        device: { id: "device-1", status: "pending", displayName: "Chrome" },
      },
    });

    render(<DeviceAccessView />);

    expect(screen.getByRole("heading", { name: /waiting for administrator approval/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /check status now/i })).toBeInTheDocument();
    expect(replace).not.toHaveBeenCalled();
  });

  it("shows a rejection reason, support details, and re-request action", () => {
    vi.mocked(useAuthContext).mockReturnValue({
      ...base,
      deviceAccess: {
        authState: "rejected",
        reason: "Unrecognized installation",
        supportContact: {
          name: "Security team",
          email: "security@example.test",
          phone: "+44 20 7946 0000",
        },
      },
    });

    render(<DeviceAccessView />);

    expect(screen.getByText("Unrecognized installation")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "security@example.test" })).toHaveAttribute(
      "href",
      "mailto:security@example.test"
    );
    expect(screen.getByRole("button", { name: /request again/i })).toBeInTheDocument();
  });

  it("does not offer a re-request when the IP is blocked", () => {
    vi.mocked(useAuthContext).mockReturnValue({
      ...base,
      deviceAccess: {
        authState: "ip_blocked",
        supportContact: {
          name: "Security team",
          email: "security@example.test",
          phone: "+44 20 7946 0000",
        },
      },
    });

    render(<DeviceAccessView />);

    expect(screen.getByRole("heading", { name: /this ip address is blocked/i })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /request again/i })).not.toBeInTheDocument();
  });

  // Owner, 2026-11-28 ("do 5-9"): a blocked camera says how to allow it.
  it("shows the steps to allow a blocked camera and keeps the same buttons", async () => {
    const registerDevice = vi.fn()
      .mockRejectedValueOnce(new CameraVerificationError(CAMERA_BLOCKED_MESSAGE, "denied"))
      .mockResolvedValueOnce(undefined);
    vi.mocked(useAuthContext).mockReturnValue({
      ...base,
      registerDevice,
      deviceAccess: { authState: "registration_required" },
    });

    render(<DeviceAccessView />);
    fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Camera access is blocked. To allow it:");
    expect(within(alert).getAllByRole("listitem").map((step) => step.textContent)).toEqual([
      "Click the icon at the left of the address bar.",
      "Set Camera to Allow.",
      "Reload the page, then press Allow camera access.",
    ]);
    expect(alert).toHaveTextContent("On iPhone or iPad: Settings › Safari › Camera › Allow, then reload.");
    expect(alert).not.toHaveTextContent("Update your browser permissions");
    expect(screen.getByRole("button", { name: "Allow camera access" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Sign out" })).toBeInTheDocument();

    fireEvent.click(within(alert).getByRole("button", { name: "Try again" }));
    expect(registerDevice).toHaveBeenCalledTimes(2);
  });

  it("keeps other camera errors as their own message, without the steps", async () => {
    vi.mocked(useAuthContext).mockReturnValue({
      ...base,
      registerDevice: vi.fn().mockRejectedValue(
        new CameraVerificationError("Camera access could not be verified. Check the camera and try again.", "unavailable")
      ),
      deviceAccess: { authState: "registration_required" },
    });

    render(<DeviceAccessView />);
    fireEvent.click(screen.getByRole("button", { name: "Allow camera access" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Camera access could not be verified. Check the camera and try again.");
    expect(within(alert).queryByRole("list")).not.toBeInTheDocument();
  });
});
