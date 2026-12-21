import { NextRequest, NextResponse } from "next/server";
import { authenticateApiRequest, isAuthError, safeApiError } from "@/lib/api-v1/auth";

/**
 * GET /api/v1/whatsapp/outbox — comentarios "@cliente ..." de los últimos 7
 * días, aún sin enviar, en tareas con teléfono de WhatsApp. El texto viene
 * sin el prefijo "@cliente". Máximo 50, del más antiguo al más nuevo.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  const auth = await authenticateApiRequest(request);
  if (isAuthError(auth)) return auth;

  const { data, error } = await auth.supabase.rpc("mcp_whatsapp_outbox", { p_token: auth.token });
  if (error) {
    return NextResponse.json({ error: safeApiError("whatsapp_outbox", error) }, { status: 400 });
  }
  const messages = (Array.isArray(data) ? data : []).filter((m) => typeof m.message === "string" && m.message.length > 0);
  return NextResponse.json({ messages });
}
