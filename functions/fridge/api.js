// Fridge dashboard storage: shared to-do list, shopping list and memo.
// Cloudflare Pages Function, served at /fridge/api.
//
// Needs two settings on the Pages project (Settings > Bindings / Variables):
//   FRIDGE_DB        D1 database binding  -> an empty D1 database (tables are created automatically)
//   FRIDGE_PASSCODE  secret               -> the family passcode
//
// Every request must send the passcode in the X-Fridge-Key header.

const LISTS = ['todo', 'shop'];
const MAX_ITEMS = 300;
const MAX_TEXT = 200;
const MAX_MEMO = 2000;

function json(body, status) {
  return new Response(JSON.stringify(body), {
    status: status || 200,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      'x-robots-tag': 'noindex',
    },
  });
}

// Compare without stopping at the first wrong character.
function sameKey(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

// Creates the two tables the first time the script runs, so an empty database is enough.
let schemaReady = false;
async function ensureSchema(db) {
  if (schemaReady) return;
  await db.prepare('CREATE TABLE IF NOT EXISTS items (id INTEGER PRIMARY KEY AUTOINCREMENT, list TEXT NOT NULL, text TEXT NOT NULL, done INTEGER NOT NULL DEFAULT 0, created INTEGER NOT NULL)').run();
  await db.prepare('CREATE TABLE IF NOT EXISTS notes (key TEXT PRIMARY KEY, value TEXT NOT NULL)').run();
  schemaReady = true;
}

async function readState(db) {
  const items = await db.prepare('SELECT id, list, text, done FROM items ORDER BY id').all();
  const memo = await db.prepare('SELECT value FROM notes WHERE key = ?').bind('memo').first();
  const out = { todo: [], shop: [], memo: memo ? memo.value : '' };
  for (const row of items.results || []) {
    if (out[row.list]) out[row.list].push({ id: row.id, text: row.text, done: !!row.done });
  }
  return out;
}

export async function onRequest(context) {
  const { request, env } = context;
  if (!env.FRIDGE_DB || !env.FRIDGE_PASSCODE) return json({ error: 'not_configured' }, 503);
  if (!sameKey(request.headers.get('x-fridge-key') || '', env.FRIDGE_PASSCODE)) {
    return json({ error: 'bad_passcode' }, 401);
  }
  const db = env.FRIDGE_DB;
  await ensureSchema(db);

  if (request.method === 'GET') return json(await readState(db));
  if (request.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);

  let body;
  try { body = await request.json(); } catch (e) { return json({ error: 'bad_json' }, 400); }
  if (!body || typeof body !== 'object') return json({ error: 'bad_json' }, 400);

  if (body.op === 'add') {
    const text = typeof body.text === 'string' ? body.text.trim().slice(0, MAX_TEXT) : '';
    if (LISTS.indexOf(body.list) === -1 || !text) return json({ error: 'bad_request' }, 400);
    const count = await db.prepare('SELECT COUNT(*) AS n FROM items WHERE list = ?').bind(body.list).first();
    if (count && count.n >= MAX_ITEMS) return json({ error: 'list_full' }, 400);
    await db.prepare('INSERT INTO items (list, text, done, created) VALUES (?, ?, 0, ?)')
      .bind(body.list, text, Date.now()).run();
  } else if (body.op === 'toggle') {
    if (!Number.isInteger(body.id)) return json({ error: 'bad_request' }, 400);
    await db.prepare('UPDATE items SET done = ? WHERE id = ?').bind(body.done ? 1 : 0, body.id).run();
  } else if (body.op === 'clear') {
    if (LISTS.indexOf(body.list) === -1) return json({ error: 'bad_request' }, 400);
    await db.prepare('DELETE FROM items WHERE list = ? AND done = 1').bind(body.list).run();
  } else if (body.op === 'memo') {
    const text = typeof body.text === 'string' ? body.text.slice(0, MAX_MEMO) : '';
    await db.prepare('INSERT INTO notes (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .bind('memo', text).run();
  } else {
    return json({ error: 'unknown_op' }, 400);
  }
  return json(await readState(db));
}