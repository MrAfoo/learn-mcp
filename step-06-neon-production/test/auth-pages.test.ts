import { env, exports } from 'cloudflare:workers';
import { expect, test, vi } from 'vitest';
import { submitAuthFlow } from '../src/auth-pages';
import { auth } from '../src/auth';
import { decodeJwt } from 'jose';

test('form submits the complete signed query and only resumes at our authorize endpoint', async () => {
  const query = 'client_id=client&state=original%2Bstate&resource=a&resource=b&sig=signed&exp=9999999999&ba_iat=123&ba_param=state&returnTo=https%3A%2F%2Fevil.example';
  const send = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
    expect(JSON.parse(String(init?.body)).oauth_query).toBe(query);
    return Response.json({ redirect: true, url: 'https://evil.example' });
  });
  const next = new URL(await submitAuthFlow('/api/auth/sign-up/email', { name: 'User' }, `http://localhost:5173/sign-in?${query}`, send));
  expect(next.origin).toBe('http://localhost:5173');
  expect(next.pathname).toBe('/api/auth/oauth2/authorize');
  expect(next.searchParams.getAll('resource')).toEqual(['a', 'b']);
  expect(next.searchParams.get('state')).toBe('original+state');
});

test.each(['/sign-in', '/consent'])('%s serves JavaScript forms without plain POST actions', async path => {
  const response = await exports.default.fetch(`http://localhost${path}`);
  const html = await response.text();
  expect(response.status).toBe(200);
  expect(html).toContain('event.preventDefault()');
  expect(html).toContain('oauth_query');
  expect(html).not.toContain('method="post"');
});

test.each(['sign-up', 'sign-in'])('%s with signed OAuth query activates a company and continues through consent', async action => {
  let cookie = '';
  const send = async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    headers.set('origin', 'http://localhost:5173');
    if (cookie) headers.set('cookie', cookie);
    const response = await exports.default.fetch(String(input), { ...init, headers, redirect: 'manual' });
    const cookies = response.headers.getSetCookie();
    if (cookies.length) cookie = cookies.map(c => c.split(';')[0]).join('; ');
    return response;
  };
  const registration = await send('http://localhost:5173/api/auth/oauth2/register', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ client_name: 'Browser flow', redirect_uris: ['https://client.example/callback'], token_endpoint_auth_method: 'none' }),
  });
  expect(registration.status).toBe(201);
  const client = await registration.json() as { client_id: string };
  const verifier = 'test-verifier-'.repeat(5);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const challenge = btoa(String.fromCharCode(...digest)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const query = new URLSearchParams({ client_id: client.client_id, redirect_uri: 'https://client.example/callback', response_type: 'code', scope: 'openid', state: 'original-state', code_challenge: challenge, code_challenge_method: 'S256', resource: 'http://localhost:5173/mcp' });
  const start = await send(`http://localhost:5173/api/auth/oauth2/authorize?${query}`);
  expect(start.status).toBe(302);
  const login = new URL(start.headers.get('location')!, 'http://localhost:5173');
  expect(login.pathname).toBe('/sign-in');
  expect(login.searchParams.has('sig')).toBe(true);
  const email = `flow-${crypto.randomUUID()}@example.test`;
  if (action === 'sign-in') {
    await auth.api.signUpEmail({ body: { name: 'Existing user', email, password: 'test-password-1234' } });
  }
  const next = await submitAuthFlow(`/api/auth/${action}/email`, { name: 'Flow user', email, password: 'test-password-1234' }, login.href, send);
  const session = await env.AUTH_DB.prepare('SELECT session.activeOrganizationId FROM session JOIN user ON user.id = session.userId WHERE user.email = ?').bind(email).first<{ activeOrganizationId: string }>();
  expect(session?.activeOrganizationId).toBeTruthy();
  const resume = await send(next);
  expect(resume.status).toBe(302);
  const consent = new URL(resume.headers.get('location')!, 'http://localhost:5173');
  expect(consent.pathname).toBe('/consent');
  const finish = await submitAuthFlow('/api/auth/oauth2/consent', { accept: true }, consent.href, send);
  const redirect = await send(finish);
  expect(redirect.status).toBe(302);
  const callback = new URL(redirect.headers.get('location')!);
  expect(callback.origin).toBe('https://client.example');
  expect(callback.searchParams.get('state')).toBe('original-state');
  expect(callback.searchParams.get('code')).toBeTruthy();
  // Other test files seed a verification-only key. Temporarily let Better Auth
  // provision a real signing key for this full token exchange, then restore it.
  const keys = await env.AUTH_DB.prepare('SELECT * FROM jwks').all<Record<string, string | number | null>>();
  await env.AUTH_DB.prepare('DELETE FROM jwks').run();
  try {
    const tokenResponse = await send('http://localhost:5173/api/auth/oauth2/token', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', client_id: client.client_id, code: callback.searchParams.get('code')!, redirect_uri: 'https://client.example/callback', code_verifier: verifier, resource: 'http://localhost:5173/mcp' }),
    });
    expect(tokenResponse.status).toBe(200);
    const token = await tokenResponse.json() as { access_token: string };
    const claims = decodeJwt(token.access_token);
    expect(claims.orgId).toBe(session?.activeOrganizationId);
    expect(claims.iss).toBe('http://localhost:5173/api/auth');
    expect([claims.aud].flat()).toContain('http://localhost:5173/mcp');
  } finally {
    await env.AUTH_DB.prepare('DELETE FROM jwks').run();
    for (const row of keys.results) {
      const columns = Object.keys(row);
      await env.AUTH_DB.prepare(`INSERT INTO jwks (${columns.join(',')}) VALUES (${columns.map(() => '?').join(',')})`).bind(...columns.map(key => row[key])).run();
    }
  }
});
