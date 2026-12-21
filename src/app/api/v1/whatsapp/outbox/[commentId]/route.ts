import { NextRequest, NextResponse } from "next/server";
import { authenticateApiRequest, isAuthError, safeApiError } from "@/lib/api-v1/auth";
import { UUID } from "../../phone";

/**
 * POST /api/v1/whatsapp/outbox/[commentId] — marca un comentario "@cliente"
 * como enviado ({}), o como fallido ({ error: "motivo" }) para no reintentarlo.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ commentId: string }> }
): Promise<NextResponse> {
  const { commentId } = await params;
  const auth = await authenticateApiRequest(request);
  if (isAuthError(auth)) return auth;

  if (!UUID.test(commentId)) {
    return NextResponse.json({ error: "Comment id must be a UUID" }, { status: 400 });
  }

  let body: { error?: unknown } = {};
  const text = await request.text();
  if (text.trim()) {
    try {
      body = JSON.parse(text);
    } catch {
      return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
    }
  }
  if (body.error !== undefined && (typeof body.error !== "string" || !body.error.trim())) {
    return NextResponse.json({ error: '"error" must be a non-empty string' }, { status: 400 });
  }

  const { error } = await auth.supabase.rpc("mcp_whatsapp_mark", {
    p_token: auth.token,
    p_comment_id: commentId,
    p_error: (body.error as string | undefined) ?? undefined,
  });
  if (error) {
    return NextResponse.json({ error: safeApiError("whatsapp_mark", error) }, { status: 400 });
  }
  return NextResponse.json({ ok: true });
}
