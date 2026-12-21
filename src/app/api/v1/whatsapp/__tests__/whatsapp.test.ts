import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import { NextRequest, NextResponse } from 'next/server';

const rpc = jest.fn<(fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>>();

jest.mock('@/lib/api-v1/auth', () => ({
  authenticateApiRequest: jest.fn(async () => ({ token: 'tfmcp_test_token_123456', supabase: { rpc } })),
  isAuthError: (r: unknown) => r instanceof NextResponse,
  safeApiError: () => 'The request could not be completed. Check the parameters and try again.',
}));

import { GET as status } from '../status/route';
import { POST as link } from '../link/route';
import { GET as outbox } from '../outbox/route';
import { POST as mark } from '../outbox/[commentId]/route';

const TASK_ID = '11111111-2222-3333-4444-555555555555';
const COMMENT_ID = '99999999-2222-3333-4444-555555555555';

beforeEach(() => {
  rpc.mockReset();
  rpc.mockResolvedValue({ data: [], error: null });
});

describe('GET /api/v1/whatsapp/status', () => {
  it('reports paused when the task is in human attention', async () => {
    rpc.mockResolvedValue({
      data: [{ task_id: TASK_ID, external_ticket_id: '#00042', column_key: 'atencion_humana', paused: true }],
      error: null,
    });
    const res = await status(new NextRequest('http://localhost/api/v1/whatsapp/status?phone=593990805269'));
    expect(res.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith('mcp_whatsapp_status', { p_token: 'tfmcp_test_token_123456', p_phone: '593990805269' });
    expect(await res.json()).toEqual({
      paused: true,
      task: { id: TASK_ID, external_ticket_id: '#00042', column_key: 'atencion_humana' },
    });
  });

  it('is not paused when the phone has no open task', async () => {
    const res = await status(new NextRequest('http://localhost/api/v1/whatsapp/status?phone=593990805269'));
    expect(await res.json()).toEqual({ paused: false, task: null });
  });

  it('rejects a phone that is not digits', async () => {
    const res = await status(new NextRequest('http://localhost/api/v1/whatsapp/status?phone=%2B593%2099'));
    expect(res.status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe('POST /api/v1/whatsapp/link', () => {
  function post(body: unknown) {
    return link(new NextRequest('http://localhost/api/v1/whatsapp/link', { method: 'POST', body: JSON.stringify(body) }));
  }

  it('links the task to the phone', async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    const res = await post({ task_id: TASK_ID, phone: '593990805269' });
    expect(res.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith('mcp_whatsapp_link', {
      p_token: 'tfmcp_test_token_123456',
      p_task_id: TASK_ID,
      p_phone: '593990805269',
    });
  });

  it('validates task id and phone', async () => {
    expect((await post({ task_id: 'x', phone: '593990805269' })).status).toBe(400);
    expect((await post({ task_id: TASK_ID, phone: '099' })).status).toBe(400);
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe('outbox', () => {
  it('lists pending messages and drops empty ones', async () => {
    rpc.mockResolvedValue({
      data: [
        { comment_id: COMMENT_ID, task_id: TASK_ID, external_ticket_id: '#1', phone: '593990805269', message: 'Hola', created_at: 'x' },
        { comment_id: 'c2', task_id: TASK_ID, external_ticket_id: '#1', phone: '593990805269', message: '', created_at: 'x' },
      ],
      error: null,
    });
    const res = await outbox(new NextRequest('http://localhost/api/v1/whatsapp/outbox'));
    const json = (await res.json()) as { messages: unknown[] };
    expect(json.messages).toHaveLength(1);
  });

  function markReq(body?: string, id = COMMENT_ID) {
    const req = new NextRequest(`http://localhost/api/v1/whatsapp/outbox/${id}`, { method: 'POST', body });
    return mark(req, { params: Promise.resolve({ commentId: id }) });
  }

  it('marks a message as sent', async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    const res = await markReq();
    expect(res.status).toBe(200);
    expect(rpc).toHaveBeenCalledWith('mcp_whatsapp_mark', {
      p_token: 'tfmcp_test_token_123456',
      p_comment_id: COMMENT_ID,
      p_error: undefined,
    });
  });

  it('marks a message as failed with a reason', async () => {
    rpc.mockResolvedValue({ data: null, error: null });
    await markReq(JSON.stringify({ error: 'fuera de la ventana de 24 horas' }));
    expect(rpc).toHaveBeenCalledWith('mcp_whatsapp_mark', expect.objectContaining({ p_error: 'fuera de la ventana de 24 horas' }));
  });

  it('rejects a bad id', async () => {
    const res = await markReq(undefined, 'nope');
    expect(res.status).toBe(400);
  });
});
