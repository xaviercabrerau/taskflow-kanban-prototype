// Lee el JSON que exporta Trello (menú del tablero → Imprimir, exportar y
// compartir → Exportar como JSON) y lo convierte en filas de TaskFlow. Es
// lógica pura: no toca la red ni la base, eso vive en trello-import-repo.ts.
import type { Priority } from "@/lib/types";

interface TrelloLabel {
  id: string;
  name?: string;
  color?: string | null;
}

interface TrelloCard {
  id: string;
  name?: string;
  desc?: string;
  idList: string;
  idMembers?: string[];
  labels?: TrelloLabel[];
  pos?: number;
  closed?: boolean;
  start?: string | null;
  due?: string | null;
  dueComplete?: boolean;
  shortUrl?: string;
  attachments?: { name?: string; url?: string }[];
  customFieldItems?: unknown[];
}

interface TrelloAction {
  type?: string;
  date?: string;
  data?: { text?: string; card?: { id?: string } };
  idMemberCreator?: string;
  memberCreator?: { fullName?: string; username?: string };
}

export interface TrelloBoard {
  name: string;
  shortUrl?: string;
  url?: string;
  lists: { id: string; name?: string; closed?: boolean; pos?: number }[];
  cards: TrelloCard[];
  members: { id: string; fullName?: string; username?: string }[];
  checklists: {
    id: string;
    idCard: string;
    name?: string;
    pos?: number;
    checkItems?: { name?: string; state?: string; pos?: number }[];
  }[];
  actions: TrelloAction[];
}

// Trello recorta el historial del export a las últimas 1000 acciones.
export const TRELLO_MAX_ACTIONS = 1000;
const MAX_TITLE = 300; // constraint tasks_title_length
const ARCHIVE_COLUMN = "Archivadas en Trello";
const COLUMN_COLORS = ["--low", "--medium", "--accent", "--high"];

const LABEL_COLORS: Record<string, { name: string; cssVar: string }> = {
  green: { name: "Verde", cssVar: "--accent" },
  yellow: { name: "Amarillo", cssVar: "--medium" },
  orange: { name: "Naranja", cssVar: "--high" },
  red: { name: "Rojo", cssVar: "--high" },
  purple: { name: "Morado", cssVar: "--low" },
  blue: { name: "Azul", cssVar: "--low" },
  sky: { name: "Celeste", cssVar: "--low" },
  lime: { name: "Lima", cssVar: "--accent" },
  pink: { name: "Rosado", cssVar: "--high" },
  black: { name: "Negro", cssVar: "--muted" },
};

function normalize(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toLowerCase();
}

// Postgres rechaza el carácter NUL en columnas de texto.
function clean(value: string | undefined | null): string {
  return (value ?? "").replaceAll("\u0000", "").trim();
}

function byPos(a: { pos?: number }, b: { pos?: number }): number {
  return (a.pos ?? 0) - (b.pos ?? 0);
}

export function parseTrelloExport(text: string): TrelloBoard {
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ""));
  } catch {
    throw new Error("El archivo no es un JSON válido. En Trello elige «Exportar como JSON», no CSV.");
  }
  const board = raw as Partial<TrelloBoard> | null;
  if (!board || typeof board !== "object" || !Array.isArray(board.lists) || !Array.isArray(board.cards)) {
    throw new Error("Este JSON no parece el export de un tablero de Trello: no tiene listas ni tarjetas.");
  }
  return {
    name: clean(board.name) || "Tablero de Trello",
    shortUrl: board.shortUrl,
    url: board.url,
    lists: [...board.lists].sort(byPos),
    cards: [...board.cards].sort(byPos),
    members: board.members ?? [],
    checklists: [...(board.checklists ?? [])].sort(byPos),
    actions: board.actions ?? [],
  };
}

function commentsOf(board: TrelloBoard): TrelloAction[] {
  return board.actions.filter(
    (a) => (a.type === "commentCard" || a.type === "copyCommentCard") && a.data?.card?.id && clean(a.data.text)
  );
}

// Una tarjeta abierta dentro de una lista archivada tampoco se ve en Trello.
function isArchived(card: TrelloCard, openLists: Set<string>): boolean {
  return Boolean(card.closed) || !openLists.has(card.idList);
}

function openListIds(board: TrelloBoard): Set<string> {
  return new Set(board.lists.filter((l) => !l.closed).map((l) => l.id));
}

const DONE_LIST = /^(done|hech[oa]s?|list[oa]s?|terminad[oa]s?|completad[oa]s?|finalizad[oa]s?|cerrad[oa]s?|entregad[oa]s?)\b/;
const SECRET = /\b(?:claves?|contrase(?:ñ|n)as?|password|pwd)\b[^\n:=]{0,40}[:=]\s*\S/i;

export interface TrelloSummary {
  lists: { id: string; name: string; cardCount: number; suggestedDone: boolean }[];
  members: { id: string; name: string; username: string; cardCount: number }[];
  openCards: number;
  archivedCards: number;
  comments: number;
  commentsMayBeTruncated: boolean;
  hasCustomFields: boolean;
  // Títulos de tarjetas cuyo texto parece contener una contraseña.
  cardsWithSecrets: { title: string; archived: boolean }[];
}

export function summarizeTrelloBoard(board: TrelloBoard): TrelloSummary {
  const open = openListIds(board);
  const openCards = board.cards.filter((c) => !isArchived(c, open));

  const textByCard = new Map<string, string[]>();
  const addText = (cardId: string, text: string | undefined) => {
    if (!text) return;
    const list = textByCard.get(cardId) ?? [];
    list.push(text);
    textByCard.set(cardId, list);
  };
  for (const cl of board.checklists) for (const item of cl.checkItems ?? []) addText(cl.idCard, item.name);
  const comments = commentsOf(board);
  for (const c of comments) addText(c.data!.card!.id!, c.data!.text);

  return {
    lists: board.lists
      .filter((l) => !l.closed)
      .map((l) => ({
        id: l.id,
        name: clean(l.name) || "Sin nombre",
        cardCount: openCards.filter((c) => c.idList === l.id).length,
        suggestedDone: DONE_LIST.test(normalize(l.name ?? "")),
      })),
    members: board.members
      .map((m) => ({
        id: m.id,
        name: clean(m.fullName) || m.username || "Sin nombre",
        username: m.username ?? "",
        cardCount: board.cards.filter((c) => c.idMembers?.includes(m.id)).length,
      }))
      .filter((m) => m.cardCount > 0),
    openCards: openCards.length,
    archivedCards: board.cards.length - openCards.length,
    comments: comments.length,
    commentsMayBeTruncated: board.actions.length >= TRELLO_MAX_ACTIONS,
    hasCustomFields: board.cards.some((c) => (c.customFieldItems?.length ?? 0) > 0),
    cardsWithSecrets: board.cards
      .filter((c) => [c.name, c.desc, ...(textByCard.get(c.id) ?? [])].some((t) => t && SECRET.test(t)))
      .map((c) => ({ title: clean(c.name) || "(sin título)", archived: isArchived(c, open) })),
  };
}

// Empareja a una persona de Trello con un miembro de TaskFlow por nombre, o
// por usuario = parte local del correo. Solo si hay una coincidencia única.
export function suggestMember(
  trello: { name: string; username: string },
  members: { userId: string; fullName: string | null; email: string | null }[]
): string | null {
  const matches = members.filter(
    (m) =>
      (m.fullName && normalize(m.fullName) === normalize(trello.name)) ||
      (trello.username && m.email && normalize(m.email.split("@")[0]) === normalize(trello.username))
  );
  return matches.length === 1 ? matches[0].userId : null;
}

// Trello guarda instantes UTC y TaskFlow días de calendario: un vencimiento a
// las 20:00 de Ecuador ya es "mañana" en UTC, por eso se convierte a la zona.
function toLocalDate(value: string | null | undefined, timeZone: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(date);
}

const PRIORITY_BY_LABEL: Record<string, Priority> = {
  urgente: "urgent",
  urgent: "urgent",
  alta: "high",
  high: "high",
  media: "medium",
  medium: "medium",
  baja: "low",
  low: "low",
};

function labelPriority(label: TrelloLabel): Priority | undefined {
  return PRIORITY_BY_LABEL[normalize(label.name ?? "").replace(/^prioridad\s+|\s+prioridad$/g, "")];
}

function cardPriority(labels: TrelloLabel[]): Priority {
  const found = labels.map(labelPriority);
  return (["urgent", "high", "medium", "low"] as const).find((p) => found.includes(p)) ?? "medium";
}

function labelName(label: TrelloLabel): string {
  const base = (label.color ?? "").split("_")[0];
  return clean(label.name) || LABEL_COLORS[base]?.name || "Sin nombre";
}

export interface ImportOptions {
  tenantId: string;
  boardId: string;
  includeArchived: boolean;
  doneListIds: Set<string>;
  memberUserIds: Record<string, string | null>; // id de Trello → usuario de TaskFlow
  existingTags: { id: string; name: string }[];
  timeZone: string;
  newId: () => string;
}

export function buildTrelloImport(board: TrelloBoard, options: ImportOptions) {
  const { tenantId, boardId, newId, timeZone } = options;
  const open = openListIds(board);
  const cards = board.cards.filter((c) => options.includeArchived || !isArchived(c, open));
  const memberName = new Map(board.members.map((m) => [m.id, clean(m.fullName) || m.username || "Sin nombre"]));

  const columnByList = new Map<string, string>();
  const columns = board.lists
    .filter((l) => !l.closed)
    .map((l, index) => {
      const id = newId();
      columnByList.set(l.id, id);
      const done = options.doneListIds.has(l.id);
      return {
        id,
        board_id: boardId,
        key: `trello_${l.id}`,
        label: clean(l.name) || "Sin nombre",
        color: done ? "--muted" : COLUMN_COLORS[index % COLUMN_COLORS.length],
        order_index: index,
        is_done_state: done,
      };
    });
  let archiveColumnId: string | null = null;
  if (cards.some((c) => isArchived(c, open))) {
    archiveColumnId = newId();
    columns.push({
      id: archiveColumnId,
      board_id: boardId,
      key: "trello_archivadas",
      label: ARCHIVE_COLUMN,
      color: "--muted",
      order_index: columns.length,
      is_done_state: true,
    });
  }

  const tagIdByName = new Map(options.existingTags.map((t) => [normalize(t.name), t.id]));
  const tags: { id: string; tenant_id: string; name: string; color: string }[] = [];
  const taskTags: { task_id: string; tag_id: string }[] = [];
  const taskIdByCard = new Map<string, string>();

  const tasks = cards.map((card, index) => {
    const id = newId();
    taskIdByCard.set(card.id, id);

    const labels = card.labels ?? [];
    const tagIds = new Set<string>();
    for (const label of labels) {
      const name = labelName(label);
      let tagId = tagIdByName.get(normalize(name));
      if (!tagId) {
        tagId = newId();
        tagIdByName.set(normalize(name), tagId);
        const base = (label.color ?? "").split("_")[0];
        tags.push({ id: tagId, tenant_id: tenantId, name, color: LABEL_COLORS[base]?.cssVar ?? "--muted" });
      }
      tagIds.add(tagId);
    }
    for (const tagId of tagIds) taskTags.push({ task_id: id, tag_id: tagId });

    // La tarjeta muestra una sola etiqueta: mejor una que no repita la prioridad.
    const cardLabel = labels.find((l) => !labelPriority(l)) ?? labels[0];

    const fullTitle = clean(card.name) || "(sin título)";
    const chars = Array.from(fullTitle);
    const title = chars.length > MAX_TITLE ? `${chars.slice(0, MAX_TITLE - 1).join("")}…` : fullTitle;

    // TaskFlow admite un responsable: se prefiere el primero que tenga cuenta.
    const memberIds = card.idMembers ?? [];
    const mainMember = memberIds.find((m) => options.memberUserIds[m]) ?? memberIds[0];

    const extra: string[] = [];
    if (title !== fullTitle) extra.push(`Título completo: ${fullTitle}`);
    if (memberIds.length > 1) {
      extra.push(`Miembros en Trello: ${memberIds.map((m) => memberName.get(m) ?? "Sin nombre").join(", ")}`);
    }
    const attachments = (card.attachments ?? []).filter((a) => a.url);
    if (attachments.length > 0) {
      extra.push(
        ["Adjuntos en Trello:", ...attachments.map((a) => `- ${clean(a.name) || "Archivo"}: ${clean(a.url)}`)].join("\n")
      );
    }
    if (card.due && card.dueComplete) extra.push("Vencimiento marcado como cumplido en Trello.");
    if (card.shortUrl) extra.push(`Tarjeta original: ${card.shortUrl}`);

    return {
      id,
      tenant_id: tenantId,
      board_id: boardId,
      column_id: isArchived(card, open) ? archiveColumnId! : columnByList.get(card.idList)!,
      title,
      description: [clean(card.desc), ...extra].filter(Boolean).join("\n\n") || null,
      priority: cardPriority(labels),
      assignee_name: mainMember ? (memberName.get(mainMember) ?? null) : null,
      assignee_user_id: mainMember ? (options.memberUserIds[mainMember] ?? null) : null,
      tag: cardLabel ? labelName(cardLabel) : null,
      start_date: toLocalDate(card.start, timeZone),
      due_date: toLocalDate(card.due, timeZone),
      position: index + 1,
      // El trigger de Google Calendar ignora los inserts con esta marca: ver
      // la migración 20261222200000_importar_trello_sin_calendario.sql.
      custom_fields: { trello_card_id: card.id },
    };
  });

  const checklists: { id: string; task_id: string; title: string; order_index: number }[] = [];
  const checklistItems: { checklist_id: string; label: string; is_done: boolean; order_index: number }[] = [];
  const checklistCount = new Map<string, number>();
  for (const cl of board.checklists) {
    const taskId = taskIdByCard.get(cl.idCard);
    if (!taskId) continue;
    const order = checklistCount.get(taskId) ?? 0;
    checklistCount.set(taskId, order + 1);
    const id = newId();
    checklists.push({ id, task_id: taskId, title: clean(cl.name) || "Checklist", order_index: order });
    [...(cl.checkItems ?? [])].sort(byPos).forEach((item, i) => {
      checklistItems.push({
        checklist_id: id,
        label: clean(item.name) || "(sin texto)",
        is_done: item.state === "complete",
        order_index: i,
      });
    });
  }

  const comments = commentsOf(board).flatMap((action) => {
    const taskId = taskIdByCard.get(action.data!.card!.id!);
    if (!taskId) return [];
    const author =
      clean(action.memberCreator?.fullName) ||
      action.memberCreator?.username ||
      memberName.get(action.idMemberCreator ?? "") ||
      "Alguien";
    const date = new Date(action.date ?? "");
    return [
      {
        task_id: taskId,
        author_id: options.memberUserIds[action.idMemberCreator ?? ""] ?? null,
        // El prefijo deja claro el origen y además evita que un texto que
        // empiece con "@cliente" se confunda con una respuesta por WhatsApp.
        body: `${author} en Trello:\n${clean(action.data!.text)}`,
        created_at: (isNaN(date.getTime()) ? new Date() : date).toISOString(),
      },
    ];
  });

  return { columns, tags, tasks, taskTags, checklists, checklistItems, comments };
}

export type TrelloImportRows = ReturnType<typeof buildTrelloImport>;
