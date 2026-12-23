// This function is also embedded in the page, so keep it self-contained.
export async function submitAuthFlow(
  action: string,
  values: Record<string, string | boolean>,
  pageUrl: string,
  send: (input: string, init: RequestInit & { credentials?: 'same-origin' }) => Promise<Response> = fetch,
): Promise<string> {
  const page = new URL(pageUrl);
  const actions = ['/api/auth/sign-in/email', '/api/auth/sign-up/email', '/api/auth/oauth2/consent'];
  if (!actions.includes(action)) throw new Error('Unsupported form action');
  const oauthQuery = page.search.slice(1);
  if (!oauthQuery) throw new Error('Start this connection from your MCP client first.');
  const response = await send(new URL(action, page.origin).href, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ ...values, oauth_query: oauthQuery }),
  });
  const result = await response.json() as { message?: string; error_description?: string; error?: string };
  if (!response.ok) throw new Error(result.error_description ?? result.message ?? result.error ?? 'Unable to continue authorization');
  // The provider has verified oauth_query and completed this interaction.
  // Resume via our authorize endpoint, never a supplied callback/return URL.
  // Match the provider's post-login/consent prompt cleanup to avoid loops.
  const query = new URLSearchParams(oauthQuery);
  const cleared = action === '/api/auth/oauth2/consent' ? ['login', 'consent'] : ['login', 'create'];
  const prompts = (query.get('prompt') ?? '').split(' ').filter(p => p && !cleared.includes(p));
  if (prompts.length) query.set('prompt', prompts.join(' '));
  else query.delete('prompt');
  query.delete('max_age');
  // Signatures authenticate the submitted interaction, not a new authorize GET.
  for (const key of ['sig', 'exp', 'ba_iat', 'ba_pl']) query.delete(key);
  const target = new URL('/api/auth/oauth2/authorize', page.origin);
  target.search = query.toString();
  return target.href;
}

export function authPage(kind: 'login' | 'consent'): Response {
  const forms = kind === 'login'
    ? `<h1>Sign in to Stockroom</h1><form data-action="/api/auth/sign-in/email"><label>Email <input name="email" type="email" autocomplete="email" required></label><label>Password <input name="password" type="password" autocomplete="current-password" required></label><button>Sign in</button></form><h2>Create an account</h2><form data-action="/api/auth/sign-up/email"><label>Name <input name="name" autocomplete="name" required></label><label>Email <input name="email" type="email" autocomplete="email" required></label><label>Password <input name="password" type="password" autocomplete="new-password" minlength="8" required></label><button>Create account</button></form>`
    : `<h1>Approve access</h1><p>Approve this connector for your Stockroom account.</p><p id="request"></p><form data-action="/api/auth/oauth2/consent"><button>Approve</button></form>`;
  return new Response(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Stockroom authorization</title></head><body>${forms}<p id="error" role="alert"></p><script>
const submitAuthFlow = ${submitAuthFlow.toString()};
const query = new URLSearchParams(location.search);
const summary = document.getElementById('request');
if (summary) summary.textContent = 'Client: ' + (query.get('client_id') || '') + ' — Requested scopes: ' + (query.get('scope') || '') + ' — Requested claims: ' + (query.get('claims') || 'none');
document.querySelectorAll('form').forEach(form => {
  form.addEventListener('submit', async event => {
    event.preventDefault();
    const error = document.getElementById('error');
    error.textContent = '';
    const button = form.querySelector('button');
    button.disabled = true;
    try {
      const values = Object.fromEntries(new FormData(form));
      if (form.dataset.action === '/api/auth/oauth2/consent') values.accept = true;
      const next = await submitAuthFlow(form.dataset.action, values, location.href);
      location.assign(next);
    } catch (failure) {
      error.textContent = failure.message || 'Unable to continue authorization';
      button.disabled = false;
    }
  });
});
</script><noscript>Enable JavaScript to continue authorization.</noscript></body></html>`, {
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-content-type-options': 'nosniff' },
  });
}
