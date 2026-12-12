const VOTE_LIMITS = { p12: 12, p5: 5, o12: 12, l12: 12, o5: 5, l5: 5, result: 5 };
const TABLE_SQL = `CREATE TABLE IF NOT EXISTS jury_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  pseudo TEXT NOT NULL COLLATE NOCASE UNIQUE,
  token_hash TEXT NOT NULL UNIQUE,
  votes_json TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL
)`;
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' } });
async function ensureTable(db) { await db.prepare(TABLE_SQL).run(); }
function validVotes(votes) {
  if (!votes || typeof votes !== 'object' || Array.isArray(votes)) return false;
  for (const [key, value] of Object.entries(votes)) {
    if (!(key in VOTE_LIMITS) || !Array.isArray(value) || value.length > VOTE_LIMITS[key]) return false;
    if (new Set(value).size !== value.length || value.some(id => !Number.isInteger(id) || id < 0 || id > 30)) return false;
  }
  return true;
}
async function hashToken(token) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}
export async function onRequest({ request, env }) {
  const db = env.JURY_DB;
  if (!db) return json({ error: 'Base du jury non configurée (JURY_DB).' }, 503);
  try {
    await ensureTable(db);
    if (request.method === 'GET') {
      const { results = [] } = await db.prepare('SELECT pseudo, votes_json, updated_at FROM jury_entries ORDER BY updated_at DESC, pseudo COLLATE NOCASE').all();
      return json(results.map(row => ({ pseudo: row.pseudo, votes: JSON.parse(row.votes_json || '{}'), updated: row.updated_at })));
    }
    if (request.method !== 'POST') return new Response('Method not allowed', { status: 405, headers: { allow: 'GET, POST', 'cache-control': 'no-store' } });
    const length = Number(request.headers.get('content-length') || 0);
    if (length > 20000) return json({ error: 'Requête trop volumineuse.' }, 413);
    let body;
    try { body = await request.json(); } catch { return json({ error: 'Corps JSON invalide.' }, 400); }
    const pseudo = typeof body?.pseudo === 'string' ? body.pseudo.trim() : '';
    const token = typeof body?.token === 'string' ? body.token : '';
    if (pseudo.length < 2 || pseudo.length > 30) return json({ error: 'Le pseudo doit contenir 2 à 30 caractères.' }, 400);
    if (!/^[\p{L}\p{N} _.'’\-]+$/u.test(pseudo)) return json({ error: 'Ce pseudo contient des caractères non autorisés.' }, 400);
    if (!/^[a-f0-9]{64}$/i.test(token)) return json({ error: 'Jeton de session invalide.' }, 401);
    if (!validVotes(body.votes)) return json({ error: 'Format de pronostics invalide.' }, 400);
    const tokenHash = await hashToken(token), updatedAt = new Date().toISOString();
    try {
      await db.prepare(`INSERT INTO jury_entries (pseudo, token_hash, votes_json, updated_at) VALUES (?, ?, ?, ?)
        ON CONFLICT(token_hash) DO UPDATE SET pseudo = excluded.pseudo, votes_json = excluded.votes_json, updated_at = excluded.updated_at`)
        .bind(pseudo, tokenHash, JSON.stringify(body.votes), updatedAt).run();
    } catch (error) {
      if (/UNIQUE|constraint/i.test(String(error?.message))) return json({ error: 'Ce pseudo est déjà utilisé. Choisissez-en un autre.' }, 409);
      throw error;
    }
    return json({ ok: true, pseudo, updated: updatedAt });
  } catch (error) {
    console.error('jury API error:', error);
    return json({ error: 'Erreur du service jury. Réessayez dans quelques instants.' }, 500);
  }
}
