import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { renderAuthPage } from './page.mjs';

/** 执行实际注册页面的提交脚本；@param html 渲染后的页面。@param search 浏览器查询参数。 */
async function submitRegistration(html, search) {
  const elements = new Map();
  const requests = [];
  let destination;
  /** 提供脚本需要的表单 DOM；@param id 元素 ID。 */
  function element(id) {
    if (!elements.has(id)) elements.set(id, {
      id, value: 'a-test-password', disabled: false, dataset: {}, events: new Map(),
      action: html.match(/<form\b[^>]*action="([^"]+)"/)[1],
      /** 捕获表单事件；@param name 事件名。@param callback 处理器。 */
      addEventListener(name, callback) { this.events.set(name, callback); },
      /** 提供密码显隐图标；无参数。 */
      querySelector() { return { setAttribute() {} }; },
      /** 此用例无需焦点变化；无参数。 */
      focus() {},
    });
    return elements.get(id);
  }
  class FormData extends Map {
    /** 提供首个账号的表单字段；无参数。 */
    constructor() { super([['username', 'first'], ['password', 'a-test-password'], ['confirmation', 'a-test-password']]); }
  }
  runInNewContext(html.match(/<script\b[^>]*>([\s\S]*?)<\/script>/)[1], {
    document: { getElementById: element }, URL, URLSearchParams, FormData,
    window: { location: { search, origin: 'http://localhost',
      /** 捕获提交成功后的跳转；@param target 跳转地址。 */
      replace(target) { destination = target; },
    } },
    /** 模拟已经成功创建账号的 HTTP 响应；@param path 请求路径。@param options 请求选项。 */
    async fetch(path, options) { requests.push({ path, method: options.method }); return { status: 201 }; },
  });
  await element('auth-form').events.get('submit')({ preventDefault() {} });
  return { destination, requests };
}

test('successful registration cannot be reported as failed by an invalid next URL', async () => {
  const result = await submitRegistration(renderAuthPage('nonce', 'register', '/'), '?next=http%3A%2F%2F%5B');
  assert.equal(result.destination, '/');
  assert.deepEqual(result.requests, [{ path: '/auth/users', method: 'POST' }]);
});

test('registration uses the validated chat target supplied by the server', async () => {
  const result = await submitRegistration(renderAuthPage('nonce', 'register', '/?session=chat-1'), '?next=https://evil.test');
  assert.equal(result.destination, '/?session=chat-1');
});

test('quotes in a chat return target do not break the inline registration script', async () => {
  const result = await submitRegistration(renderAuthPage('nonce', 'register', "/?session=chat-1&note='"), '');
  assert.equal(result.destination, "/?session=chat-1&note='");
});
