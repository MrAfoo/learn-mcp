import { afterEach, expect, test, vi } from 'vitest';
import { fetchClientMetadataResource } from '../src/cimd-fetch';

afterEach(() => vi.unstubAllGlobals());

test.each([
  'http://claude.ai/metadata',
  'https://127.0.0.1/metadata',
  'https://10.0.0.1/metadata',
  'https://[::1]/metadata',
  'https://claude.ai.attacker.example/metadata',
])('CIMD refuses unsafe or untrusted URL %s before fetch', async (url) => {
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  await expect(fetchClientMetadataResource(url)).rejects.toThrow();
  expect(fetchMock).not.toHaveBeenCalled();
});

test('CIMD refuses a Workers manual 302 without following it', async () => {
  const fetchMock = vi.fn(async () => new Response(null, {
    status: 302, headers: { location: 'https://127.0.0.1/private' },
  }));
  vi.stubGlobal('fetch', fetchMock);
  await expect(fetchClientMetadataResource('https://claude.ai/metadata'))
    .rejects.toThrow('redirect refused');
  expect(fetchMock).toHaveBeenCalledTimes(1);
});

test('CIMD preserves conditional headers and propagates cancellation', async () => {
  const controller = new AbortController();
  vi.stubGlobal('fetch', vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    expect(new Headers(init?.headers).get('if-none-match')).toBe('cached');
    controller.abort();
    expect(init?.signal?.aborted).toBe(true);
    init?.signal?.throwIfAborted();
    return new Response(null, { status: 304 });
  }));
  await expect(fetchClientMetadataResource('https://claude.ai/metadata', {
    signal: controller.signal, headers: { 'If-None-Match': 'cached' },
  })).rejects.toThrow();
});

test.each([
  ['text/html', '{}', 'JSON Content-Type'],
  ['application/json', 'x'.repeat(5121), 'exceeds 5 KiB'],
])('CIMD rejects invalid content (%s)', async (contentType, body, message) => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(body, {
    headers: { 'content-type': contentType },
  })));
  await expect(fetchClientMetadataResource('https://claude.ai/metadata'))
    .rejects.toThrow(message);
});

test.each([
  'https://claude.ai/oauth/mcp-oauth-client-metadata',
  'https://chatgpt.com/oauth/client.json',
  'https://chatgpt.com/oauth/jwks.json',
])('CIMD fetch accepts a public JSON document from %s', async (url) => {
  const document = {
    client_id: url,
    client_name: 'Client',
    redirect_uris: ['http://127.0.0.1:6274/oauth/callback'],
    token_endpoint_auth_method: 'none',
    jwks_uri: 'https://chatgpt.com/oauth/jwks.json',
    grant_types: ['authorization_code'],
    response_types: ['code'],
  };
  const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    expect(init?.redirect).toBe('manual');
    expect(new Headers(init?.headers).get('accept')).toBe('application/json');
    expect(new Headers(init?.headers).get('user-agent')).toBe('Stockroom-MCP-CIMD/1.0');
    return new Response(JSON.stringify(document), {
      status: 200,
      headers: { 'content-type': 'application/json; charset=utf-8', etag: '"chatgpt-v1"', 'cache-control': 'public, max-age=300' },
    });
  });
  vi.stubGlobal('fetch', fetchMock);

  const response = await fetchClientMetadataResource(url, {
    headers: { accept: 'application/json', 'if-none-match': '"chatgpt-v0"' },
    redirect: 'manual',
  });
  expect(response.status).toBe(200);
  await expect(response.json()).resolves.toEqual(document);
  expect(fetchMock).toHaveBeenCalledTimes(1);
});
