import { describe, it, expect } from '@jest/globals';
import { updateColumnOrder } from '../board-repo';

function fakeClient(errorOn?: string) {
  const calls: Array<{ id: string; boardId: string; order: number }> = [];
  const client = {
    from: () => ({
      update: (values: { order_index: number }) => ({
        eq: (_c1: string, id: string) => ({
          eq: async (_c2: string, boardId: string) => {
            calls.push({ id, boardId, order: values.order_index });
            return { error: id === errorOn ? { message: 'denied' } : null };
          },
        }),
      }),
    }),
  };
  return { client, calls };
}

describe('updateColumnOrder', () => {
  it('saves each column with its position, scoped to the board', async () => {
    const { client, calls } = fakeClient();
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await updateColumnOrder(client as any, 'board-1', ['c', 'a', 'b']);
    expect(calls).toEqual([
      { id: 'c', boardId: 'board-1', order: 0 },
      { id: 'a', boardId: 'board-1', order: 1 },
      { id: 'b', boardId: 'board-1', order: 2 },
    ]);
  });

  it('throws when the database refuses an update', async () => {
    const { client } = fakeClient('a');
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await expect(updateColumnOrder(client as any, 'board-1', ['a', 'b'])).rejects.toEqual({ message: 'denied' });
  });
});
