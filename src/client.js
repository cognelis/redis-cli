import Redis from 'ioredis';
import { isUtf8 } from 'node:buffer';
import { isIP } from 'node:net';
import { fail } from './storage.js';

export function endpoint(raw) {
  try {
    if (typeof raw !== 'string' || !raw || /[\x00-\x20\x7f]/.test(raw)) throw new Error();
    const u = new URL(raw);
    if (!['redis:', 'rediss:'].includes(u.protocol) || !u.hostname || u.search || u.hash ||
        !/^\/(?:\d+)?$/.test(u.pathname || '/') || u.port === '0') throw new Error();
    const db = Number(u.pathname.slice(1));
    if (!Number.isSafeInteger(db)) throw new Error();
    const host = u.hostname.replace(/^\[|\]$/g, '');
    return { host, port: Number(u.port || 6379), tls: u.protocol === 'rediss:' ? (isIP(host) ? {} : { servername: host }) : undefined,
      username: decodeURIComponent(u.username), password: decodeURIComponent(u.password), db };
  } catch {
    fail('Expected a redis:// or rediss:// URL with an optional database number.', 'config_error');
  }
}

function jsonValue(value) {
  if (Array.isArray(value)) return value.map(jsonValue);
  if (!Buffer.isBuffer(value)) return value;
  return isUtf8(value) ? value.toString() : { base64: value.toString('base64') };
}

export async function execute({ username, password, db, ...socket }, command, scan, timeout = 5000) {
  const client = new Redis({ ...socket, lazyConnect: true, enableReadyCheck: false, disableClientInfo: true,
    enableOfflineQueue: false, retryStrategy: () => null, connectTimeout: timeout, commandTimeout: timeout });
  let socketError;
  client.on('error', err => { socketError = err; });
  try {
    await client.connect();
    if (username || password) await client.auth(...(username ? [username, password] : [password]));
    // Wait for SELECT before dispatch so a rejected database cannot fall back to DB 0.
    if (db) await client.select(db);
    let reply = jsonValue(await client.callBuffer(...command));
    if (!scan) return reply;
    const items = [];
    for (let page = 1; ; page++) {
      const [cursor, batch] = reply;
      for (const item of batch) items.push(item);
      if (cursor === '0') return [cursor, items];
      if (page >= scan.maxPages) fail('Reached --max-pages before the scan completed.', 'page_limit', 5);
      reply = jsonValue(await client.callBuffer(...scan.next(cursor)));
    }
  } catch (err) {
    if (err.status) throw err;
    if (/^(?:NOAUTH|WRONGPASS|NOPERM)\b/.test(err.message)) fail('Redis denied authentication or command access.', 'access_denied', 3);
    if (err.name === 'ReplyError') {
      const kind = /^[A-Z]+\b/.exec(err.message)?.[0] ?? 'ERR';
      fail('Redis rejected the operation (' + kind + ').', 'server_error', 5);
    }
    const code = socketError?.code ?? err.code;
    fail('Redis connection failed or timed out' + (code ? ' (' + code + ')' : '') + '.', 'connection_error', 4);
  } finally { client.disconnect(); }
}
