import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

test('browser title remains branded when React writes the native title after hydration', () => {
  let actualTitle = '衡枢';
  const observers = [];
  class Document {}
  Object.defineProperty(Document.prototype, 'title', {
    configurable: true,
    /** 模拟浏览器原生标题读值；无参数。 */
    get() { return actualTitle; },
    /** 模拟浏览器原生标题写入；@param value 标题文字。 */
    set(value) { actualTitle = value; },
  });
  const document = new Document();
  document.readyState = 'loading';
  document.head = {};
  document.addEventListener = () => {};
  class MutationObserver {
    /** 捕获原生标题的观察回调；@param callback DOM 变动回调。 */
    constructor(callback) { observers.push(callback); }
    /** 此用例无需真实 DOM 树；无参数。 */
    observe() {}
  }
  runInNewContext(readFileSync(new URL('./public/brand.js', import.meta.url), 'utf8'), { document, Document, MutationObserver });
  document.title = '项目 - Pi Web';
  assert.equal(document.title, '项目 - Pi Web');
  assert.equal(actualTitle, '项目 - 衡枢');
  // React 元数据直接更新原生标题，绕开实例上的属性适配器。
  Object.getOwnPropertyDescriptor(Document.prototype, 'title').set.call(document, '项目 - Pi Web');
  for (const observer of observers) observer([]);
  assert.equal(actualTitle, '项目 - 衡枢');
  assert.equal(document.title, '项目 - Pi Web');
});

test('logout preserves browser drafts and returns to the original chat', async () => {
  const elements = new Map();
  const listeners = new Map();
  class Element {
    children = [];
    events = new Map();
    /** 追加 DOM 子元素；@param children 待追加的控件。 */
    append(...children) { this.children.push(...children); for (const child of children) child.parentElement = this; }
    /** 捕获浏览器事件处理器；@param name 事件名。@param callback 处理器。 */
    addEventListener(name, callback) { this.events.set(name, callback); }
    /** 查询账号名控件；无参数。 */
    querySelector() { return this.children.find((child) => child.className === 'hengshu-account-name') ?? null; }
  }
  const sidebar = new Element();
  class Document {
    title = 'Pi Web';
    readyState = 'loading';
    head = {};
    body = {};
    /** 挂载时返回侧栏；@param id 元素 ID。 */
    getElementById(id) { return id === 'session-sidebar' ? sidebar : null; }
    /** 创建控件；@param tag 元素标签。 */
    createElement(tag) { const element = new Element(); elements.set(tag, element); return element; }
    /** 用例中不包含其他品牌区域；无参数。 */
    querySelector() { return null; }
    /** 用例中不包含其他品牌区域；无参数。 */
    querySelectorAll() { return []; }
    /** 捕获页面就绪事件；@param name 事件名。@param callback 处理器。 */
    addEventListener(name, callback) { listeners.set(name, callback); }
  }
  Object.defineProperty(Document.prototype, 'title', {
    /** 原生标题接口；无参数。 */
    get() { return this.nativeTitle ?? ''; },
    /** 原生标题接口；@param value 标题。 */
    set(value) { this.nativeTitle = value; },
  });
  class MutationObserver {
    /** 本用例只验证退出事件，不触发 DOM 观察器；无参数。 */
    observe() {}
  }
  const storage = {
    'pi-web:draft:chat-1': '{"text":"未发送的草稿"}',
    'pi-web:appearance': 'dark',
    /** 模拟浏览器存储删除；@param key 存储键。 */
    removeItem(key) { delete this[key]; },
  };
  let destination;
  const requests = [];
  const context = {
    document: new Document(), Document, MutationObserver, navigator: {}, URL, Node: { TEXT_NODE: 3 },
    localStorage: storage,
    location: { href: 'http://localhost/?session=chat-1', origin: 'http://localhost', search: '?session=chat-1',
      /** 捕获页面跳转；@param target 跳转地址。 */
      replace(target) { destination = target; },
    },
    /** 返回可验证的登录及退出响应；@param path 请求路径。@param options 请求选项。 */
    async fetch(path, options) { requests.push([path, options?.method]); return { ok: true, status: 200, json: async () => ({ username: 'operator' }) }; },
    /** 本用例无需窗口事件；无参数。 */
    addEventListener() {},
    /** 不创建真实轮询计时器；无参数。 */
    setInterval() {},
  };
  context.window = context;
  runInNewContext(readFileSync(new URL('./public/brand.js', import.meta.url), 'utf8'), context);
  listeners.get('DOMContentLoaded')();
  await new Promise((resolve) => setImmediate(resolve));
  await elements.get('button').events.get('click')();
  assert.equal(storage['pi-web:draft:chat-1'], '{"text":"未发送的草稿"}');
  assert.equal(storage['pi-web:appearance'], 'dark');
  assert.deepEqual(requests.filter(([, method]) => method === 'DELETE'), [['/auth/sessions/current', 'DELETE']]);
  const target = new URL(destination, 'http://localhost');
  assert.equal(target.pathname, '/login');
  assert.equal(target.searchParams.get('next'), '/?session=chat-1');
});
