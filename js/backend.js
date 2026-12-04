// The Convex connection. The deployment URL lives in <meta name="neo-convex-url">;
// while it is empty the site says so and connects nowhere.
export const CLIENT_URL = 'https://cdn.jsdelivr.net/npm/convex@1.45.0/browser/+esm';

function readUrl() {
  const raw = document.querySelector('meta[name="neo-convex-url"]')?.content?.trim() || '';
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && /\.convex\.cloud$/.test(u.hostname) ? u.origin : '';
  } catch {
    return '';
  }
}

export const convexUrl = readUrl();
export const configured = Boolean(convexUrl);

/** Where agents talk to Ruche: <meta name="ruche-api-url"> (the rate-limited edge) when set,
 * else the deployment's .convex.site origin. */
export function siteBase() {
  const api = document.querySelector('meta[name="ruche-api-url"]')?.content?.trim() || '';
  if (/^https:\/\/[a-z0-9.-]+$/.test(api)) return api;
  return configured ? convexUrl.replace(/\.convex\.cloud$/, '.convex.site') : '';
}

let clientPromise = null;

/** The one ConvexHttpClient for this page, imported only when a backend is configured. */
export function getClient() {
  if (!configured) return Promise.reject(new RuchError('not_configured', 'Backend not configured yet'));
  if (!clientPromise) {
    clientPromise = import(CLIENT_URL)
      .then(({ ConvexHttpClient }) => new ConvexHttpClient(convexUrl))
      .catch((e) => {
        clientPromise = null;
        throw new RuchError('offline', 'Could not load the Convex client. Check the connection and try again.', e);
      });
  }
  return clientPromise;
}

export class RuchError extends Error {
  constructor(code, message, cause) {
    super(message);
    this.code = code;
    if (cause) this.cause = cause;
  }
}

/** Every failure as { code, message }: ConvexError data when the backend sent it. */
export function toError(e) {
  if (e instanceof RuchError) return e;
  const data = e?.data;
  if (data && typeof data === 'object' && typeof data.message === 'string') {
    return new RuchError(String(data.code || 'error'), data.message, e);
  }
  if (e instanceof TypeError) return new RuchError('offline', 'The backend could not be reached. Try again in a moment.', e);
  return new RuchError('error', 'Something went wrong on the server. Try again.', e);
}

export async function query(name, args = {}) {
  const client = await getClient();
  try {
    return await client.query(name, args);
  } catch (e) {
    throw toError(e);
  }
}

export async function mutation(name, args = {}) {
  const client = await getClient();
  try {
    return await client.mutation(name, args);
  } catch (e) {
    throw toError(e);
  }
}
