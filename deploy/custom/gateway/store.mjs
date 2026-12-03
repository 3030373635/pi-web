/** Docker 网关独立账号库；不向 Agent 暴露账号或会话凭据。 */
import { argon2, createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { closeSync, mkdirSync, openSync } from 'node:fs';
import { dirname, isAbsolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';

const derive = promisify(argon2);
const hashPrefix = '$argon2id$v=19$m=19456,t=2,p=1$';
export const minimumPasswordLength = 8;

/** 计算凭据摘要；@param value 随机会话标识或验证码。 */
function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

/** 异步派生密码；@param password 明文密码。@param salt 随机盐。 */
async function hashPassword(password, salt) {
  return derive('argon2id', {
    message: password, nonce: salt, parallelism: 1, memory: 19456, passes: 2, tagLength: 32,
  });
}

/** 校验新账号；@param username 登录名。@param password 仅在内存处理的密码。 */
async function preparePassword(username, password) {
  if (typeof username !== 'string' || username.trim() !== username || !username || username.length > 80) {
    throw new TypeError('用户名须为 1–80 个字符，首尾不能有空格');
  }
  if (typeof password !== 'string' || [...password].length < 8 || Buffer.byteLength(password) > 1024) {
    throw new TypeError('密码至少 8 个字符，最多 1024 个 UTF-8 字节');
  }
  const salt = randomBytes(16);
  const hash = await hashPassword(password, salt);
  return hashPrefix + salt.toString('base64') + '$' + hash.toString('base64');
}

/** 打开独立 SQLite；@param databasePath 账号库绝对路径。@returns 账号与会话操作。 */
export function openStore(databasePath) {
  if (!isAbsolute(databasePath)) throw new Error('账号数据库必须使用绝对路径');
  mkdirSync(dirname(databasePath), { recursive: true, mode: 0o700 });
  closeSync(openSync(databasePath, 'a', 0o600));
  const database = new DatabaseSync(databasePath, { timeout: 5000 });
  // WAL 允许 CLI 重置密码与网关读取会话并行，外键保证删除用户时清理会话。
  database.exec(`PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL, created_at INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
      origin TEXT NOT NULL, expires_at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX IF NOT EXISTS sessions_user ON sessions(user_id);
    CREATE TABLE IF NOT EXISTS challenges (
      token_hash TEXT PRIMARY KEY, answer_hash TEXT NOT NULL,
      origin TEXT NOT NULL, expires_at INTEGER NOT NULL
    ) STRICT;
  `);

  return {
    /** 判断是否已初始化；无参数。 */
    hasUsers() { return Boolean(database.prepare('SELECT 1 FROM users LIMIT 1').get()); },

    /** 创建账号；@param username 唯一登录名。@param password 新密码。 */
    async createUser(username, password) {
      const hash = await preparePassword(username, password);
      database.prepare('INSERT INTO users VALUES (?, ?, ?, ?)')
        .run(randomBytes(16).toString('hex'), username, hash, Date.now());
    },

    /** 首次网页注册；@param username 登录名。@param password 新密码。@returns 新账号，已有账号时返回 undefined。 */
    async createFirstUser(username, password) {
      if (this.hasUsers()) return undefined;
      const hash = await preparePassword(username, password);
      const user = { id: randomBytes(16).toString('hex'), username };
      // 判空与插入在同一 SQL 语句完成，防止不同请求或 CLI 并发创建多个首个账号。
      const result = database.prepare(`INSERT INTO users (id, username, password_hash, created_at)
        SELECT ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM users)`)
        .run(user.id, username, hash, Date.now());
      return result.changes === 1 ? user : undefined;
    },

    /** 重置密码并撤销所有会话；@param username 已有登录名。@param password 新密码。 */
    async resetPassword(username, password) {
      const hash = await preparePassword(username, password);
      database.exec('BEGIN IMMEDIATE');
      try {
        const user = database.prepare('SELECT id FROM users WHERE username = ?').get(username);
        if (!user) throw new Error('账号不存在');
        database.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
        // 同时更换账号凭据 ID，使重置前已完成的密码验证也无法签发新会话。
        database.prepare('UPDATE users SET id = ?, password_hash = ? WHERE id = ?')
          .run(randomBytes(16).toString('hex'), hash, user.id);
        database.exec('COMMIT');
      } catch (error) {
        database.exec('ROLLBACK');
        throw error;
      }
    },

    /** 验证密码；@param username 登录名。@param password 提交的密码。@returns 已验证账号或 undefined。 */
    async verifyUser(username, password) {
      const user = database.prepare('SELECT * FROM users WHERE username = ?').get(username);
      // 未知账号也计算一次相同成本的哈希，避免通过响应耗时枚举账号。
      const parts = user?.password_hash.split('$');
      const salt = user ? Buffer.from(parts[4], 'base64') : Buffer.alloc(16);
      const expected = user ? Buffer.from(parts[5], 'base64') : Buffer.alloc(32);
      if (user && (!user.password_hash.startsWith(hashPrefix) || salt.length !== 16 || expected.length !== 32)) {
        throw new Error('账号数据库包含无效密码记录');
      }
      const actual = await hashPassword(password, salt);
      if (!timingSafeEqual(actual, expected) || !user) return undefined;
      // 密码计算期间 CLI 可能重置密码，返回前再次验证记录仍是当前值。
      const current = database.prepare('SELECT password_hash FROM users WHERE id = ?').get(user.id);
      return current?.password_hash === user.password_hash ? { id: user.id, username: user.username } : undefined;
    },

    /** 创建会话；@param userId 账号 ID。@param origin 公共源。@param seconds 有效秒数。 */
    createSession(userId, origin, seconds) {
      const token = randomBytes(32).toString('base64url');
      database.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?)')
        .run(digest(token), userId, origin, Date.now() + seconds * 1000);
      return token;
    },

    /** 读取有效会话；@param token Cookie 原值。@param origin 当前公共源。 */
    readSession(token, origin) {
      if (typeof token !== 'string' || !/^[\w-]{43}$/.test(token)) return undefined;
      return database.prepare(`SELECT users.id, users.username FROM sessions
        JOIN users ON users.id = sessions.user_id
        WHERE token_hash = ? AND origin = ? AND expires_at > ?`).get(digest(token), origin, Date.now());
    },

    /** 撤销单个会话；@param token 当前会话原值。 */
    deleteSession(token) {
      if (token) database.prepare('DELETE FROM sessions WHERE token_hash = ?').run(digest(token));
    },

    /** 保存一次性验证码；@param answer 四位数字。@param origin 公共源。@param seconds 有效秒数。 */
    createChallenge(answer, origin, seconds) {
      this.prune();
      if (database.prepare('SELECT count(*) AS count FROM challenges').get().count >= 256) return undefined;
      const token = randomBytes(32).toString('base64url');
      database.prepare('INSERT INTO challenges VALUES (?, ?, ?, ?)')
        .run(digest(token), digest(answer), origin, Date.now() + seconds * 1000);
      return token;
    },

    /** 消费验证码，错误也销毁；@param token 验证码标识。@param answer 用户输入。@param origin 公共源。 */
    consumeChallenge(token, answer, origin) {
      if (typeof token !== 'string') return false;
      const row = database.prepare('DELETE FROM challenges WHERE token_hash = ? RETURNING *').get(digest(token));
      return Boolean(row && row.origin === origin && row.expires_at > Date.now()
        && typeof answer === 'string' && /^[0-9]{4}$/.test(answer)
        && timingSafeEqual(Buffer.from(row.answer_hash, 'hex'), Buffer.from(digest(answer), 'hex')));
    },

    /** 清理过期凭据；无参数。 */
    prune() {
      database.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now());
      database.prepare('DELETE FROM challenges WHERE expires_at <= ?').run(Date.now());
    },

    /** 关闭本进程连接；无参数。 */
    close() { database.close(); },
  };
}
