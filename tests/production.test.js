/* ============================================================
   Production settings, as deployed on Render.
   Starts a real server process so NODE_ENV is applied from boot.
   ============================================================ */

const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const fs   = require('node:fs');
const os   = require('node:os');
const path = require('node:path');

const tmp  = fs.mkdtempSync(path.join(os.tmpdir(), 'chh-prod-'));
const PORT = 3900 + Math.floor(Math.random() * 90);
const base = `http://127.0.0.1:${PORT}`;
let child;

before(async () => {
  const env = { ...process.env, NODE_ENV: 'production', PORT: String(PORT),
                DATA_DIR: path.join(tmp, 'data'), UPLOAD_DIR: path.join(tmp, 'uploads') };
  for (const key of ['DATABASE_URL', 'SUPABASE_URL']) delete env[key];
  child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', path.join(__dirname, '..', 'server.js')], { env, stdio: ['ignore', 'pipe', 'inherit'] });
  await new Promise((resolve, reject) => {
    child.stdout.on('data', chunk => { if (String(chunk).includes('running at')) resolve(); });
    child.once('exit', code => reject(new Error(`server exited with ${code}`)));
  });
});
after(async () => {
  if (child && child.exitCode === null && child.signalCode === null) {
    const stopped = once(child, 'exit');
    child.kill();
    await stopped;
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

test('in production the sign-in page is served with security headers, and API answers are never cached', async () => {
  const page = await fetch(base + '/login.html');
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('x-frame-options'), 'DENY');
  const me = await fetch(base + '/api/auth/me');
  assert.equal(me.status, 401);
  assert.equal(me.headers.get('cache-control'), 'no-store');
});
