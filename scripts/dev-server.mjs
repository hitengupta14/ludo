// npm run dev: the whole game on this computer, without a Supabase project.
//
// Serves the site and stands in for the small part of Supabase it uses, on an
// embedded Postgres running the real supabase.sql. Data is lost on exit.
// There is no realtime here, so the client uses its polling fallback.
//
// To use a local Supabase stack (supabase start) instead, set SUPABASE_URL,
// SUPABASE_KEY and, for the browser tests, DATABASE_URL.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openDatabase } from './local-db.mjs';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const PORT = Number(process.env.PORT ?? 4173);
const TESTING = process.env.LUDO_TEST === '1';
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
const PUBLIC = /^\/(index\.html|styles\.css|icon\.svg|supabase-config\.js|(src|vendor|fonts)\/[\w./-]+)$/;

const { SUPABASE_URL, SUPABASE_KEY, DATABASE_URL } = process.env;
const db = SUPABASE_URL ? (DATABASE_URL ? await openDatabase({ url: DATABASE_URL, attach: true }) : null) : await openDatabase();
/** @type {Map<string, any>} */
const users = new Map();

const b64 = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const tokenFor = (user) => `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: user.id, role: 'authenticated', exp: Math.floor(Date.now() / 1000) + 86400 })}.local`;
const view = ({ password, ...user }) => user;
const grant = (user) => ({ access_token: tokenFor(user), refresh_token: user.id, token_type: 'bearer', expires_in: 86400, user: view(user) });
function caller(req) {
  const payload = (req.headers.authorization ?? '').split('.')[1];
  if (!payload) return null;
  try { return users.get(JSON.parse(Buffer.from(payload, 'base64url').toString()).sub) ?? null; } catch { return null; }
}
const fail = (status, code, message) => ({ status, body: { code, error_code: code, msg: message, message } });

async function auth(path, req, body, query) {
  if (path === '/signup') {
    const user = { id: await db.newUser(), aud: 'authenticated', role: 'authenticated', email: '', is_anonymous: true, app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() };
    users.set(user.id, user);
    return { status: 200, body: grant(user) };
  }
  if (path === '/token') {
    const user = query.get('grant_type') === 'password'
      ? [...users.values()].find((u) => u.email && u.email === body.email && u.password === body.password) : users.get(body.refresh_token);
    return user ? { status: 200, body: grant(user) } : fail(400, 'invalid_credentials', 'Invalid login credentials');
  }
  if (path === '/recover') return { status: 200, body: {} };
  const user = caller(req);
  if (!user) return fail(403, 'bad_jwt', 'Invalid token');
  if (path === '/logout') return { status: 204 };
  if (path !== '/user') return fail(404, 'not_found', 'Not found');
  if (req.method === 'PUT') {
    if (body.email && [...users.values()].some((u) => u !== user && u.email === body.email)) return fail(422, 'email_exists', 'Email exists');
    if (body.email) Object.assign(user, { email: body.email, is_anonymous: false });
    if (body.password) user.password = body.password;
  }
  return { status: 200, body: view(user) };
}

async function handle(req) {
  const url = new URL(req.url ?? '/', `http://localhost:${PORT}`);
  const path = decodeURIComponent(url.pathname);
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};

  if (path.startsWith('/auth/v1')) return auth(path.slice(8), req, body, url.searchParams);
  if (path.startsWith('/rest/v1/rpc/ludo_')) {
    const user = caller(req);
    try { return { status: 200, body: await db.rpc(user?.id, path.slice(13), body, user ? 'authenticated' : 'anon') }; } catch (error) {
      return { status: 400, body: { code: error.code ?? 'XX000', message: error.message, details: null, hint: null } };
    }
  }
  if (path.startsWith('/realtime/')) return { status: 501 };
  if (TESTING && path === '/__test/dice') { await db.loadDice(body.values); return { status: 200, body: {} }; }
  if (TESTING && path === '/__test/sql') return { status: 200, body: await db.rows(body.sql, body.params) };

  const file = path === '/' ? '/index.html' : normalize(path);
  if (file === '/supabase-config.js') {
    return { status: 200, type: TYPES['.js'], raw: SUPABASE_URL
      ? `export const SUPABASE_URL = ${JSON.stringify(SUPABASE_URL)};\nexport const SUPABASE_PUBLISHABLE_KEY = ${JSON.stringify(SUPABASE_KEY)};\n`
      : `export const SUPABASE_URL = location.origin;\nexport const SUPABASE_PUBLISHABLE_KEY = 'local-${randomUUID()}';\n` };
  }
  if (!PUBLIC.test(file)) return fail(404, 'not_found', 'Not found');
  let raw = await readFile(join(ROOT, file));
  if (file === '/index.html' && SUPABASE_URL) raw = Buffer.from(raw.toString().replace("connect-src 'self'", `connect-src 'self' ${SUPABASE_URL} ${SUPABASE_URL.replace(/^http/, 'ws')}`));
  return { status: 200, type: TYPES[extname(file)], raw };
}

createServer((req, res) => {
  handle(req).catch((error) => {
    if (error.code !== 'ENOENT') console.error(error);
    return fail(error.code === 'ENOENT' ? 404 : 500, 'error', error.message);
  }).then(({ status, body, raw, type }) => {
    res.writeHead(status, { 'content-type': type ?? 'application/json', 'cache-control': 'no-store' });
    res.end(raw ?? (body === undefined ? undefined : JSON.stringify(body)));
  });
}).listen(PORT, '127.0.0.1', () => console.log(`Ludo is running at http://localhost:${PORT}`));
