import { fail } from './storage.js';

export function integer(raw, fallback, min, max, name) {
  const value = raw ?? String(fallback);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < min || Number(value) > max) {
    fail('Invalid --' + name + '. Expected an integer from ' + min + ' to ' + max + '.');
  }
  return Number(value);
}

export const keyTypes = ['string', 'list', 'set', 'zset', 'hash', 'stream', 'vectorset'];

const count = o => integer(o.count, 50, 1, 1000, 'count');

function scan(command, args, o) {
  const cursor = o.cursor ?? '0';
  if (!/^\d{1,20}$/.test(cursor) || BigInt(cursor) > 18446744073709551615n) fail('Invalid scan cursor.');
  const request = [command, ...args, cursor, 'MATCH', o.pattern ?? '*', 'COUNT', count(o)];
  if (o.type !== undefined) {
    const type = o.type.toLowerCase();
    if (!keyTypes.includes(type)) fail('Expected --type ' + keyTypes.join('|') + '.');
    request.push('TYPE', type);
  }
  return request;
}

function range(command, args, o) {
  const start = integer(o.offset, 0, 0, Number.MAX_SAFE_INTEGER - 1000, 'offset');
  return [command, ...args, start, start + count(o) - 1];
}

// Each entry defines the accepted arguments as well as the generated help.
export const commands = {
  'databases.list': { args: '', build: () => ['CONFIG', 'GET', 'databases'] },
  'keys.scan':     { args: '', flags: 'cursor pattern count type', build: (a, o) => scan('SCAN', a, o), scan: true },
  'keys.type':     { args: 'KEY', redis: 'TYPE' },
  'keys.ttl':      { args: 'KEY', redis: 'TTL' },
  'keys.delete':   { args: 'KEY', redis: 'DEL', write: true, flags: 'yes' },
  'string.get':    { args: 'KEY', redis: 'GET' },
  'string.mget':   { args: 'KEY...', redis: 'MGET', maxArgs: 1000, policyAlias: 'string.get' },
  'string.set':    { args: 'KEY VALUE', write: true, flags: 'ttl',
    build: (a, o) => o.ttl === undefined ? ['SET', ...a] : ['SET', ...a, 'EX', integer(o.ttl, 0, 1, 2147483647, 'ttl')] },
  'hash.get':      { args: 'KEY FIELD', redis: 'HGET' },
  'hash.scan':     { args: 'KEY', flags: 'cursor pattern count', build: (a, o) => scan('HSCAN', a, o), scan: true },
  'set.scan':      { args: 'KEY', flags: 'cursor pattern count', build: (a, o) => scan('SSCAN', a, o), scan: true },
  'list.range':    { args: 'KEY', flags: 'offset count', build: (a, o) => range('LRANGE', a, o) },
  'zset.range':    { args: 'KEY', flags: 'offset count', build: (a, o) => [...range('ZRANGE', a, o), 'WITHSCORES'] },
  'stream.range':  { args: 'KEY', flags: 'start count', build: (a, o) => ['XRANGE', ...a, o.start ?? '-', '+', 'COUNT', count(o)] },
  'stream.add':    { args: 'KEY FIELD VALUE', write: true, build: ([key, field, value]) => ['XADD', key, '*', field, value] },
  'init':          { args: '[NAME]', flags: 'profile url-env access' },
  'doctor':        { args: '', redis: 'PING', flags: 'no-update-check' },
  'auth.status':   { args: '', flags: 'profile' },
  'config.use':    { args: 'NAME' },
  'auth.login':    { args: '', flags: 'profile uri-stdin no-verify' },
  'auth.logout':   { args: '', flags: 'profile' },
  'auth.check':    { args: '', build: () => ['ACL', 'WHOAMI'] },
  'config.path':   { args: '' },
  'config.show':   { args: '' },
  'config.set':    { args: 'KEY VALUE', flags: 'migrate' },
  'profile.add':   { args: 'NAME', flags: 'url-env access description disabled-tools confirmation-required-tools' },
  'profile.update': { args: 'NAME', flags: 'access description disabled-tools confirmation-required-tools' },
  'profile.remove': { args: 'NAME' },
  'profile.show':  { args: '[NAME]', flags: 'profile' },
  'profile.use':   { args: 'NAME' },
  'profile.list':  { args: '' },
  'skills.targets': { args: '' },
  'skills.install': { args: '', flags: 'target dir dry-run' },
  'skills.status': { args: '', flags: 'target dir check' },
  'skills.show':   { args: '' },
  'completion':    { args: 'SHELL' },
  'version':       { args: '' },
};

export function commandFlags(name) {
  const def = commands[name];
  const flags = ['config-file', 'timeout-seconds', 'timeout', 'output', 'raw', 'json', 'out-file', ...(def.flags?.split(' ') ?? [])];
  if (def.scan) flags.push('all', 'max-pages');
  if (def.redis || def.build) {
    flags.push('profile', 'yes', 'dry-run');
    if (name !== 'databases.list') flags.push('db');
  }
  return flags;
}

export const valueFlags = ['config-file', 'timeout', 'timeout-seconds', 'max-pages', 'out-file', 'db', 'profile', 'output', 'url-env', 'access', 'ttl', 'offset', 'count', 'cursor', 'pattern', 'type', 'start', 'description', 'target', 'dir', 'disabled-tools', 'confirmation-required-tools'];
export const booleanFlags = ['check', 'json', 'no-update-check', 'all', 'raw', 'dry-run', 'yes', 'migrate', 'uri-stdin', 'no-verify'];

export function usage(name, def) {
  if (name === 'skills.targets') return 'skills targets  (list Skill targets and roots)';
  if (name === 'skills.install' || name === 'skills.status') return name.replace('.', ' ') + ' [--target NAME | --dir ROOT]' + (name === 'skills.install' ? ' [--dry-run]' : ' [--check] (exit 1 unless all current)') + '  (default: all; see skills targets)';
  if (name === 'config.set') return 'config set language en|zh  OR  config set default-profile NAME  OR  config set credential-store keychain|security|file [--migrate]';
  return [name.replace('.', ' '), def.args,
    ...(def.flags?.split(' ').map(f => booleanFlags.includes(f) ? '--' + f : '--' + f + ' ' + f.toUpperCase()) ?? [])].filter(Boolean).join(' ');
}

export function scopedHelp(words) {
  const name = words.join('.');
  if (!name) return help;
  const entries = Object.entries(commands).filter(([key]) => key === name || key.startsWith(name + '.'));
  if (!entries.length) fail('Unknown help topic.');
  return entries.map(([key, def]) => 'redys-cli ' + usage(key, def) + '\n  ' + [...new Set(commandFlags(key))].map(f => '--' + f).join(' ')).join('\n');
}

export const help = [
  'Usage: redys-cli [--config-file PATH] [--profile NAME] [--db N] [--output auto|json|raw|table|text] [--raw] COMMAND',
  ...Object.entries(commands).map(([name, def]) => '  ' + usage(name, def)),
  'Use help COMMAND for options. Preview Redis requests offline with --dry-run; save results to a regular file with --out-file PATH.',
  'Run init for interactive setup. For scripts, use profile add NAME then --profile NAME auth login --uri-stdin.',
  'Use --db N to select a logical database for this request. By default the URL database is used, or 0.',
  'SCAN returns one page. Use --all for every page or continue with --cursor until nextCursor is null.',
  'Use keys scan --type ' + keyTypes.join('|') + ' on Redis 6+. string mget reads 1–1000 keys in order.',
  'Use -- before positional arguments beginning with a dash.',
].join('\n');
