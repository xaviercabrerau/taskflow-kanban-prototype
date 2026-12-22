"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useBoard } from "@/context/BoardContext";
import {
  parseTrelloExport,
  suggestMember,
  summarizeTrelloBoard,
  type TrelloBoard,
  type TrelloSummary,
} from "@/lib/import/trello";
import { findPreviousImport, importTrelloBoard, type TrelloImportResult } from "@/lib/supabase/trello-import-repo";
import AdminPanelShell from "./AdminPanelShell";

const MAX_FILE_MB = 100;
// PostgREST devuelve como máximo 1000 filas y el tablero no pagina.
const MAX_VISIBLE_TASKS = 1000;

const hintStyle = { color: "var(--muted)", fontSize: 13.5, margin: 0 } as const;
const checkStyle = { display: "flex", alignItems: "center", gap: 8, fontSize: 13.5 } as const;

export default function ImportTrelloPanel() {
  const { supabase, tenantId, isOwner, members, switchWorkspace } = useBoard();
  const router = useRouter();
  const [board, setBoard] = useState<TrelloBoard | null>(null);
  const [summary, setSummary] = useState<TrelloSummary | null>(null);
  const [name, setName] = useState("");
  const [includeArchived, setIncludeArchived] = useState(false);
  const [doneLists, setDoneLists] = useState<Set<string>>(new Set());
  // Solo lo que el usuario cambió a mano; el resto usa la sugerencia.
  const [memberChoices, setMemberChoices] = useState<Record<string, string>>({});
  const [previousImport, setPreviousImport] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<TrelloImportResult | null>(null);
  const importing = progress !== null;

  useEffect(() => {
    if (!importing) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [importing]);

  async function handleFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    setBoard(null);
    setSummary(null);
    setResult(null);
    setError(null);
    setPreviousImport(null);
    if (!file || !tenantId) return;
    if (file.size > MAX_FILE_MB * 1024 * 1024) {
      setError(`El archivo supera el límite de ${MAX_FILE_MB} MB.`);
      return;
    }
    try {
      const parsed = parseTrelloExport(await file.text());
      const parsedSummary = summarizeTrelloBoard(parsed);
      setPreviousImport(await findPreviousImport(supabase, tenantId, parsed));
      setName(parsed.name);
      setIncludeArchived(false);
      setDoneLists(new Set(parsedSummary.lists.filter((l) => l.suggestedDone).map((l) => l.id)));
      setMemberChoices({});
      setBoard(parsed);
      setSummary(parsedSummary);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo leer el archivo.");
    }
  }

  function memberUserId(m: TrelloSummary["members"][number]): string {
    return memberChoices[m.id] ?? suggestMember(m, members) ?? "";
  }

  function toggleDone(listId: string) {
    setDoneLists((prev) => {
      const next = new Set(prev);
      if (!next.delete(listId)) next.add(listId);
      return next;
    });
  }

  async function handleImport(e: React.FormEvent) {
    e.preventDefault();
    if (!board || !summary || !tenantId || !name.trim() || importing) return;
    setError(null);
    setProgress(0);
    try {
      const imported = await importTrelloBoard(
        supabase,
        board,
        name.trim(),
        {
          tenantId,
          includeArchived,
          doneListIds: doneLists,
          memberUserIds: Object.fromEntries(summary.members.map((m) => [m.id, memberUserId(m) || null])),
          timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        },
        setProgress
      );
      setResult(imported);
      setBoard(null);
      setSummary(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "No se pudo importar el tablero.");
    } finally {
      setProgress(null);
    }
  }

  function openImported() {
    if (!result) return;
    switchWorkspace({ boardId: result.boardId, workspaceId: result.workspaceId });
    router.push("/");
  }

  if (!isOwner) return null;

  const taskCount = summary ? summary.openCards + (includeArchived ? summary.archivedCards : 0) : 0;
  const secrets = summary?.cardsWithSecrets.filter((c) => includeArchived || !c.archived) ?? [];

  return (
    <AdminPanelShell embedded onClose={() => {}} title="Importar tablero de Trello">
      <p style={{ ...hintStyle, marginBottom: 14 }}>
        En Trello abre el tablero y elige ⋯ → Imprimir, exportar y compartir → Exportar como JSON. Se crea un área de
        trabajo nueva; tus tableros actuales no cambian.
      </p>
      <div className="field">
        <label htmlFor="trello-file">Archivo JSON de Trello</label>
        <input id="trello-file" type="file" accept=".json,application/json" onChange={handleFile} disabled={importing} />
      </div>

      {board && summary && (
        <form onSubmit={handleImport} style={{ display: "flex", flexDirection: "column", gap: 16, marginTop: 16 }}>
          {previousImport && (
            <p role="alert" className="field-error" style={{ margin: 0 }}>
              Este tablero ya se importó como «{previousImport}». Si continúas, se creará otra copia.
            </p>
          )}
          <div className="field">
            <label htmlFor="trello-name">Nombre en TaskFlow</label>
            <input id="trello-name" value={name} onChange={(e) => setName(e.target.value)} disabled={importing} required />
          </div>

          <fieldset disabled={importing} style={{ border: 0, padding: 0, margin: 0 }}>
            <legend style={{ fontWeight: 600, fontSize: 13.5, marginBottom: 6 }}>Columnas</legend>
            <p style={{ ...hintStyle, marginBottom: 8 }}>Marca las que significan que la tarea está terminada.</p>
            {summary.lists.map((l) => (
              <label key={l.id} style={{ ...checkStyle, padding: "3px 0" }}>
                <input type="checkbox" checked={doneLists.has(l.id)} onChange={() => toggleDone(l.id)} />
                {l.name} <span style={{ color: "var(--muted)" }}>({l.cardCount})</span>
              </label>
            ))}
          </fieldset>

          {summary.members.length > 0 && (
            <fieldset disabled={importing} style={{ border: 0, padding: 0, margin: 0 }}>
              <legend style={{ fontWeight: 600, fontSize: 13.5, marginBottom: 6 }}>Responsables</legend>
              {summary.members.map((m) => (
                <div key={m.id} className="field" style={{ marginBottom: 8 }}>
                  <label htmlFor={`trello-member-${m.id}`}>
                    {m.name} ({m.cardCount})
                  </label>
                  <select
                    id={`trello-member-${m.id}`}
                    value={memberUserId(m)}
                    onChange={(e) => setMemberChoices((prev) => ({ ...prev, [m.id]: e.target.value }))}
                  >
                    <option value="">Dejar solo el nombre</option>
                    {members.map((tm) => (
                      <option key={tm.userId} value={tm.userId}>
                        {tm.fullName || tm.email || tm.userId}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
            </fieldset>
          )}

          {summary.archivedCards > 0 && (
            <label style={checkStyle}>
              <input
                type="checkbox"
                checked={includeArchived}
                onChange={(e) => setIncludeArchived(e.target.checked)}
                disabled={importing}
              />
              Traer también las {summary.archivedCards} tarjetas archivadas, en una columna aparte
            </label>
          )}

          <ul style={{ ...hintStyle, paddingLeft: 18 }}>
            <li>Los adjuntos quedan como enlaces a Trello dentro de la descripción; los archivos no se copian.</li>
            <li>No se envían avisos por cada tarea ni se crean eventos en Google Calendar.</li>
            {summary.commentsMayBeTruncated && (
              <li>Trello solo exporta la actividad más reciente, así que pueden faltar comentarios antiguos.</li>
            )}
            {summary.hasCustomFields && <li>Los campos personalizados de Trello no se importan.</li>}
          </ul>

          {secrets.length > 0 && (
            <div role="alert" className="field-error">
              <p style={{ margin: 0 }}>
                {secrets.length} tarjeta(s) parecen tener contraseñas. Bórralas en Trello y vuelve a exportar antes de
                importar:
              </p>
              <ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>
                {secrets.slice(0, 10).map((c, i) => (
                  <li key={i}>{c.title}</li>
                ))}
                {secrets.length > 10 && <li>y {secrets.length - 10} más</li>}
              </ul>
            </div>
          )}
          {taskCount > MAX_VISIBLE_TASKS && (
            <p role="alert" className="field-error" style={{ margin: 0 }}>
              TaskFlow muestra hasta {MAX_VISIBLE_TASKS} tareas por tablero y este traería {taskCount}. Archiva o reparte
              tarjetas en Trello antes de importar.
            </p>
          )}

          <button
            type="submit"
            className="btn primary"
            style={{ alignSelf: "flex-start" }}
            disabled={importing || !name.trim() || taskCount > MAX_VISIBLE_TASKS}
          >
            {importing ? `Importando… ${progress}%` : `Importar ${taskCount} tareas`}
          </button>
        </form>
      )}

      {error && (
        <p role="alert" className="field-error" style={{ marginTop: 12 }}>
          {error}
        </p>
      )}
      {result && (
        <div aria-live="polite" style={{ marginTop: 16 }}>
          <p style={{ fontSize: 13.5 }}>
            Listo: {result.tasks} tareas, {result.checklists} checklists y {result.comments} comentarios importados.
          </p>
          <button type="button" className="btn primary" onClick={openImported}>
            Abrir tablero
          </button>
        </div>
      )}
    </AdminPanelShell>
  );
}
