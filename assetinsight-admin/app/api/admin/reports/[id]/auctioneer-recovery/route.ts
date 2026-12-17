import { NextResponse, type NextRequest } from "next/server";
import { proxyJsonWithAdminAuth } from "@/lib/adminProxy";
import { PreviewResubmitRequestError, readAuctioneerRecoveryRequest } from "@/lib/previewResubmitRequest";

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[a-f\d]{24}$/i.test(id)) return NextResponse.json({ message: "Invalid report ID." }, { status: 400 });

  try {
    const body = await readAuctioneerRecoveryRequest(request);
    const response = await proxyJsonWithAdminAuth(request, `/api/admin/reports/${id}/auctioneer-recovery`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      replayAfterRefresh: body.action === "check",
    });
    response.headers.set("Cache-Control", "no-store, private");
    return response;
  } catch (error) {
    if (error instanceof PreviewResubmitRequestError) {
      return NextResponse.json({ message: error.message }, { status: error.status });
    }
    return NextResponse.json({ message: "Could not confirm the Auctioneer status. Check again before taking further action." }, { status: 502 });
  }
}
