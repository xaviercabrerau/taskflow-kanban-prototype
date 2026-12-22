"use client";

import { useEffect, useState } from "react";
import { useBoard } from "@/context/BoardContext";
import { fetchTaskDescription, updateTaskDescription } from "@/lib/supabase/board-repo";

interface TaskDescriptionSectionProps {
  taskId: string;
}

const URL_RE = /(https?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]])/g;

// split() con grupo de captura deja las URLs en las posiciones impares.
function withLinks(text: string) {
  return text.split(URL_RE).map((part, i) =>
    i % 2 === 1 ? (
      <a key={i} href={part} target="_blank" rel="noopener noreferrer" style={{ color: "var(--accent)" }}>
        {part}
      </a>
    ) : (
      part
    )
  );
}

export default function TaskDescriptionSection({ taskId }: TaskDescriptionSectionProps) {
  const { supabase, can } = useBoard();
  const [description, setDescription] = useState<string | null>(null);
  const [draft, setDraft] = useState<string | null>(null); // null = modo lectura
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetchTaskDescription(supabase, taskId)
      .then((value) => {
        if (!cancelled) setDescription(value);
      })
      .catch((err) => {
        console.error("No se pudo cargar la descripción:", err);
        if (!cancelled) setError("No se pudo cargar la descripción.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [supabase, taskId]);

  async function handleSave() {
    if (draft === null || saving) return;
    setSaving(true);
    setError(null);
    try {
      const value = draft.trim() || null;
      await updateTaskDescription(supabase, taskId, value);
      setDescription(value);
      setDraft(null);
    } catch (err) {
      console.error("No se pudo guardar la descripción:", err);
      setError("No se pudo guardar la descripción.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="field task-section">
      <label htmlFor={draft !== null ? "task-description" : undefined}>Descripción</label>
      {error && (
        <p role="alert" className="field-error">
          {error}
        </p>
      )}
      {loading ? (
        <p>Cargando descripción…</p>
      ) : draft !== null ? (
        <>
          <textarea
            id="task-description"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            rows={8}
            disabled={saving}
          />
          <div style={{ display: "flex", gap: 8, marginTop: 8 }}>
            <button type="button" className="btn" onClick={handleSave} disabled={saving}>
              {saving ? "Guardando…" : "Guardar descripción"}
            </button>
            <button type="button" className="btn" onClick={() => setDraft(null)} disabled={saving}>
              Cancelar
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="comment-body" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
            {description ? withLinks(description) : "Sin descripción todavía."}
          </p>
          {can("task.update") && !error && (
            <button type="button" className="btn" onClick={() => setDraft(description ?? "")}>
              {description ? "Editar descripción" : "Agregar descripción"}
            </button>
          )}
        </>
      )}
    </div>
  );
}
