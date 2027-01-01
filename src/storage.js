import { randomUUID, createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const defaultDir = resolve(process.env.REDIS_CLI_CONFIG_DIR ?? join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'redis-agent-cli'));
export let dir = defaultDir;
export let configPath = join(defaultDir, '.profiles.json');
export function selectConfigFile(path) {
  if (path !== undefined && !path.trim()) fail('Expected a configuration file path.');
  configPath = path === undefined ? join(defaultDir, '.profiles.json') : resolve(path);
  dir = dirname(configPath);
}
export function fail(message, code = 'invalid_arguments', status = 2) {
  throw Object.assign(new Error(message), { code, status });
}
export async function optionalFile(path) {
  try { return await readFile(path, 'utf8'); }
  catch (err) { if (err.code !== 'ENOENT') throw err; return null; }
}
export async function atomicWrite(path, value) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = path + '.' + randomUUID();
  try {
    await writeFile(tmp, value, { flag: 'wx', mode: 0o600 });
    await rename(tmp, path);
  } finally {
    await unlink(tmp).catch(err => { if (err.code !== 'ENOENT') throw err; });
  }
}
export function storeName(value) {
  if (!['keychain', 'security', 'file'].includes(value)) fail('Expected keychain, security or file.');
  if (value === 'security' && process.platform !== 'darwin') fail('The security backend requires macOS.');
  return value;
}
export const effectiveStore = config => storeName(process.env.REDIS_CLI_CREDENTIAL_STORE ?? config.credentialStore);

const service = 'com.cognelis.redis-cli';
export async function credential(action, name, ref, value) {
  const account = createHash('sha256').update(JSON.stringify([ref.scoped ? configPath : dir, name, ref.id])).digest('hex');
  const store = storeName(ref.store);
  try {
    if (store === 'file') {
      const vault = join(dir, 'credentials');
      if (action === 'write') await mkdir(vault, { recursive: true, mode: 0o700 });
      const stat = await lstat(vault).catch(error => {
        if (action === 'remove' && error.code === 'ENOENT') return null;
        throw error;
      });
      if (!stat) return;
      if (!stat.isDirectory() || (process.platform !== 'win32' && (stat.mode & 0o077 || stat.uid !== process.getuid()))) throw new Error();
      const path = join(vault, account);
      if (action === 'write') return await atomicWrite(path, value);
      if (action === 'remove') return await unlink(path).catch(err => { if (err.code !== 'ENOENT') throw err; });
      const file = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
      try {
        const stat = await file.stat();
        if (!stat.isFile() || (process.platform !== 'win32' && (stat.mode & 0o077 || stat.uid !== process.getuid()))) throw new Error();
        return await file.readFile('utf8');
      } finally { await file.close(); }
    }
    if (store === 'security') {
      const query = ['-s', service, '-a', account];
      const line = action === 'write' ? 'add-generic-password ' + query.join(' ') + ' -X ' + Buffer.from(value).toString('hex') + '\n' : undefined;
      // security -i splits long commands. Use the native API below for the same Keychain item.
      if (!line || line.length < 4096) {
        const args = line ? ['-i'] : action === 'remove' ? ['delete-generic-password', ...query] : ['find-generic-password', ...query, '-w'];
        const r = spawnSync('/usr/bin/security', args, { input: line, encoding: 'utf8', timeout: 60000 });
        if (action === 'remove' && r.status === 44) return;
        if (r.status !== 0) throw new Error();
        return r.stdout.trimEnd();
      }
    }
    const { AsyncEntry } = await import('@napi-rs/keyring');
    const entry = new AsyncEntry(service, account);
    if (action === 'write') return await entry.setPassword(value);
    if (action === 'remove') return await entry.deleteCredential();
    const secret = await entry.getPassword();
    if (!secret) throw new Error();
    return secret;
  } catch (err) {
    if (err.status) throw err;
    fail('Cannot ' + action + ' the ' + store + ' credential. Check access to the credential store.', 'credential_error', 3);
  }
}
