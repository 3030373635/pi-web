/** 仅供 Docker 使用的衡枢认证入口。 */
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { isIP } from 'node:net';
import { pathToFileURL } from 'node:url';
import sharp from 'sharp';
import { createCaptchaCode, renderCaptcha } from './captcha.mjs';
import { renderAuthPage } from './page.mjs';
import { createProxy } from './proxy.mjs';
import { openStore } from './store.mjs';

/** 获取按公共源隔离的 Cookie 名；@param origin 公共源（包含端口）。 */
export function cookieNames(origin) {
  const suffix = createHash('sha256').update(origin).digest('hex').slice(0, 16);
  return { session: `hengshu_session_${suffix}`, challenge: `hengshu_challenge_${suffix}` };
}

/** 读取单个 Cookie；@param request HTTP 请求。@param name 精确 Cookie 名。 */
function readCookie(request, name) {
  return request.headers.cookie?.split(';').map((part) => part.trim())
    .find((part) => part.startsWith(name + '='))?.slice(name.length + 1);
}

/** 构造私有 Cookie；@param name Cookie 名。@param value 随机标识。@param seconds 有效秒数。@param origin 公共源。 */
function cookie(name, value, seconds, origin) {
  return `${name}=${value}; Path=/; Max-Age=${seconds}; HttpOnly; SameSite=Strict${origin.startsWith('https:') ? '; Secure' : ''}`;
}

/** 返回私有响应；@param response HTTP 响应。@param status 状态码。@param body 字符串、Buffer 或 JSON 对象。@param headers 附加头。 */
function reply(response, status, body = '', headers = {}) {
  const json = typeof body === 'object' && !Buffer.isBuffer(body);
  response.writeHead(status, { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff',
    'content-type': json ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8', ...headers });
  response.end(json ? JSON.stringify(body) : body);
}

/** 读取有上限的表单；@param request 登录请求。 */
async function readForm(request) {
  if (request.headers['content-type']?.split(';')[0] !== 'application/x-www-form-urlencoded') return undefined;
  let size = 0;
  const chunks = [];
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > 8192) { request.resume(); return undefined; }
    chunks.push(chunk);
  }
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
}

/** 验证部署的公共地址；@param value 可选公共源配置。 */
function parsePublicOrigin(value) {
  if (!value) return undefined;
  const parsed = new URL(value);
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password
    || parsed.pathname !== '/' || parsed.search || parsed.hash) throw new Error('HENGSHU_PUBLIC_ORIGIN 必须为完整 HTTP(S) 源地址');
  return parsed.origin;
}

/** 验证 Host 并决定外部源；@param request 当前请求。@param publicOrigin 可选固定公共源。 */
function requestOrigin(request, publicOrigin) {
  const host = request.headers.host;
  if (!host || /[\s/@\\,]/.test(host)) return undefined;
  let parsed;
  try { parsed = new URL(`${publicOrigin ? new URL(publicOrigin).protocol : 'http:'}//${host}`); } catch { return undefined; }
  if (publicOrigin) return parsed.host === new URL(publicOrigin).host ? publicOrigin : undefined;
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '');
  return hostname === 'localhost' || isIP(hostname) ? parsed.origin : undefined;
}

/** 限制认证完成后的返回地址；@param next 用户传入的目标。@param origin 本实例公共源。 */
function safeReturnPath(next, origin) {
  try {
    const target = new URL(next || '/', origin);
    return target.origin === origin && target.pathname === '/' ? target.pathname + target.search : '/';
  } catch { return '/'; }
}

/** 构建网关；@param options 数据库、上游、公共地址及会话期限。@returns HTTP server 与关闭方法。 */
export function createGateway(options) {
  const store = openStore(options.databasePath);
  const upstream = options.upstream ?? 'http://pi-web:30141';
  const publicOrigin = parsePublicOrigin(options.publicOrigin);
  // 新登录默认保留 30 天，浏览器 Cookie 与数据库使用相同的绝对有效期。
  const sessionSeconds = Number(options.sessionSeconds ?? 30 * 86400);
  if (!Number.isSafeInteger(sessionSeconds) || sessionSeconds < 1 || sessionSeconds > 30 * 86400) {
    store.close(); throw new Error('HENGSHU_SESSION_SECONDS 必须为 1–2592000');
  }
  const proxy = createProxy(upstream, store);
  const assets = new Map();
  const logo = readFileSync(new URL('./public/logo.png', import.meta.url));
  let checks = 0;
  let failures = 0;
  let blockedUntil = 0;
  let lastFailure = 0;
  let challengeWindow = 0;
  let challengeRequests = 0;

  /** 获取图标或脚本资源；@param path 精确请求路径。 */
  async function readAsset(path) {
    if (assets.has(path)) return assets.get(path);
    let body;
    let type;
    const imageSizes = { '/icons/apple-touch-icon.png': 180, '/icons/icon-192.png': 192, '/icons/icon-512.png': 512, '/favicon.ico': 32 };
    if (imageSizes[path]) {
      body = await sharp(logo).resize(imageSizes[path], imageSizes[path], { kernel: 'nearest' }).png().toBuffer();
      type = 'image/png';
    } else if (path === '/hengshu/logo.png') { body = logo; type = 'image/png'; }
    else if (path === '/hengshu/brand.js' || path === '/hengshu/brand.css') {
      body = readFileSync(new URL(`./public/${path.split('/').at(-1)}`, import.meta.url));
      type = path.endsWith('.js') ? 'application/javascript; charset=utf-8' : 'text/css; charset=utf-8';
    } else return undefined;
    const asset = { body, type };
    assets.set(path, asset);
    return asset;
  }

  /** 请求处理；@param request 浏览器请求。@param response 浏览器响应。 */
  async function handle(request, response) {
    // 健康检查只返回存活状态，不检查或暴露账号数据。
    if (request.url === '/healthz' && request.method === 'GET') return reply(response, 200, { ok: true });
    const origin = requestOrigin(request, publicOrigin);
    if (!origin) return reply(response, 403, { error: 'UNTRUSTED_HOST' });
    const url = new URL(request.url, origin);
    // 禁止 absolute-form 或 // 路径被代理解释为其他目标。
    if (!request.url.startsWith('/') || request.url.startsWith('//') || url.origin !== origin) return reply(response, 400, { error: 'INVALID_URL' });
    const names = cookieNames(origin);
    const token = readCookie(request, names.session);
    const user = store.readSession(token, origin);
    const safe = request.method === 'GET' || request.method === 'HEAD';
    const entryNavigation = safe && ['/', '/login', '/register'].includes(url.pathname)
      && request.headers['sec-fetch-mode'] === 'navigate' && request.headers['sec-fetch-dest'] === 'document';
    if ((!safe && request.headers.origin !== origin)
      || (!entryNavigation && (request.headers['sec-fetch-site'] === 'cross-site'
        || (request.headers.origin && request.headers.origin !== origin)))) return reply(response, 403, { error: 'UNTRUSTED_ORIGIN' });

    if (safe) {
      const asset = await readAsset(url.pathname);
      if (asset) return reply(response, 200, request.method === 'HEAD' ? '' : asset.body, { 'content-type': asset.type });
      if (url.pathname === '/manifest.webmanifest') return reply(response, 200, {
        id: '/', name: '衡枢', short_name: '衡枢', description: '衡枢智能体工作平台', start_url: '/', scope: '/',
        display: 'standalone', lang: 'zh-CN', background_color: '#fafbf7', theme_color: '#285443',
        icons: [192, 512].map((size) => ({ src: `/icons/icon-${size}.png`, sizes: `${size}x${size}`, type: 'image/png', purpose: 'any' })),
      }, { 'content-type': 'application/manifest+json' });
      if (url.pathname === '/offline.html') return reply(response, 200,
        '<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>衡枢离线</title><body><h1>衡枢暂时无法连接</h1><p>请恢复网络连接后重试。</p><a href="/">重新连接</a></body></html>',
        { 'content-type': 'text/html; charset=utf-8' });
      if (url.pathname === '/login' || url.pathname === '/register') {
        const next = safeReturnPath(url.searchParams.get('next'), origin);
        if (user) return reply(response, 303, '', { location: next });
        const continuation = next === '/' ? '' : `?next=${encodeURIComponent(next)}`;
        const registering = url.pathname === '/register';
        const initialized = store.hasUsers();
        if (!initialized && !registering) return reply(response, 303, '', { location: '/register' + continuation });
        if (initialized && registering) return reply(response, 303, '', { location: '/login' + continuation });
        const nonce = randomBytes(18).toString('base64');
        return reply(response, 200, request.method === 'HEAD' ? '' : renderAuthPage(nonce, registering ? 'register' : 'login', next), {
          'content-type': 'text/html; charset=utf-8',
          'content-security-policy': `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; img-src 'self' blob:; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
          'referrer-policy': 'same-origin',
        });
      }
      if (url.pathname === '/sw.js') {
        const result = await fetch(new URL('/sw.js', upstream), { signal: AbortSignal.timeout(10000) });
        let worker = await result.text();
        if (!result.ok || !worker.includes('const CACHE_PREFIX = "pi-web";')) throw new Error('上游 Service Worker 已变化，请检查品牌缓存适配');
        worker = worker.replace('const CACHE_PREFIX = "pi-web";', 'const CACHE_PREFIX = "pi-web-hengshu-1";')
          .replace('key.startsWith(`${CACHE_PREFIX}-`)', 'key.startsWith("pi-web-")');
        return reply(response, 200, request.method === 'HEAD' ? '' : worker,
          { 'content-type': 'application/javascript', 'service-worker-allowed': '/' });
      }
    }

    if (url.pathname === '/auth/challenges' && request.method === 'POST') {
      if (Date.now() - challengeWindow > 60_000) { challengeWindow = Date.now(); challengeRequests = 0; }
      if (++challengeRequests > 120) return reply(response, 429, { error: 'RATE_LIMITED' }, { 'retry-after': '60' });
      const answer = createCaptchaCode();
      const previous = readCookie(request, names.challenge);
      if (previous) store.consumeChallenge(previous, '', origin);
      const challenge = store.createChallenge(answer, origin, 180);
      if (!challenge) return reply(response, 429, { error: 'RATE_LIMITED' }, { 'retry-after': '60' });
      return reply(response, 201, await renderCaptcha(answer),
        { 'content-type': 'image/png', 'set-cookie': cookie(names.challenge, challenge, 180, origin) });
    }

    if (url.pathname === '/auth/users') {
      if (request.method !== 'POST') return reply(response, 405, { error: 'METHOD_NOT_ALLOWED' }, { allow: 'POST' });
      if (store.hasUsers()) return reply(response, 409, { error: 'REGISTRATION_CLOSED' });
      const form = await readForm(request);
      if (!form) return reply(response, 400, { error: 'INVALID_FORM' });
      if (!form.get('password') || form.get('password') !== form.get('confirmation')) {
        return reply(response, 422, { error: 'INVALID_CREDENTIALS' });
      }
      if (checks >= 4) return reply(response, 429, { error: 'RATE_LIMITED' }, { 'retry-after': '1' });
      checks++;
      let created;
      try {
        created = await store.createFirstUser(form.get('username'), form.get('password'));
      } catch (error) {
        if (error instanceof TypeError) return reply(response, 422, { error: 'INVALID_CREDENTIALS' });
        throw error;
      } finally { checks--; }
      if (!created) return reply(response, 409, { error: 'REGISTRATION_CLOSED' });
      const session = store.createSession(created.id, origin, sessionSeconds);
      return reply(response, 201, { username: created.username }, {
        'set-cookie': cookie(names.session, session, sessionSeconds, origin),
      });
    }

    if (url.pathname === '/auth/sessions' && request.method === 'POST') {
      const form = await readForm(request);
      if (!form) return reply(response, 400, { error: 'INVALID_FORM' });
      if (Date.now() - lastFailure > 5 * 60_000) failures = 0;
      if (Date.now() < blockedUntil || checks >= 4) return reply(response, 429, { error: 'RATE_LIMITED' },
        { 'retry-after': String(Math.max(1, Math.ceil((blockedUntil - Date.now()) / 1000))) });
      const validChallenge = store.consumeChallenge(readCookie(request, names.challenge), form.get('captcha'), origin);
      if (!validChallenge) return reply(response, 401, { code: 'INVALID_CAPTCHA' });
      const username = form.get('username');
      const password = form.get('password');
      if (!username || username.length > 80 || !password || Buffer.byteLength(password) > 1024) {
        return reply(response, 401, { code: 'INVALID_CREDENTIALS' });
      }
      checks++;
      let verified;
      try { verified = await store.verifyUser(username, password); } finally { checks--; }
      if (!verified) {
        lastFailure = Date.now();
        blockedUntil = lastFailure + Math.min(60_000, 1000 * 2 ** Math.min(failures++, 6));
        return reply(response, 401, { code: 'INVALID_CREDENTIALS' });
      }
      const session = store.createSession(verified.id, origin, sessionSeconds);
      return reply(response, 201, { username: verified.username }, { 'set-cookie': [
        cookie(names.session, session, sessionSeconds, origin), cookie(names.challenge, '', 0, origin),
      ] });
    }

    if (url.pathname === '/auth/sessions/current') {
      if (request.method === 'GET') return reply(response, user ? 200 : 401,
        user ? { username: user.username } : { error: 'AUTHENTICATION_REQUIRED', initialized: store.hasUsers() });
      if (request.method === 'DELETE') {
        store.deleteSession(token);
        return reply(response, 204, '', { 'set-cookie': cookie(names.session, '', 0, origin) });
      }
      return reply(response, 405, { error: 'METHOD_NOT_ALLOWED' }, { allow: 'GET, DELETE' });
    }
    if (url.pathname.startsWith('/auth/') || url.pathname.startsWith('/hengshu/')) return reply(response, 404, { error: 'NOT_FOUND' });
    if (!user) {
      if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/_next/')) return reply(response, 401, { error: 'AUTHENTICATION_REQUIRED' });
      const next = url.pathname === '/' && url.search ? `?next=${encodeURIComponent('/' + url.search)}` : '';
      return reply(response, 303, '', { location: (store.hasUsers() ? '/login' : '/register') + next });
    }
    proxy.forward(request, response, { token, origin });
  }

  const server = createServer((request, response) => {
    handle(request, response).catch((error) => {
      console.error('[衡枢网关]', error.message);
      if (!response.headersSent) reply(response, 500, { error: 'INTERNAL_ERROR' });
      else response.destroy();
    });
  });
  server.requestTimeout = 120_000;
  server.on('upgrade', (_request, socket) => socket.destroy());
  const cleanup = setInterval(() => store.prune(), 60_000);
  cleanup.unref();
  return {
    server,
    /** 停止代理及数据库；无参数。 */
    async close() {
      clearInterval(cleanup); proxy.close(); server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve)); store.close();
    },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const gateway = createGateway({
    databasePath: process.env.HENGSHU_DATABASE_PATH ?? '/data/auth.sqlite',
    upstream: process.env.HENGSHU_UPSTREAM ?? 'http://pi-web:30141',
    publicOrigin: process.env.HENGSHU_PUBLIC_ORIGIN,
    sessionSeconds: process.env.HENGSHU_SESSION_SECONDS,
  });
  gateway.server.listen(Number(process.env.PORT ?? 30141), '0.0.0.0', () => console.log('衡枢登录网关已启动'));
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { void gateway.close(); });
}
