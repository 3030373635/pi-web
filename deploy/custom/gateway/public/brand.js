/* Docker 独立品牌层：保留 React 子树、用户内容及技术标识。 */
(() => {
  const titleProperty = Object.getOwnPropertyDescriptor(Document.prototype, 'title');
  let logicalTitle = document.title;
  // 上游会观察标题并恢复其期望值；保留逻辑读值，仅转换浏览器实际显示的标题。
  Object.defineProperty(document, 'title', {
    configurable: true,
    /** 返回上游最近写入的标题；无参数。 */
    get() { return logicalTitle || titleProperty.get.call(document); },
    /** 设置浏览器品牌标题；@param value 上游逻辑标题。 */
    set(value) {
      logicalTitle = String(value);
      titleProperty.set.call(document, logicalTitle.replace(/(?:Pi Web|pi-web)$/i, '衡枢'));
    },
  });
  // React 元数据也会直接更新 <title> 文本；只修正原生显示值，不改逻辑读值。
  const titleObserver = new MutationObserver(() => {
    const actual = titleProperty.get.call(document);
    const desired = (logicalTitle || actual).replace(/(?:Pi Web|pi-web)$/i, '衡枢');
    if (actual !== desired) titleProperty.set.call(document, desired);
  });
  titleObserver.observe(document.head, { subtree: true, childList: true, characterData: true });

  const protectedContent = 'script,style,pre,code,input,textarea,[contenteditable],.transcript-rows,[data-message-role],[data-message-text],.xterm,.file-viewer,.extension-custom-panel,.settings-code-editor,.config-sidebar-item,.config-sidebar-text,.config-detail-title,.skill-name-value,.project-trust-mcp-server-name';
  const chromeRoots = '.new-session-brand,.sidebar-header,.settings-dialog-surface,.notice-shelf,.project-trust-dialog,[role="dialog"],button[title],button[aria-label]';
  let queued = false;
  let account;
  let username = '';

  /** 替换产品名，保留路径、包名和命令；@param value 界面文案。 */
  function brandText(value) {
    return value.replace(/(^|[^\w./@-])(?:pi[ -]web|pi)(?=$|[^\w./@-])/gi, '$1衡枢');
  }

  /** 修改单个已确定的产品文本节点；@param node 文本节点。 */
  function replaceText(node) {
    if (node.parentElement?.closest(protectedContent)) return;
    // 单独的名称可能属于用户模型、MCP 或插件；只有已知品牌区域允许改写。
    if (/^(?:pi|pi[ -]web)$/i.test(node.data.trim())
      && !node.parentElement?.closest('.new-session-brand,.sidebar-brand')) return;
    const branded = brandText(node.data);
    if (branded !== node.data) node.data = branded;
  }

  /** 渲染独立账号控件；无参数。 */
  function mountAccount() {
    const sidebar = document.getElementById('session-sidebar');
    if (!sidebar) return;
    if (!account) {
      account = document.createElement('div');
      account.id = 'hengshu-account';
      const label = document.createElement('span');
      label.className = 'hengshu-account-name';
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = '退出登录';
      button.addEventListener('click', async () => {
        button.disabled = true;
        try {
          const response = await fetch('/auth/sessions/current', { method: 'DELETE' });
          if (!response.ok) throw new Error('退出失败');
          // 登录只控制访问，不清理聊天草稿；重新登录后返回原会话位置。
          window.location.replace('/login?next=' + encodeURIComponent('/' + window.location.search));
        } catch { button.textContent = '退出失败，重试'; button.disabled = false; }
      });
      account.append(label, button);
    }
    if (account.parentElement !== sidebar) sidebar.append(account);
    const label = account.querySelector('.hengshu-account-name');
    if (label.textContent !== username) label.textContent = username;
  }

  /** 同步明确的界面品牌区域；无参数。 */
  function updateChrome() {
    queued = false;
    for (const root of document.querySelectorAll(chromeRoots)) {
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      while (walker.nextNode()) replaceText(walker.currentNode);
      for (const element of [root, ...root.querySelectorAll('[aria-label],[title]')]) {
        if (element.closest(protectedContent)) continue;
        for (const name of ['aria-label', 'title']) {
          const value = element.getAttribute(name);
          if (value && brandText(value) !== value) element.setAttribute(name, brandText(value));
        }
      }
    }
    const header = document.querySelector('.sidebar-header');
    if (header && !header.querySelector('.sidebar-brand,.hengshu-header-brand')) {
      const brand = document.createElement('span');
      brand.className = 'hengshu-header-brand';
      brand.setAttribute('aria-label', '衡枢');
      header.prepend(brand);
    }
    for (const image of document.querySelectorAll('.new-session-logo')) {
      if (image.getAttribute('src') !== '/hengshu/logo.png') {
        image.removeAttribute('srcset'); image.setAttribute('src', '/hengshu/logo.png');
      }
    }
    const engineVersion = document.querySelector('.new-session-meta-pi');
    if (engineVersion?.firstChild?.nodeType === Node.TEXT_NODE) {
      const text = engineVersion.firstChild;
      const value = text.data.replace(/^pi\s*v/i, '衡枢 v');
      if (text.data !== value) text.data = value;
    }
    mountAccount();
  }

  /** 将一轮 DOM 变动合并处理；无参数。 */
  function scheduleUpdate() {
    if (queued) return;
    queued = true;
    requestAnimationFrame(updateChrome);
  }

  /** 初始化品牌与会话状态；无参数。 */
  async function start() {
    updateChrome();
    const observer = new MutationObserver((records) => {
      if (records.some((record) => !record.target.parentElement?.closest(protectedContent))) scheduleUpdate();
    });
    observer.observe(document.body, { subtree: true, childList: true, characterData: true });
    const nativeFetch = window.fetch.bind(window);
    let checking = false;
    /** 检查会话并恢复登录入口；无参数。 */
    async function checkSession() {
      if (checking) return;
      checking = true;
      try {
        const response = await nativeFetch('/auth/sessions/current');
        if (response.status === 401) {
          window.location.replace('/login?next=' + encodeURIComponent('/' + window.location.search));
          return;
        }
        username = (await response.json()).username ?? '';
        mountAccount();
      } catch { /* 暂时断网不清除界面；网关仍负责每次请求的认证。 */ }
      finally { checking = false; }
    }
    /** 保留 fetch 行为，只观察同源 API 的认证失效；@param args 原始 fetch 参数。 */
    window.fetch = async (...args) => {
      const response = await nativeFetch(...args);
      const url = new URL(typeof args[0] === 'string' || args[0] instanceof URL ? args[0] : args[0].url, window.location.href);
      if (response.status === 401 && url.origin === window.location.origin && url.pathname.startsWith('/api/')) void checkSession();
      return response;
    };
    window.addEventListener('focus', () => { void checkSession(); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) void checkSession(); });
    setInterval(() => { if (!document.hidden) void checkSession(); }, 60_000);
    await checkSession();
    // 当前缓存由 Service Worker 的 install/activate 管理，不删除其离线页。
    if ('serviceWorker' in navigator) void navigator.serviceWorker.getRegistration().then((registration) => registration?.update()).catch(() => {});
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => { void start(); }, { once: true });
  else void start();
})();
