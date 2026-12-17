import { NextResponse, type NextRequest } from "next/server";
import { proxyJsonWithAdminAuth } from "@/lib/adminProxy";
import { PreviewResubmitRequestError, readPreviewMutationJson } from "@/lib/previewResubmitRequest";

export async function postCrmMoveRequest(request: NextRequest, endpoint: string, mutates: boolean) {
  try {
    const body = await readPreviewMutationJson(request);
    return await proxyJsonWithAdminAuth(request, endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      replayAfterRefresh: !mutates,
    });
  } catch (error) {
    if (error instanceof PreviewResubmitRequestError) {
      return NextResponse.json({ message: error.message }, { status: error.status });
    }
    const message = mutates
      ? "The outcome could not be confirmed. Reload the current owners and Recent moves before trying again."
      : "The lead count could not be loaded. Please try again.";
    return NextResponse.json({ message }, { status: 502 });
  }
}
