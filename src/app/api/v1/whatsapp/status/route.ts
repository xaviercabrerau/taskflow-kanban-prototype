import { NextRequest, NextResponse } from "next/server";
import { authenticateApiRequest, isAuthError, safeApiError } from "@/lib/api-v1/auth";
import { PHONE } from "../phone";

/**
 * GET /api/v1/whatsapp/status?phone=593... — dice si el agente debe callarse
 * en ese chat: { paused, task } con la tarea abierta más reciente del
 * teléfono (o task: null). paused es true si una tarea suya está en la
 * columna con key "atencion_humana".
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  const auth = await authenticateApiRequest(request);
  if (isAuthError(auth)) return auth;

  const phone = request.nextUrl.searchParams.get("phone")?.trim() ?? "";
  if (!PHONE.test(phone)) {
    return NextResponse.json({ error: '"phone" must be 8 to 15 digits' }, { status: 400 });
  }

  const { data, error } = await auth.supabase.rpc("mcp_whatsapp_status", { p_token: auth.token, p_phone: phone });
  if (error) {
    return NextResponse.json({ error: safeApiError("whatsapp_status", error) }, { status: 400 });
  }
  const row = Array.isArray(data) && data.length > 0 ? data[0] : null;
  return NextResponse.json({
    paused: Boolean(row?.paused),
    task: row
      ? { id: row.task_id, external_ticket_id: row.external_ticket_id, column_key: row.column_key }
      : null,
  });
}
