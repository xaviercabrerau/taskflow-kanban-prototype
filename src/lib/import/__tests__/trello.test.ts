import { describe, it, expect } from '@jest/globals';
import {
  buildTrelloImport,
  parseTrelloExport,
  suggestMember,
  summarizeTrelloBoard,
  type ImportOptions,
} from '../trello';

const EXPORT = {
  name: 'Clientes',
  shortUrl: 'https://trello.com/b/abc',
  lists: [
    { id: 'l2', name: 'Hecho', pos: 2 },
    { id: 'l1', name: 'Por hacer', pos: 1 },
    { id: 'l3', name: 'Vieja', pos: 3, closed: true },
  ],
  members: [
    { id: 'm1', fullName: 'María Pérez', username: 'mperez' },
    { id: 'm2', fullName: 'Luis Vera', username: 'lvera' },
  ],
  cards: [
    {
      id: 'c2', name: 'Segunda', idList: 'l1', pos: 20, idMembers: ['m1', 'm2'],
      labels: [{ id: 'x', name: 'Prioridad Alta', color: 'red' }, { id: 'y', name: '', color: 'green_dark' }],
      due: '2026-12-29T01:00:00.000Z', dueComplete: true, start: null,
      desc: 'Detalle', shortUrl: 'https://trello.com/c/2',
      attachments: [{ name: 'ruc.pdf', url: 'https://trello.com/f/ruc.pdf' }],
    },
    { id: 'c1', name: 'Primera', idList: 'l1', pos: 10, idMembers: [], desc: 'Clave SRI: abc123' },
    { id: 'c3', name: 'x'.repeat(400), idList: 'l2', pos: 5 },
    { id: 'c4', name: 'Archivada', idList: 'l1', pos: 1, closed: true },
    { id: 'c5', name: 'En lista archivada', idList: 'l3', pos: 1 },
  ],
  checklists: [
    { id: 'k1', idCard: 'c2', name: 'Pasos', pos: 1, checkItems: [
      { name: 'dos', state: 'incomplete', pos: 2 }, { name: 'uno', state: 'complete', pos: 1 },
    ] },
    { id: 'k2', idCard: 'c4', name: 'No va', pos: 1, checkItems: [] },
  ],
  actions: [
    { type: 'commentCard', date: '2026-11-01T10:00:00.000Z', idMemberCreator: 'm1',
      memberCreator: { fullName: 'María Pérez' }, data: { text: '@cliente hola', card: { id: 'c2' } } },
    { type: 'updateCard', data: { card: { id: 'c2' } } },
    { type: 'commentCard', date: '2026-11-01T10:00:00.000Z', data: { text: 'huérfano', card: { id: 'borrada' } } },
  ],
};

function build(overrides: Partial<ImportOptions> = {}) {
  let n = 0;
  return buildTrelloImport(parseTrelloExport(JSON.stringify(EXPORT)), {
    tenantId: 'org', boardId: 'board', includeArchived: false, doneListIds: new Set(['l2']),
    memberUserIds: { m1: null, m2: 'user-luis' }, existingTags: [{ id: 'tag-verde', name: 'verde' }],
    timeZone: 'America/Guayaquil', newId: () => `id${++n}`, ...overrides,
  });
}

describe('parseTrelloExport', () => {
  it('rechaza archivos que no son un export de Trello', () => {
    expect(() => parseTrelloExport('a,b,c')).toThrow('no es un JSON válido');
    expect(() => parseTrelloExport('{"foo":1}')).toThrow('no parece el export');
    expect(() => parseTrelloExport('null')).toThrow('no parece el export');
  });

  it('acepta un export sin secciones opcionales', () => {
    const board = parseTrelloExport('\uFEFF{"name":"X","lists":[],"cards":[]}');
    expect(board.members).toEqual([]);
    expect(summarizeTrelloBoard(board).openCards).toBe(0);
  });
});

describe('summarizeTrelloBoard', () => {
  it('cuenta tarjetas, sugiere columnas finales y detecta contraseñas', () => {
    const s = summarizeTrelloBoard(parseTrelloExport(JSON.stringify(EXPORT)));
    expect(s.lists.map((l) => [l.name, l.cardCount, l.suggestedDone])).toEqual([
      ['Por hacer', 2, false],
      ['Hecho', 1, true],
    ]);
    expect(s.openCards).toBe(3);
    expect(s.archivedCards).toBe(2);
    expect(s.cardsWithSecrets).toEqual([{ title: 'Primera', archived: false }]);
    expect(s.commentsMayBeTruncated).toBe(false);
  });
});

describe('suggestMember', () => {
  const members = [
    { userId: 'u1', fullName: 'Maria Perez', email: 'a@x.ec' },
    { userId: 'u2', fullName: null, email: 'lvera@x.ec' },
    { userId: 'u3', fullName: 'Ana', email: null },
    { userId: 'u4', fullName: 'Ana', email: null },
  ];
  it('empareja por nombre o usuario solo si es único', () => {
    expect(suggestMember({ name: 'María Pérez', username: '' }, members)).toBe('u1');
    expect(suggestMember({ name: 'Luis', username: 'lvera' }, members)).toBe('u2');
    expect(suggestMember({ name: 'Ana', username: '' }, members)).toBeNull();
  });
});

describe('buildTrelloImport', () => {
  it('mantiene el orden de Trello y omite lo archivado', () => {
    const rows = build();
    expect(rows.columns.map((c) => [c.label, c.is_done_state])).toEqual([['Por hacer', false], ['Hecho', true]]);
    expect(rows.tasks.map((t) => t.title.slice(0, 8))).toEqual(['xxxxxxxx', 'Primera', 'Segunda']);
    expect(rows.checklists).toHaveLength(1);
    expect(rows.checklistItems.map((i) => [i.label, i.is_done])).toEqual([['uno', true], ['dos', false]]);
  });

  it('traduce fechas, prioridad, etiquetas, responsable y descripción', () => {
    const rows = build();
    const task = rows.tasks.find((t) => t.title === 'Segunda')!;
    expect(task.due_date).toBe('2026-12-28'); // 20:00 del 28 en Guayaquil
    expect(task.start_date).toBeNull();
    expect(task.priority).toBe('high');
    expect(task.tag).toBe('Verde'); // la otra etiqueta ya se ve como prioridad
    expect(task.assignee_user_id).toBe('user-luis');
    expect(task.assignee_name).toBe('Luis Vera');
    expect(task.custom_fields).toEqual({ trello_card_id: 'c2' });
    for (const text of ['Detalle', 'María Pérez, Luis Vera', '- ruc.pdf: https://trello.com/f/ruc.pdf', 'https://trello.com/c/2']) {
      expect(task.description).toContain(text);
    }
    expect(rows.tags.map((t) => t.name)).toEqual(['Prioridad Alta']); // "Verde" ya existía
    expect(rows.taskTags.map((t) => t.tag_id)).toContain('tag-verde');
  });

  it('recorta títulos largos sin perder el texto', () => {
    const task = build().tasks[0];
    expect(task.title).toHaveLength(300);
    expect(task.description).toContain('x'.repeat(400));
  });

  it('un comentario importado nunca empieza con @cliente', () => {
    const { comments } = build();
    expect(comments).toHaveLength(1);
    expect(comments[0].body).toBe('María Pérez en Trello:\n@cliente hola');
    expect(comments[0].created_at).toBe('2026-11-01T10:00:00.000Z');
  });

  it('pone lo archivado en su propia columna final si se pide', () => {
    const rows = build({ includeArchived: true });
    const archive = rows.columns.at(-1)!;
    expect(archive.is_done_state).toBe(true);
    expect(rows.tasks.filter((t) => t.column_id === archive.id).map((t) => t.title).sort()).toEqual([
      'Archivada',
      'En lista archivada',
    ]);
  });
});
