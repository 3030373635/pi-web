/** 受认证保护的流式代理；只有应用根页面允许品牌注入。 */
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { brotliDecompressSync, gunzipSync, inflateSync } from 'node:zlib';

const hopHeaders = ['connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'transfer-encoding', 'upgrade'];

/** 删除逐跳头；@param input 原始 HTTP 头。 */
function cleanHeaders(input) {
  const headers = { ...input };
  const connectionHeaders = String(headers.connection ?? '').split(',').map((name) => name.trim().toLowerCase());
  for (const name of [...hopHeaders, ...connectionHeaders]) delete headers[name];
  return headers;
}

/** 创建代理与活动连接管理器；@param upstream 固定的上游地址。@param store 认证数据库。 */
export function createProxy(upstream, store) {
  const target = new URL(upstream);
  if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password || target.pathname !== '/') {
    throw new Error('HENGSHU_UPSTREAM 必须为不含路径和凭据的 HTTP 地址');
  }
  const active = new Set();
  const timer = setInterval(() => {
    for (const connection of active) {
      if (!store.readSession(connection.token, connection.origin)) connection.abort();
    }
  }, 1000);
  timer.unref();

  return {
    /** 转发请求；@param request 浏览器请求。@param response 浏览器响应。@param auth 已验证会话。 */
    forward(request, response, auth) {
      const pathname = new URL(request.url, auth.origin).pathname;
      const root = pathname === '/';
      const headers = cleanHeaders(request.headers);
      for (const name of Object.keys(headers)) {
        if (name.startsWith('x-forwarded-') || ['authorization', 'forwarded', 'cookie'].includes(name)) delete headers[name];
      }
      headers.host = target.host;
      if (request.headers.origin) headers.origin = target.origin;
      headers['x-forwarded-proto'] = new URL(auth.origin).protocol.slice(0, -1);
      headers['x-forwarded-for'] = request.socket.remoteAddress;
      if (root) {
        headers['accept-encoding'] = 'identity';
        delete headers['if-none-match'];
        delete headers['if-modified-since'];
      }
      const send = target.protocol === 'https:' ? httpsRequest : httpRequest;
      const outgoing = send(target, { method: request.method, path: request.url, headers });
      const connection = {
        ...auth,
        /** 关闭已撤销凭据对应的上下游连接；无参数。 */
        abort() { outgoing.destroy(); response.destroy(); },
      };
      active.add(connection);
      response.once('close', () => { active.delete(connection); outgoing.destroy(); });
      request.once('aborted', () => outgoing.destroy());
      outgoing.once('socket', (socket) => {
        if (!socket.connecting) return;
        // 只限制连接建立；安装技能等请求由上游业务自身的超时控制。
        const connecting = setTimeout(() => outgoing.destroy(new Error('Upstream connection timed out')), 10_000);
        connecting.unref();
        socket.once(target.protocol === 'https:' ? 'secureConnect' : 'connect', () => clearTimeout(connecting));
        socket.once('close', () => clearTimeout(connecting));
      });
      outgoing.once('error', () => {
        if (response.destroyed) return;
        if (response.headersSent) response.destroy();
        else { response.writeHead(502, { 'cache-control': 'no-store' }); response.end('上游服务暂时不可用'); }
      });
      outgoing.once('response', (incoming) => {
        // 响应头到达后取消超时，允许 SSE 长时间无事件。
        incoming.once('error', () => response.destroy());
        const responseHeaders = cleanHeaders(incoming.headers);
        if (responseHeaders.location) {
          const location = new URL(responseHeaders.location, target);
          if (location.origin === target.origin) responseHeaders.location = auth.origin + location.pathname + location.search + location.hash;
        }
        // 上游不再负责浏览器认证，不能向客户端写入它的会话 Cookie。
        delete responseHeaders['set-cookie'];
        if (!pathname.startsWith('/_next/static/')) responseHeaders['cache-control'] = 'no-store';
        if (!root || incoming.statusCode !== 200 || !String(responseHeaders['content-type']).includes('text/html') || request.method === 'HEAD') {
          response.writeHead(incoming.statusCode, responseHeaders);
          incoming.pipe(response);
          return;
        }
        const chunks = [];
        let length = 0;
        incoming.on('data', (chunk) => {
          length += chunk.length;
          if (length > 4 * 1024 * 1024) outgoing.destroy(new Error('App HTML too large'));
          else chunks.push(chunk);
        });
        incoming.once('end', () => {
          if (response.destroyed) return;
          try {
            let body = Buffer.concat(chunks);
            const encoding = responseHeaders['content-encoding'];
            const decompress = { gzip: gunzipSync, deflate: inflateSync, br: brotliDecompressSync }[encoding];
            if (encoding && !decompress) throw new Error('Unsupported HTML encoding');
            if (decompress) body = decompress(body, { maxOutputLength: 4 * 1024 * 1024 });
            const html = body.toString('utf8').replace(/<head>/i,
              '<head><script src="/hengshu/brand.js"></script><link rel="stylesheet" href="/hengshu/brand.css">')
              .replace(/<title>Pi Web<\/title>/i, '<title>衡枢</title>');
            for (const name of ['content-length', 'content-encoding', 'etag', 'content-md5']) delete responseHeaders[name];
            response.writeHead(200, responseHeaders);
            response.end(html);
          } catch {
            response.writeHead(502, { 'cache-control': 'no-store' });
            response.end('无法加载应用页面');
          }
        });
      });
      request.pipe(outgoing);
    },

    /** 终止代理与清理计时器；无参数。 */
    close() { clearInterval(timer); for (const connection of active) connection.abort(); },
  };
}
