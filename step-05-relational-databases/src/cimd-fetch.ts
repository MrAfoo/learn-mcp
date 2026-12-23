import { isPublicRoutableHost } from '@better-auth/core/utils/host';

// Standard Workers fetch cannot pin DNS answers. Syntactically private and
// reserved hosts are rejected before fetch; redirects are never followed.
const allowedOrigins = new Set(['https://claude.ai', 'https://chatgpt.com']);
const maxBytes = 5120;

export async function fetchClientMetadataResource(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  let response: Response | undefined;
  let safeUrl = '(invalid URL)';
  let responseContentType: string | null = null;
  try {
    const request = new Request(input, init);
    const url = new URL(request.url);
    safeUrl = `${url.origin}${url.pathname}`;
    if (url.protocol !== 'https:' || url.username || url.password) {
      throw new TypeError('CIMD requires HTTPS without URL credentials');
    }
    if (!isPublicRoutableHost(url.hostname) || !allowedOrigins.has(url.origin)) {
      throw new TypeError('CIMD host is private, loopback, reserved, or outside the trusted origins');
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      throw new TypeError('CIMD supports only GET and HEAD');
    }
    const headers = new Headers(request.headers);
    headers.set('Accept', 'application/json');
    headers.set('User-Agent', 'Stockroom-MCP-CIMD/1.0');
    headers.delete('Authorization');
    headers.delete('Cookie');
    const signal = AbortSignal.any([request.signal, AbortSignal.timeout(5000)]);
    response = await fetch(request.url, {
      method: request.method, headers, signal, redirect: 'manual',
    });
    if (response.url) {
      const finalUrl = new URL(response.url);
      safeUrl = `${finalUrl.origin}${finalUrl.pathname}`;
    }
    responseContentType = response.headers.get('content-type');
    // Workers exposes manual redirects as ordinary 3xx responses. 304 is
    // cache revalidation, not a redirect, and is handled by the CIMD plugin.
    if (response.redirected || (response.status >= 300 && response.status < 400 && response.status !== 304)) {
      throw new TypeError('CIMD redirect refused');
    }
    if (response.url && response.url !== request.url) {
      throw new TypeError('CIMD response URL changed');
    }
    if (response.status === 304 || request.method === 'HEAD') return response;
    if (response.status !== 200) throw new TypeError(`CIMD HTTP ${response.status}`);
    const contentType = (response.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
    if (contentType !== 'application/json' && !(contentType.startsWith('application/') && contentType.endsWith('+json'))) {
      throw new TypeError('CIMD response must have a JSON Content-Type');
    }
    if (Number(response.headers.get('content-length')) > maxBytes) {
      throw new TypeError('CIMD document exceeds 5 KiB');
    }
    const reader = response.body?.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    if (reader) {
      try {
        while (true) {
          signal.throwIfAborted();
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > maxBytes) throw new TypeError('CIMD document exceeds 5 KiB');
          chunks.push(value);
        }
      } catch (error) {
        await reader.cancel().catch(() => {});
        throw error;
      } finally {
        reader.releaseLock();
      }
    }
    const body = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) { body.set(chunk, offset); offset += chunk.byteLength; }
    return new Response(body, { status: response.status, headers: response.headers });
  } catch (error) {
    if (response && !response.bodyUsed) await response.body?.cancel().catch(() => {});
    // Never log request headers, query strings, response bodies or credentials.
    console.error('CIMD metadata fetch failed', {
      name: error instanceof Error ? error.name : 'Error',
      message: error instanceof Error ? error.message.replace(/https?:\/\/[^\s]+/g, '[URL redacted]') : 'Unknown fetch failure',
      status: response?.status ?? null,
      contentType: responseContentType,
      finalUrl: safeUrl,
    });
    throw error;
  }
}
