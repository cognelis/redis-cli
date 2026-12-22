import { Console } from 'node:console';
import { Writable } from 'node:stream';
import { checkOutputPath } from './output-path.js';
import { inspect, parseArgs } from 'node:util';
import { atomicWrite, configPath, selectConfigFile, effectiveStore, fail } from './storage.js';
import { approve, init, login } from './onboarding.js';
import { skillTargets } from './skill-targets.js';
import { bundledSkill, skills } from './skills.js';
import pkg from '../package.json' with { type: 'json' };
import { booleanFlags, commandFlags, commands, help, scopedHelp, integer, valueFlags } from './commands.js';
import { connection, loadConfig, manageProfile, selected, setLanguage, setStore, visible } from './config.js';
import { completionScript, suggestions } from './completion.js';
import { endpoint, execute } from './client.js';

let format = process.stdout.isTTY ? 'table' : 'json';
let command;

export async function main(argv = process.argv.slice(2)) {
  if (argv[0] === '__complete') {
    const menu = argv[1] === '--menu';
    const matches = await suggestions(argv.slice(menu ? 2 : 1), menu);
    if (matches.length) process.stdout.write(matches.join('\n') + '\n');
    return;
  }
  format = process.stdout.isTTY ? 'table' : 'json';
  command = undefined;
  let parsed;
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, tokens: true, options: {
      ...Object.fromEntries(valueFlags.map(f => [f, { type: 'string' }])),
      ...Object.fromEntries(booleanFlags.map(f => [f, { type: 'boolean' }])), help: { type: 'boolean', short: 'h' }, version: { type: 'boolean', short: 'V' }, v: { type: 'boolean' },
    } });
  } catch {
    const { values } = parseArgs({ args: argv, strict: false, allowPositionals: true, options: {
      output: { type: 'string' }, raw: { type: 'boolean' }, json: { type: 'boolean' },
    } });
    if (['table', 'text'].includes(values.output)) format = values.output;
    if (['raw', 'json'].includes(values.output) || values.raw || values.json) format = 'json';
    fail('Invalid arguments. See --help.');
  }
  const { values: options, positionals: args } = parsed;
  if (options.output !== undefined) {
    if (!['auto', 'table', 'text', 'json', 'raw'].includes(options.output)) fail('Expected --output auto, json, raw, table or text.');
    if (options.output !== 'auto') format = options.output;
  }
  if (options.output === 'raw') options.raw = true;
  if (options.raw || options.json) format = 'json';
  selectConfigFile(options['config-file']);
  const seen = new Set();
  for (const token of parsed.tokens) {
    if (token.kind !== 'option') continue;
    const key = token.name === 'v' ? 'version' : token.name;
    if (seen.has(key)) fail('Duplicate option --' + key + '.');
    seen.add(key);
  }
  if (options.v) { options.version = true; delete options.v; }
  if (options['out-file'] !== undefined && !options['out-file'].trim()) fail('Expected a file path.');
  if (options['out-file']) checkOutputPath(options['out-file'], configPath);
  if (args[0] === 'help') { args.shift(); options.help = true; }
  if (args[0] === 'skill') args[0] = 'skills';
  if (options.version && args.length) fail('--version does not take a command.');
  if (options.help || options.version || !args.length) {
    const text = options.version ? pkg.version : options.help ? scopedHelp(args) : help;
    if (options['out-file']) await atomicWrite(options['out-file'], text + '\n');
    else console.log(text);
    return;
  }
  if (args.length === 1 && args[0] === 'profile') args.push('list');
  const group = args.shift();
  command = Object.hasOwn(commands, group) && !group.includes('.') ? group : group + '.' + (args.shift() ?? '');
  if (!Object.hasOwn(commands, command)) fail('Unknown command. See --help.');
  const def = commands[command];
  const arity = def.args ? def.args.split(' ').length : 0;
  if (args.length > (def.maxArgs ?? arity) || (args.length < arity && !def.args.startsWith('['))) fail('Expected: ' + command.replace('.', ' ') + ' ' + def.args);
  const allowed = commandFlags(command);
  if (Object.keys(options).some(k => !allowed.includes(k))) fail('Unsupported option for this command.');
  const meta = {};
  let data;
  const timeout = integer(options['timeout-seconds'] ?? options.timeout, 5, 1, 2147483, 'timeout-seconds') * 1000;
  if (options.timeout !== undefined && options['timeout-seconds'] !== undefined) fail('Specify only one timeout.');
  const request = def.build ? def.build(args, options) : def.redis ? [def.redis, ...args] : undefined;
  const db = options.db === undefined ? undefined : integer(options.db, 0, 0, 2147483647, 'db');
  if (options['max-pages'] !== undefined && !options.all) fail('--max-pages requires --all.');
  if (options['dry-run'] && options.all) fail('--dry-run previews one request. Omit --all.');
  const scan = options.all ? {
    maxPages: integer(options['max-pages'], 100, 1, 1000, 'max-pages'),
    next: cursor => def.build(args, { ...options, cursor }),
  } : undefined;
  if (options['dry-run'] && command !== 'skills.install') {
    const database = db ?? (command === 'databases.list' ? 0 : 'connection default');
    data = { executed: false, request, database, requiredAccess: def.write ? 'read-write' : 'read-only' };
  } else if (command === 'completion') {
    data = await completionScript(args[0]);
  } else if (command === 'auth.status') {
    const { profile, credentialSource, access } = await connection(options.profile);
    data = { profile, credentialSource, access, verified: false };
  } else if (command === 'config.use') {
    data = await manageProfile('use', args[0], {});
  } else if (command === 'init') {
    if (args[0] && options.profile && args[0] !== options.profile) fail('Conflicting profile names.');
    data = await init(args[0], options, timeout, meta);
  } else if (command === 'auth.login') {
    data = await login(options, timeout);
  } else if (command === 'auth.logout') {
    const p = selected(await loadConfig(), options.profile, true);
    data = await manageProfile('logout', p.name, {});
  } else if (command === 'config.path') {
    data = { path: configPath };
  } else if (command === 'config.show') {
    const c = await loadConfig();
    data = { path: configPath, language: c.language, current: c.current, credentialStore: effectiveStore(c), profiles: Object.values(c.profiles).map(visible) };
  } else if (command === 'config.set' && args[0] === 'default-profile') {
    if (options.migrate) fail('--migrate applies only to credential-store.');
    await manageProfile('use', args[1], {});
    data = { key: args[0], value: args[1] };
  } else if (command === 'config.set' && args[0] === 'language') {
    if (options.migrate) fail('--migrate applies only to credential-store.');
    data = await setLanguage(args[1]);
  } else if (command === 'config.set') {
    if (args[0] !== 'credential-store') fail('Expected config set credential-store keychain|security|file.');
    data = await setStore(args[1], options.migrate, () => approve('将连接凭据保存为仅当前用户可读的明文文件？'));
  } else if (group === 'profile') {
    data = await manageProfile(command.slice(8), args[0], { ...options, confirm: () => approve('确认放宽该 profile 的保护设置？') });
  } else if (command === 'version') {
    data = { version: pkg.version };
  } else if (command === 'skills.show') {
    data = await bundledSkill();
  } else if (command === 'skills.targets') {
    data = skillTargets();
  } else if (group === 'skills') {
    if (options['dry-run']) command = 'skills.plan';
    data = await skills(command.slice(7), options.target, options.dir, options['out-file']);
    if (options.check && data.some(row => row.status !== 'current')) process.exitCode = 1;
  } else {
    try {
      const target = await connection(options.profile);
      Object.assign(meta, { profile: target.profile, access: target.access, credentialSource: target.credentialSource });
      if (options.profile && process.env.REDIS_URL) meta.warnings = ['Explicit --profile takes precedence over REDIS_URL.'];
      const category = command === 'keys.delete' ? 'delete' : def.write ? 'write' : 'read';
      const matches = new Set(['redis', command, category, ...(def.write ? ['write'] : [])]);
      if (def.policyAlias) matches.add(def.policyAlias);
      if (target.policy.disabledTools?.some(entry => matches.has(entry))) fail('This command is disabled for this connection.', 'access_denied', 3);
      if (def.write && target.access !== 'read-write') fail('This command requires read-write access.', 'read_only', 3);
      if (command === 'keys.delete' && !options.yes) fail('Deleting a key requires --yes.');
      if (!options.yes && target.policy.confirmationRequiredTools?.some(entry => matches.has(entry))) fail('This command requires --yes.');
      const server = endpoint(await target.getUrl());
      server.db = db ?? server.db;
      if (command === 'databases.list') server.db = 0;
      else meta.database = server.db;
      data = await execute(server, request, scan, timeout);
      if (command === 'databases.list') {
        const count = Number(data?.[1]);
        if (data?.[0] !== 'databases' || !Number.isSafeInteger(count) || count < 1) {
          fail('Redis did not return the configured database count.', 'server_error', 5);
        }
        data = { first: 0, last: count - 1, count };
      }
      if (def.scan) {
        const [cursor, items] = data;
        data = { items, nextCursor: cursor === '0' ? null : cursor };
      }
      if (command === 'doctor') data = { ping: data, healthy: true, checks: [{name: 'ping', status: 'pass'}] };
    } catch (err) {
      if (command !== 'doctor' || !err.status) throw err;
      data = { healthy: false, checks: [{ name: 'connection', status: 'fail', code: err.code, message: err.message }] };
      process.exitCode = err.status;
    }
  }
  const literal = command === 'skills.show' || command === 'completion';
  const file = options['out-file'];
  if (file && !options.raw && (!options.output || options.output === 'auto')) format = 'json';
  if (literal) {
    if (file) await atomicWrite(file, data);
    else process.stdout.write(data);
  } else if (format === 'json') {
    const json = JSON.stringify(options.raw ? data : { schemaVersion: '1', command, data, meta });
    if (file) await atomicWrite(file, json + '\n');
    else console.log(json);
  } else if (file) {
    let text = '';
    const stdout = new Writable({ write(chunk, encoding, done) { text += chunk.toString(); done(); } });
    render(new Console({ stdout, colorMode: false }), data, args);
    await atomicWrite(file, text);
  } else {
    render(console, data, args);
  }
  if (options.raw || format !== 'json') {
    for (const warning of meta.warnings ?? []) console.error('warning: ' + warning);
  }
}

function render(printer, data, args) {
  if (format === 'table' && (command === 'config.show' || command === 'profile.list')) {
    const { profiles, ...settings } = data;
    for (const [key, value] of Object.entries(settings)) printer.log(`${key}: ${value ?? '—'}`);
    printer.log(`profiles: ${profiles.length}`);
    if (profiles.length) printer.table(profiles.map(p => ({
      name: p.name, access: p.access, target: p.target ?? (p.urlEnv ? '$' + p.urlEnv : '—'),
      credentialSource: p.credentialSource ?? '—',
    })));
  }
  else if (format === 'table' && command === 'string.mget' && Array.isArray(data)) {
    printer.table(data.map((value, index) => ({ key: args[index], value })));
  }
  else if (format === 'table') printer.table(data && typeof data === 'object' ? data : [data]);
  else printer.log(inspect(data, { depth: null, maxArrayLength: null, maxStringLength: null, colors: false }));
}

export function reportError(err) {
  const error = err.status ? { code: err.code, message: err.message } : { code: 'local_error', message: 'Unable to access local CLI files.' };
  console.error(format === 'json' ? JSON.stringify({ schemaVersion: '1', command, error }) : error.message);
  process.exitCode = err.status ?? 2;
}
