import { NextResponse, type NextRequest } from "next/server";
import { proxyJsonWithAdminAuth } from "@/lib/adminProxy";
import { PreviewResubmitRequestError, readAssetWorkflowReminderRequest } from "@/lib/previewResubmitRequest";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[a-f\d]{24}$/i.test(id)) return NextResponse.json({ message: "Invalid report ID." }, { status: 400 });

  let body;
  try {
    body = await readAssetWorkflowReminderRequest(request);
  } catch (error) {
    return NextResponse.json({ message: error instanceof PreviewResubmitRequestError ? error.message : "Unable to read this request." }, { status: error instanceof PreviewResubmitRequestError ? error.status : 400 });
  }

  try {
    const response = await proxyJsonWithAdminAuth(request, `/api/admin/reports/${encodeURIComponent(id)}/workflow-reminder`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      replayAfterRefresh: false,
    });
    response.headers.set("Cache-Control", "no-store, private");
    return response;
  } catch {
    return NextResponse.json({ message: "Reminder delivery could not be confirmed. Refresh the report before trying again." }, { status: 502 });
  }
}
