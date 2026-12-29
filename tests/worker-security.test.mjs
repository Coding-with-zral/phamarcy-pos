import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../server/worker.js';
import { signJwt } from '../server/utils/d1.js';
import { initializeDatabase } from '../server/database/schema.js';

const JWT_SECRET = 'local-synthetic-test-only-secret-42';
function fixture(role = 'cashier', active = true) {
  const queries = [];
  return { queries, db: {
    prepare(sql) {
      queries.push(sql);
      return { bind(...args) { this.args = args; return this; },
        async first() {
          if (sql.startsWith('SELECT id, username, role, full_name FROM users')) {
            return active ? { id: 1, username: 'synthetic', role, full_name: 'Synthetic Staff' } : null;
          }
          if (sql.includes('COUNT(*)')) return { total: 1 };
          throw Error('Unexpected fixture query');
        },
        async all() { return { results: [{ id: 1, name: 'Synthetic Person' }] }; },
        async run() { throw Error('Unexpected write'); },
      };
    },
    async batch() { throw Error('Unexpected schema initialization'); },
  }};
}
const request = (path, token, method = 'GET', body) => new Request('https://local.invalid/api/' + path, {
  method, headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
  ...(body ? { body: JSON.stringify(body) } : {}),
});
const call = (path, env, token, method, body) => worker.fetch(request(path, token, method, body), env, {});

test('explicit schema creation only, no seeds or alterations', async () => {
  const sqls = [];
  const db = { prepare(sql) { sqls.push(sql); return { sql }; }, async batch(stmts) { assert.equal(stmts.length, 24); } };
  await initializeDatabase(db);
  await initializeDatabase(db);
  assert.equal(sqls.length, 48);
  assert(sqls.every(sql => /^CREATE TABLE IF NOT EXISTS /.test(sql)));
});
test('health, unknown endpoint and missing database configuration do not initialize DB', async () => {
  const { queries, db } = fixture();
  assert.equal((await call('health', {DB: db})).status, 200);
  assert.equal((await call('nonexistent', {DB: db})).status, 404);
  assert.equal((await call('customers', {})).status, 503);
  assert.equal((await call('customers', {DB: db})).status, 503);
  assert.deepEqual(queries, []);
});
test('anonymous and demo tokens never access sensitive endpoints or database', async () => {
  const { queries, db } = fixture();
  for (const endpoint of ['customers', 'prescriptions', 'employees', 'reports/dashboard', 'notifications', 'inventory', 'settings', 'auth/users']) {
    for (const token of [undefined, 'demo-token', 'demo-admin', 'invalid.token.signature']) {
      assert.equal((await call(endpoint, {DB: db, JWT_SECRET}, token)).status, 401);
    }
  }
  assert.deepEqual(queries, []);
});
test('verify HMAC and expiry, then use current staff role and account status', async () => {
  const { db } = fixture();
  const token = await signJwt({id: 1, role: 'admin', full_name: 'Test Ω'}, JWT_SECRET);
  const expired = await signJwt({id: 1}, JWT_SECRET, -1);
  const forged = await signJwt({id: 1}, 'another-synthetic-secret-long-enough');
  assert.equal((await call('customers', {DB: db, JWT_SECRET}, token)).status, 200);
  assert.equal((await call('employees', {DB: db, JWT_SECRET}, token)).status, 403);
  assert.equal((await call('customers', {DB: db, JWT_SECRET}, expired)).status, 401);
  assert.equal((await call('customers', {DB: db, JWT_SECRET}, forged)).status, 401);
  assert.equal((await call('customers', {DB: fixture('cashier', false).db, JWT_SECRET}, token)).status, 401);
});
test('unverified reset, Google login and PIN-only unlock cannot write or issue tokens', async () => {
  const { queries, db } = fixture();
  for (const endpoint of ['forgot-password', 'reset-password', 'google']) {
    const response = await call('auth/' + endpoint, {DB: db, JWT_SECRET}, undefined, 'POST', { identifier: 'synthetic' });
    assert.equal(response.status, 403);
    assert(!('token' in await response.json()));
  }
  assert.equal((await call('auth/unlock', {DB: db, JWT_SECRET}, undefined, 'POST', { user_id: 1, pin: '1234' })).status, 401);
  assert.equal((await call('auth/register', {DB: db, JWT_SECRET}, undefined, 'POST', { username: 'synthetic' })).status, 401);
  assert.deepEqual(queries, []);
});
test('signed non-admin cannot enumerate staff, create users or call external AI', async () => {
  const { db } = fixture();
  const token = await signJwt({id: 1}, JWT_SECRET);
  const env = {DB: db, JWT_SECRET};
  assert.equal((await call('auth/users', env, token)).status, 403);
  assert.equal((await call('auth/register', env, token, 'POST', {username:'new', password:'synthetic', full_name:'Test'})).status, 403);
  assert.equal((await call('ai/chat', env, token, 'POST', {message:'synthetic only'})).status, 503);
});
