import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "./database.types";
import { buildTrelloImport, type ImportOptions, type TrelloBoard } from "@/lib/import/trello";
import { fetchOrgTags } from "./tags-repo";

type TypedClient = SupabaseClient<Database>;

const BATCH = 200;

function sourceMark(board: TrelloBoard): string | null {
  const url = board.shortUrl ?? board.url;
  return url ? `Importado de Trello: ${url}` : null;
}

// Nombre del tablero ya creado desde este mismo tablero de Trello, si existe.
export async function findPreviousImport(
  supabase: TypedClient,
  tenantId: string,
  board: TrelloBoard
): Promise<string | null> {
  const mark = sourceMark(board);
  if (!mark) return null;
  const { data, error } = await supabase
    .from("boards")
    .select("name")
    .eq("tenant_id", tenantId)
    .eq("description", mark)
    .limit(1);
  if (error) throw error;
  return data?.[0]?.name ?? null;
}

async function insertInBatches<T>(
  rows: T[],
  insert: (batch: T[]) => PromiseLike<{ error: { message: string } | null }>,
  onInserted: (count: number) => void
): Promise<void> {
  for (let i = 0; i < rows.length; i += BATCH) {
    const batch = rows.slice(i, i + BATCH);
    const { error } = await insert(batch);
    if (error) throw new Error(error.message);
    onInserted(batch.length);
  }
}

export interface TrelloImportResult {
  workspaceId: string;
  boardId: string;
  tasks: number;
  comments: number;
  checklists: number;
}

// Crea un área de trabajo nueva con su tablero y carga todo dentro, así nunca
// se tocan los tableros existentes ni se disparan sus automatizaciones. Se
// escribe desde el navegador (RLS exige ser propietario) porque los exports de
// Trello suelen superar el límite de cuerpo de las funciones de Vercel. Si algo
// falla a medias se borra lo creado.
export async function importTrelloBoard(
  supabase: TypedClient,
  board: TrelloBoard,
  name: string,
  options: Omit<ImportOptions, "boardId" | "existingTags" | "newId">,
  onProgress: (percent: number) => void
): Promise<TrelloImportResult> {
  const { tenantId } = options;
  const workspaceId = crypto.randomUUID();
  const boardId = crypto.randomUUID();
  const existingTags = await fetchOrgTags(supabase, tenantId);
  const rows = buildTrelloImport(board, { ...options, boardId, existingTags, newId: () => crypto.randomUUID() });

  const total = Object.values(rows).reduce((sum, list) => sum + list.length, 0);
  let inserted = 0;
  const count = (n: number) => {
    inserted += n;
    onProgress(Math.round((inserted / total) * 100));
  };

  try {
    const { error: workspaceError } = await supabase
      .from("workspaces")
      .insert({ id: workspaceId, tenant_id: tenantId, name, icon: "📋", color: "--accent" });
    if (workspaceError) throw new Error(workspaceError.message);
    const { error: boardError } = await supabase
      .from("boards")
      .insert({ id: boardId, tenant_id: tenantId, workspace_id: workspaceId, name, description: sourceMark(board) });
    if (boardError) throw new Error(boardError.message);

    await insertInBatches(rows.columns, (b) => supabase.from("board_columns").insert(b), count);
    await insertInBatches(rows.tasks, (b) => supabase.from("tasks").insert(b), count);
    await insertInBatches(rows.tags, (b) => supabase.from("tags").insert(b), count);
    await insertInBatches(rows.taskTags, (b) => supabase.from("task_tags").insert(b), count);
    await insertInBatches(rows.checklists, (b) => supabase.from("checklists").insert(b), count);
    await insertInBatches(rows.checklistItems, (b) => supabase.from("checklist_items").insert(b), count);
    await insertInBatches(rows.comments, (b) => supabase.from("comments").insert(b), count);
  } catch (err) {
    const reason = err instanceof Error ? err.message : "error desconocido";
    if (await undoImport(supabase, workspaceId, boardId, rows.tags.map((t) => t.id))) {
      throw new Error(`No se importó nada: ${reason}`);
    }
    throw new Error(
      `La importación falló a medias (${reason}) y no se pudo deshacer. Revisa el área de trabajo "${name}" antes de reintentar.`
    );
  }

  return {
    workspaceId,
    boardId,
    tasks: rows.tasks.length,
    comments: rows.comments.length,
    checklists: rows.checklists.length,
  };
}

// Las tareas van primero: tasks.column_id es ON DELETE RESTRICT y frenaría el
// borrado en cascada de las columnas.
async function undoImport(
  supabase: TypedClient,
  workspaceId: string,
  boardId: string,
  tagIds: string[]
): Promise<boolean> {
  try {
    const tasks = await supabase.from("tasks").delete().eq("board_id", boardId);
    if (tasks.error) return false;
    const workspace = await supabase.from("workspaces").delete().eq("id", workspaceId);
    if (workspace.error) return false;
    for (let i = 0; i < tagIds.length; i += BATCH) {
      const { error } = await supabase.from("tags").delete().in("id", tagIds.slice(i, i + BATCH));
      if (error) return false;
    }
    return true;
  } catch {
    return false;
  }
}
