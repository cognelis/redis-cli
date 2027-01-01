import { randomUUID } from 'node:crypto';
import { mkdir, open, readdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { endpoint } from './client.js';
import { atomicWrite, configPath, credential, dir, effectiveStore, fail, optionalFile, storeName } from './storage.js';

export function checkName(name) {
  if (typeof name !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(name) || ['constructor', 'prototype'].includes(name)) fail('Use 1–64 letters, digits, dots, underscores or hyphens, starting with a letter or digit.');
  return name;
}
function accessMode(value) {
  if (!['read-only', 'read-write'].includes(value)) fail('Expected read-only or read-write.');
  return value;
}
export function displayTarget(raw) {
  endpoint(raw);
  const url = new URL(raw);
  url.password = ''; url.username = '';
  return url.href;
}
const rules = { 'disabled-tools': 'disabledTools', 'confirmation-required-tools': 'confirmationRequiredTools' };
function settings(p, o) {
  for (const [flag, key] of Object.entries(rules)) {
    if (o[flag] !== undefined) p[key] = [...new Set(o[flag].split(',').map(s => s.trim()).filter(Boolean))];
  }
  if (o.access !== undefined) p.access = accessMode(o.access);
  if (o.description !== undefined) {
    if (/[\x00-\x1f\x7f]/.test(o.description) || [...o.description].length > 200) fail('Description must be one line of at most 200 characters.');
    p.description = o.description || undefined;
  }
  if (o['url-env'] !== undefined) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(o['url-env'])) fail('Expected an environment variable name.');
    p.urlEnv = o['url-env'];
  }
  return p;
}
// The native API and /usr/bin/security address the same Keychain account.
const physicalStore = store => store === 'security' ? 'keychain' : store;

export async function loadConfig() {
  const raw = await optionalFile(configPath).catch(() => fail('Cannot read the profile configuration.', 'config_error', 3));
  if (raw !== null) {
    try {
      const c = JSON.parse(raw);
      if (!c.profiles || typeof c.profiles !== 'object' || Array.isArray(c.profiles)) throw new Error();
      c.language ??= 'en';
      if (!['en', 'zh'].includes(c.language)) throw new Error();
      storeName(c.credentialStore);
      for (const [name, p] of Object.entries(c.profiles)) {
        if (!/^[a-zA-Z0-9._-]+$/.test(name) || name !== p.name) throw new Error();
        accessMode(p.access);
        if (p.target && displayTarget(p.target) !== p.target) throw new Error();
        if (p.ref && (!p.target || typeof p.ref.id !== 'string' || !storeName(p.ref.store))) throw new Error();
      }
      if (c.pendingCredentialRemovals !== undefined) {
        if (!Array.isArray(c.pendingCredentialRemovals)) throw new Error();
        for (const [name, ref] of c.pendingCredentialRemovals) {
          if (typeof name !== 'string' || !ref || typeof ref.id !== 'string' || !storeName(ref.store)) throw new Error();
          const active = Object.hasOwn(c.profiles, name) && c.profiles[name].ref;
          if (active && active.id === ref.id && physicalStore(active.store) === physicalStore(ref.store)) throw new Error();
        }
      }
      if (c.current !== null && !Object.hasOwn(c.profiles, c.current)) throw new Error();
      c.profiles = Object.assign(Object.create(null), c.profiles);
      return c;
    } catch { fail('Invalid profile configuration. See config path.', 'config_error', 3); }
  }
  // Import the 0.1 per-profile files on first use. The next mutation commits the snapshot.
  const profiles = Object.create(null);
  if (configPath !== join(dir, '.profiles.json')) return { profiles, language: 'en', current: null, credentialStore: 'keychain' };
  const entries = await readdir(dir).catch(err => { if (err.code === 'ENOENT') return []; throw err; });
  for (const file of entries.filter(f => /^[A-Za-z0-9_-]+\.json$/.test(f))) {
    const name = file.slice(0, -5);
    try {
      const old = JSON.parse(await optionalFile(join(dir, file)));
      profiles[name] = settings({ name, access: 'read-only' }, { access: old.access, 'url-env': old.urlEnv });
    } catch { fail('Invalid legacy profile configuration.', 'config_error', 3); }
  }
  return { profiles, language: 'en', current: (await optionalFile(join(dir, 'current')))?.trim() || null, credentialStore: 'keychain' };
}
export function selected(c, name, single = false) {
  const names = Object.keys(c.profiles);
  const key = name ?? c.current ?? (single && names.length === 1 ? names[0] : null);
  if (!key || !Object.hasOwn(c.profiles, key)) fail('Select an existing profile with --profile NAME or run init.', 'config_error', 3);
  return c.profiles[key];
}
export function visible(p) {
  const { ref, ...data } = p;
  return { ...data, credentialSource: ref?.store ?? (p.target ? 'config' : p.urlEnv ? 'environment' : null),
    credentials: { connectionString: Boolean(ref || p.target || p.urlEnv) } };
}
export async function profileUrl(p) {
  if (p.ref) return credential('read', p.name, p.ref);
  if (p.target) return p.target;
  if (p.urlEnv && process.env[p.urlEnv]) return process.env[p.urlEnv];
  fail(p.urlEnv ? 'Set ' + p.urlEnv + ' or run auth login.' : 'Run auth login for this profile.', 'config_error', 3);
}

// Stage replacement credentials first. Switch all profile references in one rename before retiring old entries.
async function mutate(change) {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const handle = await open(configPath + '.lock', 'wx', 0o600).catch(err => {
    if (err.code === 'EEXIST') fail('Config is locked. Retry after the writer exits; remove a stale .profiles.json.lock only after verifying the writer has stopped.', 'config_busy', 3);
    throw err;
  });
  const staged = [], retired = [];
  let committed = false;
  try {
    const c = await loadConfig();
    retired.push(...(c.pendingCredentialRemovals ?? []));
    const tx = {
      async store(p, uri, backend) {
        const ref = { store: backend, id: randomUUID(), scoped: true };
        staged.push([p.name, ref]);
        await credential('write', p.name, ref, uri);
        if (await credential('read', p.name, ref) !== uri) fail('Credential read-back failed.', 'credential_error', 3);
        this.clear(p);
        p.ref = ref;
      },
      clear(p) {
        if (p.ref) retired.push([p.name, p.ref]);
        delete p.ref; delete p.target; delete p.urlEnv;
      },
    };
    const result = await change(c, tx);
    if (retired.length) c.pendingCredentialRemovals = retired;
    await atomicWrite(configPath, JSON.stringify(c, null, 2) + '\n');
    committed = true;
    if (retired.length) {
      // Persist references before deletion so interruption or a locked old store can be retried.
      const removals = await Promise.allSettled(retired.map(([name, ref]) => credential('remove', name, ref)));
      const pending = retired.filter((_, index) => removals[index].status === 'rejected');
      if (pending.length) c.pendingCredentialRemovals = pending;
      else delete c.pendingCredentialRemovals;
      await atomicWrite(configPath, JSON.stringify(c, null, 2) + '\n');
      if (pending.length) fail('Configuration saved. Restore access to the old store and retry to finish credential cleanup.', 'credential_cleanup', 3);
    }
    return result;
  } finally {
    try {
      if (!committed) {
        const cleanup = await Promise.allSettled(staged.map(([name, ref]) => credential('remove', name, ref)));
        if (cleanup.some(item => item.status === 'rejected')) fail('Configuration unchanged. Could not clean up a staged credential.', 'credential_cleanup', 3);
      }
    } finally { await handle.close(); await unlink(configPath + '.lock'); }
  }
}
export const newProfile = (name, opts = {}) => settings({ name: checkName(name), access: 'read-only' }, opts);
export async function saveLogin(name, uri, options = {}) {
  const target = displayTarget(uri);
  return mutate(async (c, tx) => {
    const p = options.activate ? (c.profiles[name] ??= newProfile(name)) : selected(c, name);
    if (options.language) c.language = options.language;
    if (options.access) p.access = accessMode(options.access);
    const parsed = new URL(uri);
    if (parsed.username || parsed.password) await tx.store(p, uri, effectiveStore(c));
    else tx.clear(p);
    p.target = target;
    if (options.activate) c.current = name;
    return visible(p);
  });
}
export async function manageProfile(action, name, opts) {
  if (action === 'show') return visible(selected(await loadConfig(), name ?? opts.profile));
  if (action === 'list') {
    const c = await loadConfig();
    return { current: c.current, profiles: Object.values(c.profiles).map(visible) };
  }
  return mutate(async (c, tx) => {
    if (action === 'add') {
      const p = newProfile(name, opts);
      if (c.profiles[name]) fail('Profile already exists.', 'config_error');
      c.profiles[name] = p;
      if (opts.activate) {
        c.current = name;
        return { ...visible(p), current: name };
      }
      return visible(p);
    }
    const p = selected(c, name);
    if (action === 'update') {
      if (![...Object.keys(rules), 'access', 'description'].some(key => opts[key] !== undefined)) fail('Provide a profile setting to update.');
      const next = settings({ ...p }, opts);
      const removesRule = Object.values(rules).some(key => p[key]?.some(entry => !next[key].includes(entry)));
      if (removesRule || (next.access === 'read-write' && p.access !== next.access)) await opts.confirm();
      Object.assign(p, next);
    } else if (action === 'use') {
      c.current = p.name;
      return { ...visible(p), current: c.current };
    } else if (action === 'remove') {
      tx.clear(p);
      delete c.profiles[p.name];
      if (c.current === p.name) c.current = null;
      return { name: p.name, removed: true };
    } else if (action === 'logout') tx.clear(p);
    return visible(p);
  });
}
export async function setLanguage(language) {
  if (!['en', 'zh'].includes(language)) fail('Expected language en or zh.');
  return mutate(c => { c.language = language; return { key: 'language', value: language }; });
}
export async function setStore(backend, migrate, confirm) {
  storeName(backend);
  return mutate(async (c, tx) => {
    if (backend === 'file' && c.credentialStore !== 'file') await confirm();
    let moved = 0;
    if (migrate) {
      for (const p of Object.values(c.profiles)) {
        if (!p.ref) continue;
        if (physicalStore(p.ref.store) === physicalStore(backend)) {
          p.ref.store = backend;
          continue;
        }
        const target = p.target;
        await tx.store(p, await profileUrl(p), backend);
        p.target = target;
        moved++;
      }
    }
    c.credentialStore = backend;
    return { credentialStore: backend, migrated: moved };
  });
}
export async function connection(explicit) {
  const c = await loadConfig();
  const name = explicit ?? (process.env.REDIS_URL === undefined ? c.current : null);
  if (name != null) {
    const p = selected(c, name);
    return { profile: name, access: p.access, getUrl: () => profileUrl(p), policy: p, credentialSource: visible(p).credentialSource };
  }
  if (!process.env.REDIS_URL) fail('No connection selected. Use --profile NAME, config use NAME, or REDIS_URL.', 'config_error', 3);
  return { profile: null, access: accessMode(process.env.REDIS_CLI_ACCESS ?? 'read-only'), getUrl: () => process.env.REDIS_URL,
    policy: settings({}, { 'disabled-tools': process.env.REDIS_CLI_DISABLED_TOOLS, 'confirmation-required-tools': process.env.REDIS_CLI_CONFIRMATION_REQUIRED_TOOLS }),
    credentialSource: 'environment' };
}
