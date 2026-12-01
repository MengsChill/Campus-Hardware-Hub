/* ============================================================
   Photo storage

   SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY set → Supabase Storage
     (a private bucket; the server fetches photos for signed-in users).
   Otherwise → the local uploads/ folder.

   Paths look like "tools/3f2a….jpg" either way and are served at /uploads/<path>.
   ============================================================ */

const path = require('node:path');
const fs   = require('node:fs');

const UPLOAD_DIR   = process.env.UPLOAD_DIR || path.join(__dirname, '..', 'uploads');
const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SERVICE_KEY  = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const BUCKET       = process.env.SUPABASE_BUCKET || 'uploads';
const remote       = !!(SUPABASE_URL && SERVICE_KEY);

const TYPES = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
const SAFE_PATH = /^[a-z]+\/[0-9a-f]{32}\.(jpg|png|webp)$/;

const api = (route, options = {}) => fetch(`${SUPABASE_URL}/storage/v1/${route}`, {
  ...options,
  headers: { Authorization: `Bearer ${SERVICE_KEY}`, apikey: SERVICE_KEY, ...options.headers },
});

/** Make sure the private bucket exists (run once at start-up). */
async function setup() {
  if (!remote) return fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  const res = await api('bucket', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: BUCKET, name: BUCKET, public: false }),
  });
  if (!res.ok) {
    const text = await res.text();
    if (!/already exists|Duplicate/i.test(text)) throw new Error(`Supabase Storage bucket setup failed (${res.status}): ${text}`);
  }
}

async function save(relPath, buffer) {
  const ext = relPath.split('.').pop();
  if (!remote) {
    const full = path.join(UPLOAD_DIR, relPath);
    await fs.promises.mkdir(path.dirname(full), { recursive: true });
    return fs.promises.writeFile(full, buffer);
  }
  const res = await api(`object/${BUCKET}/${relPath}`, {
    method: 'POST',
    headers: { 'Content-Type': TYPES[ext], 'Cache-Control': 'max-age=604800' },
    body: buffer,
  });
  if (!res.ok) throw new Error(`Photo upload failed (${res.status}): ${await res.text()}`);
}

/** Delete in the background; a leftover file is harmless. */
function remove(relPath) {
  if (!relPath || !SAFE_PATH.test(relPath)) return;
  if (!remote) {
    fs.rm(path.join(UPLOAD_DIR, relPath), { force: true }, () => {});
    return;
  }
  api(`object/${BUCKET}/${relPath}`, { method: 'DELETE' })
    .catch(err => console.error('[storage] delete failed:', err.message));
}

/** Express handler for GET /uploads/<path> (mounted behind the sign-in check). */
async function serve(req, res, next) {
  const relPath = req.path.replace(/^\/+/, '');
  if (!SAFE_PATH.test(relPath)) return res.status(404).end();
  const type = TYPES[relPath.split('.').pop()];
  res.set('Cache-Control', 'private, max-age=604800, immutable');
  try {
    if (!remote) {
      return res.type(type).sendFile(path.join(UPLOAD_DIR, relPath), err => { if (err) res.status(404).end(); });
    }
    const upstream = await api(`object/authenticated/${BUCKET}/${relPath}`);
    if (!upstream.ok) return res.status(404).end();
    res.type(type).send(Buffer.from(await upstream.arrayBuffer()));
  } catch (err) {
    next(err);
  }
}

module.exports = { UPLOAD_DIR, remote, setup, save, remove, serve };
