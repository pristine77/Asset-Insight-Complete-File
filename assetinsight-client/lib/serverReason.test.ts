import axios, { AxiosError, AxiosHeaders, type InternalAxiosRequestConfig } from "axios";
import { describe, expect, it, vi } from "vitest";
import API from "./api";
import { clearTokens, setTokens } from "./auth-storage";
import { serverReason, withServerReason } from "./serverReason";

vi.mock("./device-access", () => ({ getDeviceKey: () => "test-device" }));

const refused = (data: unknown, status = 409) => ({ message: `Request failed with status code ${status}`, response: { status, data } });

// Owner 2026-12-18, "can all error speak clear reason?"
describe("the server's own reason", () => {
  it.each([
    [{ message: "Lot number 40 is already assigned within this event." }, "Lot number 40 is already assigned within this event."],
    [{ success: false, error: "This report is already being processed." }, "This report is already being processed."],
    [{ error: { message: "Your part of this contract is already closed." } }, "Your part of this contract is already closed."],
  ])("is read from %j", (data, expected) => {
    expect(serverReason(refused(data))).toBe(expected);
  });

  it.each([
    { error: "not_found" },
    { message: "E11000 duplicate key error collection: reports" },
    { message: "Cast to ObjectId failed for value \"x\" at path \"_id\"" },
    { message: "TypeError: Cannot read properties of undefined (reading 'lots')" },
    { message: "connect ECONNREFUSED 10.0.0.4:27017" },
    { message: "See https://internal.example.test/logs" },
    "<html><body>413 Request Entity Too Large</body></html>",
    {},
  ])("is not taken from %j", (data) => {
    expect(serverReason(refused(data))).toBeUndefined();
  });

  it("replaces axios's status text and keeps it aside", async () => {
    const error = refused({ message: "Lot 3 needs a fair market value before you submit." }, 400) as any;
    await withServerReason(error);
    expect(error.message).toBe("Lot 3 needs a fair market value before you submit.");
    expect(error.transportMessage).toBe("Request failed with status code 400");
  });

  it("reads a refused file download's JSON", async () => {
    const blob = new Blob([JSON.stringify({ message: "This report's files are not ready yet." })], { type: "application/json" });
    const error = refused(blob, 409) as any;
    await withServerReason(error);
    expect(error.message).toBe("This report's files are not ready yet.");
  });

  it("leaves a network failure as it is", async () => {
    const error = { message: "Network Error" } as any;
    await withServerReason(error);
    expect(error.message).toBe("Network Error");
  });

  it("reaches every screen through the API client", async () => {
    clearTokens();
    setTokens({ accessToken: "access-a", refreshToken: "refresh-a" });
    vi.spyOn(axios, "post");
    const adapter = async (config: InternalAxiosRequestConfig) => {
      throw new AxiosError("Request failed with status code 409", undefined, config, undefined, {
        config, data: { message: "Your part of this contract is already closed." }, status: 409, statusText: "Conflict", headers: new AxiosHeaders(),
      });
    };
    const error: any = await API.post("/auctioneer/work-items/x/delivery", {}, { adapter }).catch((caught: unknown) => caught);
    expect(error.message).toBe("Your part of this contract is already closed.");
    expect(error.response.status).toBe(409);
  });
});
