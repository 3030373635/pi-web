/** 已有衡枢登录页面的 Docker 适配；源码许可见 LICENSE.reference。 */
import { readFileSync } from 'node:fs';
const loginPage = readFileSync(new URL('./public/login.html', import.meta.url), 'utf8');

/** 渲染登录页；@param nonce 本次响应的 CSP 随机值。@param initialized 是否存在账号。 */
export function renderLoginPage(nonce, initialized) {
  const page = loginPage.replaceAll('HENGSHU_CSP_NONCE', nonce);
  return initialized ? page : page.replace('欢迎回来', '请先创建账号')
    .replace('id="error" role="status" aria-live="polite"></p>',
      'id="error" role="status" aria-live="polite">请联系管理员创建登录账号。</p>');
}
