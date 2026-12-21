import { NextRequest, NextResponse } from "next/server";
import { authenticateApiRequest, isAuthError, safeApiError } from "@/lib/api-v1/auth";
import { PHONE, UUID } from "../phone";

/**
 * POST /api/v1/whatsapp/link — asocia una tarea al teléfono de WhatsApp del
 * cliente. Body: { task_id: uuid, phone: "593..." }
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
  const auth = await authenticateApiRequest(request);
  if (isAuthError(auth)) return auth;

  let body: { task_id?: unknown; phone?: unknown };
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  if (typeof body?.task_id !== "string" || !UUID.test(body.task_id)) {
    return NextResponse.json({ error: '"task_id" must be a UUID' }, { status: 400 });
  }
  if (typeof body.phone !== "string" || !PHONE.test(body.phone)) {
    return NextResponse.json({ error: '"phone" must be 8 to 15 digits' }, { status: 400 });
  }

  const { error } = await auth.supabase.rpc("mcp_whatsapp_link", {
    p_token: auth.token,
    p_task_id: body.task_id,
    p_phone: body.phone,
  });
  if (error) {
    return NextResponse.json({ error: safeApiError("whatsapp_link", error) }, { status: 400 });
  }
  return NextResponse.json({ ok: true });
}
