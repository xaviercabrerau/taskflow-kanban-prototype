import { randomUUID } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import { NextRequest, NextResponse } from "next/server";
import { authenticateApiRequest, isAuthError, safeApiError } from "@/lib/api-v1/auth";

const BUCKET = "task-attachments";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Vercel corta el cuerpo de una función en 4,5 MB; se deja margen para el
// resto del multipart. Un archivo más grande se revisa en el WhatsApp de la firma.
export const MAX_BYTES = 4 * 1024 * 1024;

// Por la API solo entran documentos y fotos. Sin HTML, SVG ni ejecutables.
const ALLOWED_MIME_TYPES = new Set([
  "application/pdf",
  "image/png",
  "image/jpeg",
  "image/webp",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-excel",
  "application/msword",
]);

/** Deja solo letras, números, punto, guion y guion bajo; nunca barras ni "..". */
export function safeFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  const cleaned = base
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9._-]+/g, "_")
    .replace(/\.{2,}/g, ".")
    .replace(/^[._]+/, "")
    .slice(-120);
  return cleaned || "archivo";
}

function getServiceStorage() {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key) return null;
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  }).storage.from(BUCKET);
}

/**
 * POST /api/v1/tasks/[id]/attachments — adjunta un archivo a una tarea.
 * Cuerpo multipart/form-data con el campo "file" (máx. 4 MB; PDF, imagen,
 * Word o Excel). Mismo token y permisos que los comentarios (tasks:write y
 * task.update en el board). Responde 201 { attachmentId, fileName }.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
): Promise<NextResponse> {
  const { id: taskId } = await params;
  const auth = await authenticateApiRequest(request);
  if (isAuthError(auth)) return auth;

  if (!UUID.test(taskId)) {
    return NextResponse.json({ error: "Task id must be a UUID" }, { status: 400 });
  }

  const declaredLength = Number(request.headers.get("content-length") ?? "0");
  if (declaredLength > MAX_BYTES + 64 * 1024) {
    return NextResponse.json({ error: "File too large (max 4 MB)" }, { status: 413 });
  }

  let file: File | null = null;
  try {
    const form = await request.formData();
    const value = form.get("file");
    if (value && typeof value !== "string") file = value as File;
  } catch {
    return NextResponse.json({ error: 'Send multipart/form-data with a "file" field' }, { status: 400 });
  }
  if (!file) {
    return NextResponse.json({ error: 'The "file" field is required' }, { status: 400 });
  }
  if (file.size === 0) {
    return NextResponse.json({ error: "The file is empty" }, { status: 400 });
  }
  if (file.size > MAX_BYTES) {
    return NextResponse.json({ error: "File too large (max 4 MB)" }, { status: 413 });
  }
  const mimeType = (file.type || "").split(";")[0].trim().toLowerCase();
  if (!ALLOWED_MIME_TYPES.has(mimeType)) {
    return NextResponse.json({ error: "File type not allowed" }, { status: 415 });
  }

  // 1) Validar token, tarea y permiso antes de tocar Storage.
  const { data: tenantId, error: prepError } = await auth.supabase.rpc("mcp_attachment_prepare", {
    p_token: auth.token,
    p_task_id: taskId,
  });
  if (prepError || typeof tenantId !== "string") {
    return NextResponse.json(
      { error: safeApiError("attachment_prepare", prepError ?? { message: "no tenant" }) },
      { status: 400 }
    );
  }

  const storage = getServiceStorage();
  if (!storage) {
    console.error("[api/v1:attachments] SUPABASE_SERVICE_ROLE_KEY is not set");
    return NextResponse.json({ error: "Attachments are not available right now." }, { status: 503 });
  }

  // 2) Subir con un prefijo único para no pisar otro archivo con el mismo nombre.
  const fileName = safeFileName(file.name || "archivo");
  const storagePath = `${tenantId}/${taskId}/${randomUUID().slice(0, 8)}-${fileName}`;
  const { error: uploadError } = await storage.upload(storagePath, file, {
    contentType: mimeType,
    upsert: false,
  });
  if (uploadError) {
    console.error("[api/v1:attachments] upload failed", uploadError.message);
    return NextResponse.json({ error: "The file could not be stored." }, { status: 502 });
  }

  // 3) Registrar la fila; si falla, borrar el objeto para no dejar huérfanos.
  const { data: attachmentId, error: addError } = await auth.supabase.rpc("mcp_add_attachment", {
    p_token: auth.token,
    p_task_id: taskId,
    p_file_name: fileName,
    p_storage_path: storagePath,
    p_size_bytes: file.size,
    p_mime_type: mimeType,
  });
  if (addError) {
    try {
      await storage.remove([storagePath]);
    } catch (cleanupError) {
      console.error("[api/v1:attachments] cleanup failed", cleanupError);
    }
    return NextResponse.json({ error: safeApiError("add_attachment", addError) }, { status: 400 });
  }

  return NextResponse.json({ attachmentId, fileName }, { status: 201 });
}
