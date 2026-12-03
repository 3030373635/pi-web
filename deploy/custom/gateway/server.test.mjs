import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { openStore } from './store.mjs';
import { cookieNames, createGateway } from './server.mjs';

/** 启动真实上游及网关；@param t 测试上下文。@param options 网关参数覆盖。 */
async function fixture(t, { initialized = true, ...options } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'hengshu-http-'));
  const path = join(directory, 'auth.sqlite');
  const upstream = createServer(async (request, response) => {
    if (request.url === '/api/events') {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write('data: first\n\n');
      return;
    }
    if (request.url === '/api/slow') {
      setTimeout(() => response.end('completed'), 31_000);
      return;
    }
    if (request.url === '/api/upload') {
      let body = '';
      for await (const chunk of request) body += chunk;
      response.end(body);
      return;
    }
    if (request.url === '/api/export') {
      response.setHeader('content-type', 'text/html');
      response.end('<html><head></head><body>Pi Web user document</body></html>');
      return;
    }
    if (request.url === '/api/headers') {
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify(request.headers));
      return;
    }
    response.setHeader('content-type', 'text/html');
    response.end('<html><head><title>Pi Web</title></head><body><div id="app">Pi Web</div></body></html>');
  });
  let gateway;
  let store;
  t.after(async () => {
    if (gateway) await gateway.close();
    upstream.closeAllConnections();
    if (upstream.listening) await new Promise((resolve) => upstream.close(resolve));
    store?.close();
    rmSync(directory, { recursive: true, force: true });
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  gateway = createGateway({ databasePath: path, upstream: `http://127.0.0.1:${upstream.address().port}`, ...options });
  gateway.server.listen(0, '127.0.0.1');
  await once(gateway.server, 'listening');
  const origin = `http://127.0.0.1:${gateway.server.address().port}`;
  store = openStore(path);
  if (initialized) await store.createUser('operator', 'a-test-password');
  /** 通过正式接口登录；@param password 测试密码。 */
  async function login(password = 'a-test-password') {
    const challenge = store.createChallenge('0123', origin, 180);
    return fetch(`${origin}/auth/sessions`, {
      method: 'POST', headers: { origin, cookie: `${cookieNames(origin).challenge}=${challenge}` },
      body: new URLSearchParams({ username: 'operator', password, captcha: '0123' }),
    });
  }
  return { origin, store, login, databasePath: path };
}

test('anonymous pages redirect and anonymous APIs reject without contacting the app', async (t) => {
  const { origin } = await fixture(t);
  assert.equal((await fetch(origin, { redirect: 'manual' })).status, 303);
  const response = await fetch(`${origin}/api/sessions`);
  assert.equal(response.status, 401);
  assert.equal((await response.json()).error, 'AUTHENTICATION_REQUIRED');
  const login = await fetch(`${origin}/login`);
  assert.match(await login.text(), /衡枢/);
  const challenge = await fetch(`${origin}/auth/challenges`, { method: 'POST', headers: { origin } });
  assert.equal(challenge.status, 201);
  assert.equal(challenge.headers.get('content-type'), 'image/png');
  assert.match(challenge.headers.get('set-cookie'), /HttpOnly/);
  assert.equal(Buffer.from(await challenge.arrayBuffer()).subarray(1, 4).toString(), 'PNG');
});

test('login authenticates and logout immediately revokes subsequent requests', async (t) => {
  const { origin, login } = await fixture(t);
  const response = await login();
  assert.equal(response.status, 201);
  const cookie = response.headers.getSetCookie().find((value) => value.startsWith(cookieNames(origin).session + '='));
  assert.match(cookie, /HttpOnly; SameSite=Strict/);
  assert.equal(cookie.includes('Secure'), false);
  const headers = { cookie, origin };
  assert.equal((await (await fetch(`${origin}/auth/sessions/current`, { headers })).json()).username, 'operator');
  const page = await (await fetch(origin, { headers })).text();
  assert.match(page, /\/hengshu\/brand.js/);
  assert.match(page, /<title>衡枢<\/title>/);
  const exported = await (await fetch(`${origin}/api/export`, { headers })).text();
  assert.equal(exported, '<html><head></head><body>Pi Web user document</body></html>');
  assert.equal((await fetch(`${origin}/auth/sessions/current`, { method: 'DELETE', headers })).status, 204);
  assert.equal((await fetch(`${origin}/api/sessions`, { headers })).status, 401);
});

test('new logins expire after 30 days in both the browser and the database', async (t) => {
  const { origin, login, databasePath } = await fixture(t);
  const before = Date.now();
  const response = await login();
  const after = Date.now();
  assert.equal(response.status, 201);
  const cookie = response.headers.getSetCookie().find((value) => value.startsWith(cookieNames(origin).session + '='));
  assert.match(cookie, /; Max-Age=2592000;/);
  const database = new DatabaseSync(databasePath);
  const { expires_at: expiresAt } = database.prepare('SELECT expires_at FROM sessions').get();
  database.close();
  assert.ok(expiresAt >= before + 2_592_000_000);
  assert.ok(expiresAt <= after + 2_592_000_000);
});

test('an empty account database offers web registration and preserves the return target', async (t) => {
  const { origin } = await fixture(t, { initialized: false });
  const entry = await fetch(`${origin}/?session=chat-1`, { redirect: 'manual' });
  const destination = new URL(entry.headers.get('location'), origin);
  assert.equal(destination.pathname, '/register');
  assert.equal(destination.searchParams.get('next'), '/?session=chat-1');
  const login = await fetch(`${origin}/login`, { redirect: 'manual' });
  assert.equal(login.status, 303);
  assert.equal(new URL(login.headers.get('location'), origin).pathname, '/register');
  const page = await fetch(`${origin}/register`);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /创建首个账号/);
  assert.match(html, /name="confirmation"/);
  assert.match(html, /action="\/auth\/users"/);
});

test('first web registration signs in for 30 days and then closes registration', async (t) => {
  const { origin, store } = await fixture(t, { initialized: false });
  const credentials = { username: 'first', password: 'a-test-password', confirmation: 'a-test-password' };
  const response = await fetch(`${origin}/auth/users`, {
    method: 'POST', headers: { origin }, body: new URLSearchParams(credentials),
  });
  assert.equal(response.status, 201);
  const cookie = response.headers.getSetCookie().find((value) => value.startsWith(cookieNames(origin).session + '='));
  assert.match(cookie, /; Max-Age=2592000;/);
  assert.equal((await (await fetch(`${origin}/auth/sessions/current`, { headers: { cookie } })).json()).username, 'first');
  assert.equal((await store.verifyUser('first', 'a-test-password')).username, 'first');
  const closedPage = await fetch(`${origin}/register`, { redirect: 'manual' });
  assert.equal(closedPage.status, 303);
  assert.equal(new URL(closedPage.headers.get('location'), origin).pathname, '/login');
  const second = await fetch(`${origin}/auth/users`, {
    method: 'POST', headers: { origin }, body: new URLSearchParams({ ...credentials, username: 'second' }),
  });
  assert.equal(second.status, 409);
  assert.equal(await store.verifyUser('second', 'a-test-password'), undefined);
});

test('first registration rejects cross-site requests and invalid passwords without creating users', async (t) => {
  const { origin, store } = await fixture(t, { initialized: false });
  const unsupported = await fetch(`${origin}/auth/users`);
  assert.equal(unsupported.status, 405);
  assert.equal(unsupported.headers.get('allow'), 'POST');
  const credentials = { username: 'first', password: 'a-test-password', confirmation: 'a-test-password' };
  assert.equal((await fetch(`${origin}/auth/users`, { method: 'POST', headers: { origin: 'https://evil.test' },
    body: new URLSearchParams(credentials) })).status, 403);
  for (const values of [
    { ...credentials, confirmation: 'different-password' },
    { username: 'first', password: 'short', confirmation: 'short' },
    { ...credentials, username: ' first' },
  ]) {
    assert.equal((await fetch(`${origin}/auth/users`, {
      method: 'POST', headers: { origin }, body: new URLSearchParams(values),
    })).status, 422);
    assert.equal(store.hasUsers(), false);
  }
});

test('simultaneous first registration requests cannot open multiple accounts', async (t) => {
  const { origin, databasePath } = await fixture(t, { initialized: false });
  const responses = await Promise.all(['first', 'second', 'third'].map((username) => fetch(`${origin}/auth/users`, {
    method: 'POST', headers: { origin },
    body: new URLSearchParams({ username, password: 'a-test-password', confirmation: 'a-test-password' }),
  })));
  assert.deepEqual(responses.map((response) => response.status).sort(), [201, 409, 409]);
  const database = new DatabaseSync(databasePath);
  assert.equal(database.prepare('SELECT count(*) AS count FROM users').get().count, 1);
  assert.equal(database.prepare('SELECT count(*) AS count FROM sessions').get().count, 1);
  database.close();
});

test('forged origins and hosts fail, cookies are isolated by authority', async (t) => {
  const { origin } = await fixture(t);
  assert.equal((await fetch(`${origin}/auth/challenges`, { method: 'POST', headers: { origin: 'https://evil.test' } })).status, 403);
  assert.equal((await fetch(`${origin}/auth/challenges`, { method: 'POST' })).status, 403);
  // fetch 会规范化 Host，使用原始 HTTP 请求才能真正发送伪造的请求头。
  const status = await new Promise((resolve, reject) => {
    const request = httpRequest(`${origin}/login`, { headers: { host: 'evil.test' } }, (response) => {
      response.resume(); resolve(response.statusCode);
    });
    request.on('error', reject); request.end();
  });
  assert.equal(status, 403);
  assert.notEqual(cookieNames('http://localhost:30141').session, cookieNames('http://localhost:30142').session);
});

test('wrong passwords are generic, rate limited and consumed challenges cannot be replayed', async (t) => {
  const { origin, store, login } = await fixture(t);
  const response = await login('incorrect-password');
  assert.equal(response.status, 401);
  assert.equal((await response.json()).code, 'INVALID_CREDENTIALS');
  assert.equal((await login()).status, 429);
  const challenge = store.createChallenge('0123', origin, 180);
  const headers = { origin, cookie: `${cookieNames(origin).challenge}=${challenge}` };
  // 另一个独立接口测试验证码消费，认证限流不能让其生成第二个有效凭据。
  assert.equal((await fetch(`${origin}/auth/sessions`, { method: 'POST', headers,
    body: new URLSearchParams({ username: 'operator', password: 'a-test-password', captcha: '0123' }) })).status, 429);
});

test('proxy streams uploads, strips gateway credentials and closes old SSE after CLI password reset', async (t) => {
  const { origin, store, login } = await fixture(t);
  const response = await login();
  const cookie = response.headers.getSetCookie().find((value) => value.startsWith(cookieNames(origin).session + '='));
  const headers = { cookie, origin };
  const uploaded = await fetch(`${origin}/api/upload`, { method: 'POST', headers, body: 'upload-payload' });
  assert.equal(await uploaded.text(), 'upload-payload');
  const forwarded = await (await fetch(`${origin}/api/headers`, { headers: { ...headers, authorization: 'Bearer do-not-forward', 'x-forwarded-for': 'forged' } })).json();
  assert.equal(forwarded.cookie, undefined);
  assert.equal(forwarded.authorization, undefined);
  assert.notEqual(forwarded['x-forwarded-for'], 'forged');
  const stream = await fetch(`${origin}/api/events`, { headers, signal: AbortSignal.timeout(5000) });
  const reader = stream.body.getReader();
  assert.equal(new TextDecoder().decode((await reader.read()).value), 'data: first\n\n');
  await store.resetPassword('operator', 'new-test-password');
  try { assert.equal((await reader.read()).done, true); } catch (error) { assert.equal(error.name, 'TypeError'); }
  assert.equal((await fetch(`${origin}/api/sessions`, { headers })).status, 401);
});

test('external top-level session links preserve a safe return target through login', async (t) => {
  const { origin } = await fixture(t);
  const result = await new Promise((resolve, reject) => {
    const request = httpRequest(`${origin}/?session=example&cwd=%2Fworkspace`, { headers: {
      'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document',
    } }, (response) => { response.resume(); resolve(response); });
    request.on('error', reject); request.end();
  });
  assert.equal(result.statusCode, 303);
  const location = new URL(result.headers.location, origin);
  assert.equal(location.pathname, '/login');
  assert.equal(location.searchParams.get('next'), '/?session=example&cwd=%2Fworkspace');
});

test('long-running upstream work is not cut off by a proxy response timeout', { timeout: 40_000 }, async (t) => {
  const { origin, login } = await fixture(t);
  const signedIn = await login();
  const cookie = signedIn.headers.getSetCookie().find((value) => value.startsWith(cookieNames(origin).session + '='));
  const result = await fetch(`${origin}/api/slow`, { headers: { cookie }, signal: AbortSignal.timeout(38_000) });
  assert.equal(result.status, 200);
  assert.equal(await result.text(), 'completed');
});
