import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { openStore } from './store.mjs';

/** 创建独立测试数据库；@param t 测试上下文。 */
function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'hengshu-store-'));
  const path = join(directory, 'auth.sqlite');
  const store = openStore(path);
  t.after(() => { store.close(); rmSync(directory, { recursive: true, force: true }); });
  return { store, path };
}

test('accounts persist and passwords are salted Argon2id hashes', async (t) => {
  const { store, path } = fixture(t);
  await store.createUser('operator', 'a-test-password');
  await store.createUser('other', 'a-test-password');
  assert.equal((await store.verifyUser('operator', 'a-test-password')).username, 'operator');
  assert.equal(await store.verifyUser('operator', 'wrong-password'), undefined);
  assert.equal(await store.verifyUser('missing', 'a-test-password'), undefined);
  const other = openStore(path);
  assert.equal(other.hasUsers(), true);
  assert.equal((await other.verifyUser('operator', 'a-test-password')).username, 'operator');
  other.close();
  const database = new DatabaseSync(path);
  const rows = database.prepare('SELECT password_hash FROM users').all();
  database.close();
  assert.match(rows[0].password_hash, /^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
  assert.notEqual(rows[0].password_hash, rows[1].password_hash);
  assert.equal(readFileSync(path).includes(Buffer.from('a-test-password')), false);
});

test('logout, expiry and password reset revoke persisted sessions', async (t) => {
  const { store } = fixture(t);
  await store.createUser('operator', 'a-test-password');
  const user = await store.verifyUser('operator', 'a-test-password');
  const token = store.createSession(user.id, 'http://localhost:30141', 3600);
  assert.equal(store.readSession(token, 'http://localhost:30141').username, 'operator');
  assert.equal(store.readSession(token, 'http://localhost:30142'), undefined);
  store.deleteSession(token);
  assert.equal(store.readSession(token, 'http://localhost:30141'), undefined);
  const expired = store.createSession(user.id, 'http://localhost:30141', -1);
  assert.equal(store.readSession(expired, 'http://localhost:30141'), undefined);
  const active = store.createSession(user.id, 'http://localhost:30141', 3600);
  await store.resetPassword('operator', 'a-new-password');
  assert.equal(store.readSession(active, 'http://localhost:30141'), undefined);
  assert.equal(await store.verifyUser('operator', 'a-test-password'), undefined);
  assert.equal((await store.verifyUser('operator', 'a-new-password')).username, 'operator');
});

test('challenges are origin-bound, expire and are consumed on failure', (t) => {
  const { store } = fixture(t);
  const token = store.createChallenge('0123', 'http://localhost:30141', 180);
  assert.equal(store.consumeChallenge(token, '0123', 'http://localhost:30142'), false);
  assert.equal(store.consumeChallenge(token, '0123', 'http://localhost:30141'), false);
  const valid = store.createChallenge('0123', 'http://localhost:30141', 180);
  assert.equal(store.consumeChallenge(valid, '0123', 'http://localhost:30141'), true);
  assert.equal(store.consumeChallenge(valid, '0123', 'http://localhost:30141'), false);
  const expired = store.createChallenge('0123', 'http://localhost:30141', -1);
  assert.equal(store.consumeChallenge(expired, '0123', 'http://localhost:30141'), false);
});

test('invalid credentials and duplicate accounts cannot be provisioned', async (t) => {
  const { store } = fixture(t);
  await assert.rejects(store.createUser(' operator', 'a-test-password'));
  await assert.rejects(store.createUser('operator', 'short'));
  await assert.rejects(store.createUser('operator', 'x'.repeat(1025)));
  await store.createUser('operator', 'a-test-password');
  await assert.rejects(store.createUser('operator', 'another-password'));
  await assert.rejects(store.resetPassword('missing', 'another-password'));
});

test('a verification completed before password reset cannot create a new valid session', async (t) => {
  const { store } = fixture(t);
  await store.createUser('operator', 'a-test-password');
  const stale = await store.verifyUser('operator', 'a-test-password');
  await store.resetPassword('operator', 'a-new-password');
  assert.throws(() => store.createSession(stale.id, 'http://localhost:30141', 3600));
});

test('concurrent first registrations create exactly one account across database connections', async (t) => {
  const { store, path } = fixture(t);
  const second = openStore(path);
  t.after(() => second.close());
  const results = await Promise.all([
    store.createFirstUser('first', 'a-test-password'),
    second.createFirstUser('second', 'another-test-password'),
  ]);
  const created = results.filter(Boolean);
  assert.equal(created.length, 1);
  assert.equal((await store.verifyUser(created[0].username,
    created[0].username === 'first' ? 'a-test-password' : 'another-test-password')).id, created[0].id);
  assert.equal(await store.createFirstUser('third', 'third-test-password'), undefined);
  const database = new DatabaseSync(path);
  assert.equal(database.prepare('SELECT count(*) AS count FROM users').get().count, 1);
  database.close();
});
