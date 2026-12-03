/** 已有衡枢登录与首次注册页面的 Docker 适配；源码许可见 LICENSE.reference。 */
import { readFileSync } from 'node:fs';
const pages = {
  login: readFileSync(new URL('./public/login.html', import.meta.url), 'utf8'),
  register: readFileSync(new URL('./public/register.html', import.meta.url), 'utf8'),
};

/** 渲染认证页；@param nonce 本次响应的 CSP 随机值。@param mode 登录或首次注册页面。@param returnPath 已通过同源校验的聊天返回路径。 */
export function renderAuthPage(nonce, mode, returnPath = '/') {
  // 编码后再嵌入脚本，避免查询参数中的引号或 HTML 被当作页面代码。
  return pages[mode].replaceAll('HENGSHU_CSP_NONCE', nonce)
    .replaceAll('HENGSHU_RETURN_PATH', encodeURIComponent(returnPath));
}
