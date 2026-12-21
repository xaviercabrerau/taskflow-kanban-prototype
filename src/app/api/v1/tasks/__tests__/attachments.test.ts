import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import { NextRequest, NextResponse } from 'next/server';

const rpc = jest.fn<(fn: string, args: Record<string, unknown>) => Promise<{ data: unknown; error: unknown }>>();
const upload = jest.fn<(path: string, file: unknown, opts: unknown) => Promise<{ error: unknown }>>();
const remove = jest.fn<(paths: string[]) => Promise<{ error: unknown }>>();

jest.mock('@/lib/api-v1/auth', () => ({
  authenticateApiRequest: jest.fn(async () => ({ token: 'tfmcp_test_token_123456', supabase: { rpc } })),
  isAuthError: (r: unknown) => r instanceof NextResponse,
  safeApiError: () => 'The request could not be completed. Check the parameters and try again.',
}));

jest.mock('@supabase/supabase-js', () => ({
  createClient: () => ({ storage: { from: () => ({ upload, remove }) } }),
}));

import { POST, safeFileName } from '../[id]/attachments/route';

const TASK_ID = '11111111-2222-3333-4444-555555555555';
const TENANT_ID = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';

function post(file: File | null, id = TASK_ID) {
  const form = new FormData();
  if (file) form.append('file', file);
  const req = new NextRequest(`http://localhost/api/v1/tasks/${id}/attachments`, { method: 'POST', body: form });
  return POST(req, { params: Promise.resolve({ id }) });
}

beforeEach(() => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key';
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://localhost:54321';
  rpc.mockReset();
  upload.mockReset();
  remove.mockReset();
  rpc.mockImplementation(async (fn) =>
    fn === 'mcp_attachment_prepare' ? { data: TENANT_ID, error: null } : { data: 'att-1', error: null }
  );
  upload.mockResolvedValue({ error: null });
  remove.mockResolvedValue({ error: null });
});

describe('POST /api/v1/tasks/[id]/attachments', () => {
  it('validates, uploads under the task folder and registers the file', async () => {
    const res = await post(new File(['%PDF-1.4'], 'Factura 001-002.pdf', { type: 'application/pdf' }));
    expect(res.status).toBe(201);
    expect(rpc.mock.calls[0][0]).toBe('mcp_attachment_prepare');
    const path = upload.mock.calls[0][0];
    expect(path.startsWith(`${TENANT_ID}/${TASK_ID}/`)).toBe(true);
    expect(path.endsWith('-Factura_001-002.pdf')).toBe(true);
    expect(rpc).toHaveBeenCalledWith('mcp_add_attachment', expect.objectContaining({
      p_task_id: TASK_ID,
      p_storage_path: path,
      p_mime_type: 'application/pdf',
      p_file_name: 'Factura_001-002.pdf',
    }));
    expect(await res.json()).toEqual({ attachmentId: 'att-1', fileName: 'Factura_001-002.pdf' });
  });

  it('does not upload when the token or task is rejected', async () => {
    rpc.mockResolvedValue({ data: null, error: { message: 'tarea no encontrada' } });
    const res = await post(new File(['x'], 'a.pdf', { type: 'application/pdf' }));
    expect(res.status).toBe(400);
    expect(upload).not.toHaveBeenCalled();
  });

  it('rejects types that a browser could render', async () => {
    const res = await post(new File(['<svg/>'], 'a.svg', { type: 'image/svg+xml' }));
    expect(res.status).toBe(415);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('rejects files over 4 MB', async () => {
    const big = new File([new Uint8Array(4 * 1024 * 1024 + 1)], 'big.pdf', { type: 'application/pdf' });
    const res = await post(big);
    expect(res.status).toBe(413);
    expect(upload).not.toHaveBeenCalled();
  });

  it('requires the file field', async () => {
    const res = await post(null);
    expect(res.status).toBe(400);
  });

  it('removes the stored object when registering fails', async () => {
    rpc.mockImplementation(async (fn) =>
      fn === 'mcp_attachment_prepare' ? { data: TENANT_ID, error: null } : { data: null, error: { message: 'x' } }
    );
    const res = await post(new File(['%PDF'], 'a.pdf', { type: 'application/pdf' }));
    expect(res.status).toBe(400);
    expect(remove).toHaveBeenCalledWith([upload.mock.calls[0][0]]);
  });

  it('answers 503 without uploading when the service key is missing', async () => {
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    const res = await post(new File(['%PDF'], 'a.pdf', { type: 'application/pdf' }));
    expect(res.status).toBe(503);
    expect(upload).not.toHaveBeenCalled();
  });
});

describe('safeFileName', () => {
  it('drops folders, accents and dots at the start', () => {
    expect(safeFileName('../../etc/passwd')).toBe('passwd');
    expect(safeFileName('Retención Año.pdf')).toBe('Retencion_Ano.pdf');
    expect(safeFileName('..pdf')).toBe('pdf');
    expect(safeFileName('')).toBe('archivo');
  });
});
