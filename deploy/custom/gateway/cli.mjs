#!/usr/bin/env node
/** 容器内账号管理；密码仅通过不回显的交互终端输入。 */
import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { openStore } from './store.mjs';

/** 读取并确认密码；无参数，必须使用交互终端。 */
async function readPassword() {
  if (!process.stdin.isTTY) throw new Error('请在交互终端执行 docker compose exec gateway node cli.mjs <create-user|reset-password> <用户名>');
  const sink = new Writable({
    /** 丢弃终端密码回显；@param _chunk 输出内容。@param _encoding 字符编码。@param callback 完成回调。 */
    write(_chunk, _encoding, callback) { callback(); },
  });
  const terminal = createInterface({ input: process.stdin, output: sink, terminal: true });
  const controller = new AbortController();
  terminal.once('SIGINT', () => controller.abort());
  terminal.once('close', () => controller.abort());
  try {
    process.stderr.write('密码：');
    const password = await terminal.question('', { signal: controller.signal });
    process.stderr.write('\n确认密码：');
    const confirmation = await terminal.question('', { signal: controller.signal });
    if (password !== confirmation) throw new Error('两次密码不一致');
    return password;
  } finally { terminal.close(); sink.destroy(); process.stderr.write('\n'); }
}

/** 执行账号创建或重置；无参数，读取命令行操作与用户名。 */
async function main() {
  const [action, username, ...extra] = process.argv.slice(2);
  if (!['create-user', 'reset-password'].includes(action) || !username || extra.length) {
    throw new Error('用法：node cli.mjs <create-user|reset-password> <用户名>');
  }
  const password = await readPassword();
  const store = openStore(process.env.HENGSHU_DATABASE_PATH ?? '/data/auth.sqlite');
  try {
    if (action === 'create-user') await store.createUser(username, password);
    else await store.resetPassword(username, password);
    console.log(action === 'create-user' ? '衡枢账号已创建。' : '密码已重置，该账号的旧会话已撤销。');
  } finally { store.close(); }
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
