import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import { NextRequest, NextResponse } from 'next/server';

const rpc = jest.fn<(fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>>();

jest.mock('@/lib/api-v1/auth', () => ({
  authenticateApiRequest: jest.fn(async () => ({ token: 'tfmcp_test_token_123456', supabase: { rpc } })),
  isAuthError: (r: unknown) => r instanceof NextResponse,
  safeApiError: () => 'The request could not be completed. Check the parameters and try again.',
}));

import { GET } from '../route';
import { PATCH } from '../[id]/route';

const TASK_ID = '11111111-2222-3333-4444-555555555555';

function patch(body: unknown, id = TASK_ID) {
  const req = new NextRequest(`http://localhost/api/v1/tasks/${id}`, {
    method: 'PATCH',
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
  return PATCH(req, { params: Promise.resolve({ id }) });
}

beforeEach(() => {
  rpc.mockReset();
  rpc.mockResolvedValue({ data: [], error: null });
});

describe('GET /api/v1/tasks?external_ticket_id=', () => {
  it('uses the lookup RPC with the trimmed id', async () => {
    rpc.mockResolvedValue({ data: [{ id: TASK_ID, external_ticket_id: '#00042' }], error: null });
    const res = await GET(new NextRequest('http://localhost/api/v1/tasks?external_ticket_id=%20%2300042%20'));
    expect(res.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith('mcp_find_tasks_by_external_id', {
      p_token: 'tfmcp_test_token_123456',
      p_external_ticket_id: '#00042',
    });
    expect(await res.json()).toEqual({ tasks: [{ id: TASK_ID, external_ticket_id: '#00042' }] });
  });

  it('rejects an empty id without calling the database', async () => {
    const res = await GET(new NextRequest('http://localhost/api/v1/tasks?external_ticket_id=%20'));
    expect(res.status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('without the parameter still lists all tasks', async () => {
    await GET(new NextRequest('http://localhost/api/v1/tasks'));
    expect(rpc).toHaveBeenCalledWith('mcp_list_tasks', { p_token: 'tfmcp_test_token_123456' });
  });
});

describe('PATCH /api/v1/tasks/[id]', () => {
  it('passes only the fields sent', async () => {
    const res = await patch({ priority: 'urgent', description: 'Resumen del caso' });
    expect(res.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith('mcp_update_task', {
      p_token: 'tfmcp_test_token_123456',
      p_task_id: TASK_ID,
      p_title: undefined,
      p_description: 'Resumen del caso',
      p_priority: 'urgent',
      p_due_date: undefined,
    });
  });

  it.each([
    ['empty body', {}],
    ['unknown field', { status: 'done' }],
    ['bad priority', { priority: 'critical' }],
    ['bad date', { due_date: '20/12/2026' }],
    ['blank title', { title: '   ' }],
    ['array body', []],
  ])('rejects %s with 400 and no RPC call', async (_name, body) => {
    const res = await patch(body);
    expect(res.status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('rejects a non-UUID id', async () => {
    const res = await patch({ priority: 'low' }, 'not-a-uuid');
    expect(res.status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('maps an RPC error to a generic 400', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'tarea no encontrada' } });
    const res = await patch({ priority: 'low' });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({
      error: 'The request could not be completed. Check the parameters and try again.',
    });
  });
});
