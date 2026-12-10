import { NextRequest, NextResponse } from "next/server";
import { authenticateApiRequest, isAuthError, safeApiError } from "@/lib/api-v1/auth";

const PRIORITIES = ["low", "medium", "high", "urgent"] as const;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

interface PatchBody {
  title?: unknown;
  description?: unknown;
  priority?: unknown;
  due_date?: unknown;
}

/**
 * PATCH /api/v1/tasks/[id] — update a task's title, description, priority
 * and/or due date. Fields left out stay as they are; at least one is required.
 * Body: { title?: string, description?: string, priority?: 'low'|'medium'|'high'|'urgent', due_date?: 'YYYY-MM-DD' }
 *
 * Validation here mirrors the RPC's so a bad request gets a precise 400
 * instead of the generic error the RPC path returns.
 */
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const { id: taskId } = await params;
  const auth = await authenticateApiRequest(request);
  if (isAuthError(auth)) return auth;

  if (!UUID.test(taskId)) {
    return NextResponse.json({ error: "Task id must be a UUID" }, { status: 400 });
  }

  let body: PatchBody;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "Body must be a JSON object" }, { status: 400 });
  }

  const allowed = new Set(["title", "description", "priority", "due_date"]);
  const unknown = Object.keys(body).filter((k) => !allowed.has(k));
  if (unknown.length > 0) {
    return NextResponse.json({ error: `Unknown field(s): ${unknown.join(", ")}` }, { status: 400 });
  }

  const { title, description, priority, due_date } = body;

  if (title !== undefined && (typeof title !== "string" || !title.trim() || title.length > 300)) {
    return NextResponse.json({ error: '"title" must be a non-empty string of 300 characters or fewer' }, { status: 400 });
  }
  if (description !== undefined && (typeof description !== "string" || description.length > 20000)) {
    return NextResponse.json({ error: '"description" must be a string of 20000 characters or fewer' }, { status: 400 });
  }
  if (priority !== undefined && !PRIORITIES.includes(priority as (typeof PRIORITIES)[number])) {
    return NextResponse.json({ error: '"priority" must be low, medium, high or urgent' }, { status: 400 });
  }
  if (due_date !== undefined && (typeof due_date !== "string" || !DATE.test(due_date))) {
    return NextResponse.json({ error: '"due_date" must be YYYY-MM-DD' }, { status: 400 });
  }
  if (title === undefined && description === undefined && priority === undefined && due_date === undefined) {
    return NextResponse.json({ error: "Send at least one of title, description, priority, due_date" }, { status: 400 });
  }

  const { error } = await auth.supabase.rpc("mcp_update_task", {
    p_token: auth.token,
    p_task_id: taskId,
    p_title: title as string | undefined,
    p_description: description as string | undefined,
    p_priority: priority as string | undefined,
    p_due_date: due_date as string | undefined,
  });
  if (error) {
    return NextResponse.json({ error: safeApiError("update_task", error) }, { status: 400 });
  }
  return NextResponse.json({ ok: true });
}
