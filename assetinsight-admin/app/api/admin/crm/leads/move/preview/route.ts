import { type NextRequest } from "next/server";
import { postCrmMoveRequest } from "@/lib/crmMoveRequest";

export async function POST(request: NextRequest) {
  return postCrmMoveRequest(request, "/api/crm/admin/leads/move/preview", false);
}
