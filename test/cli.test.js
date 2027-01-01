import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createServer } from 'node:net';
import { once } from 'node:events';
import Redis from 'ioredis';

const exec = promisify(execFile);
const bin = fileURLToPath(new URL('../bin/redys-cli.js', import.meta.url));
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'redis-agent-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, async run(args, env = {}, expected = 0, input) {
    const options = { env: { PATH: process.env.PATH, REDIS_CLI_CONFIG_DIR: dir, ...env }, timeout: 10000 };
    try {
      const child = exec(process.execPath, [bin, ...args], options);
      child.child.stdin.end(input);
      const out = await child;
      assert.equal(expected, 0);
      assert.equal(out.stderr, '');
      return out.stdout ? JSON.parse(out.stdout) : null;
    } catch (err) {
      assert.equal(err.code, expected, err.stderr || err.message);
      if (args.includes('doctor') && err.stdout) {
        assert.equal(err.stderr, '');
        const report = JSON.parse(err.stdout);
        assert.equal(report.command, 'doctor');
        assert.equal(report.data.healthy, false);
        return report.data.checks.find(check => check.status === 'fail');
      }
      assert.equal(err.stdout, '');
      return JSON.parse(err.stderr).error;
    }
  } };
}

test('configuration and profile tables show a row per profile without resolving credentials', async t => {
  const { dir, run } = await fixture(t);
  const table = async (...args) => (await exec(process.execPath, [bin, ...args, '--output', 'table'], {
    env: { PATH: process.env.PATH, REDIS_CLI_CONFIG_DIR: dir, WORK_URL: 'redis://:private-password@localhost' },
  })).stdout;
  assert.match(await table('config', 'show'), /profiles: 0/);
  await run(['profile', 'add', 'staging', '--url-env', 'WORK_URL']);
  await run(['profile', 'add', 'local']);
  await run(['profile', 'use', 'staging']);
  for (const args of [['config', 'show'], ['profile', 'list']]) {
    const result = await table(...args);
    assert.match(result, /current: staging/);
    assert.match(result, /profiles: 2/);
    assert.match(result, /'staging'.*'read-only'.*'\$WORK_URL'.*'environment'/);
    assert.match(result, /'local'.*'read-only'/);
    assert.doesNotMatch(result, /\[Object\]|private-password/);
    assert.equal((await run(args)).data.profiles.length, 2);
  }
});

test('long credentials exclude only the final line ending and survive failed replacements', async t => {
  const { dir, run } = await fixture(t);
  await run(['profile', 'add', 'saved']);
  const args = ['--profile', 'saved', 'auth', 'login', '--uri-stdin', '--no-verify'];
  const env = { REDIS_CLI_CREDENTIAL_STORE: 'file' };
  const uri = 'redis://:' + 'x'.repeat(65536 - 'redis://:@localhost'.length) + '@localhost';
  const result = await run(args, env, 0, uri + '\r\n');
  assert.equal(result.data.target, 'redis://localhost');
  const vault = join(dir, 'credentials');
  const path = join(vault, (await readdir(vault))[0]);
  for (const invalid of [uri + 'x', uri + '\r\nmore']) await run(args, env, 2, invalid);
  assert.equal(await readFile(path, 'utf8'), uri);
});

test('profiles isolate endpoints and access policy, including concurrent adds', async t => {
  const { dir, run } = await fixture(t);
  const add = ['profile', 'add', 'work', '--url-env', 'WORK_URL'];
  await run(add);
  await run(add, {}, 2);
  assert.equal((await run(['profile', 'use', 'work'])).data.access, 'read-only');
  assert.equal((await run(['profile', 'list'])).data.current, 'work');
  const env = { REDIS_URL: 'invalid-secret-url', REDIS_CLI_ACCESS: 'read-write' };
  assert.equal((await run(['doctor', '--profile', 'work'], env, 3)).code, 'config_error');
  assert.equal((await run(['string', 'set', 'x', 'y', '--profile', 'work'], { ...env, WORK_URL: 'redis://work' }, 3)).code, 'read_only');
  const invalid = await run(['doctor'], env, 2);
  assert.ok(!JSON.stringify(invalid).includes('secret'));
  assert.ok(!(await readFile(join(dir, '.profiles.json'), 'utf8')).includes('redis://'));
  const attempts = await Promise.allSettled([0, 1].map(() => exec(process.execPath,
    [bin, 'profile', 'add', 'race', '--url-env', 'RACE_URL'], { env: { REDIS_CLI_CONFIG_DIR: dir } })));
  assert.deepEqual(attempts.map(a => a.status).sort(), ['fulfilled', 'rejected']);
});

test('offline commands and validation run before opening a connection', async t => {
  const { run, dir } = await fixture(t);
  assert.equal((await run(['version'])).data.version, JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).version);
  const skill = await exec(process.execPath, [bin, 'skills', 'show', '--output', 'json'], { env: { REDIS_CLI_CONFIG_DIR: dir } });
  assert.match(skill.stdout, /^---\n/);
  for (const args of [
    ['keys', 'scan', '--type', 'typo'], ['hash', 'scan', 'h', '--type', 'string'],
    ['string', 'mget'], ['string', 'mget', ...Array(1001).fill('x')],
    ['keys', 'scan', '--cursor', '18446744073709551616'], ['keys', 'scan', '--count', '0'],
    ['--db', '-1', 'keys', 'scan'], ['keys', 'scan', '--db', '1.5'], ['version', '--db', '0'],
    ['list', 'range', 'k', '--count', '1001'], ['string', 'set', 'k', 'v', '--ttl', '0'],
    ['profile', 'add', '../x', '--url-env', 'A'], ['profile', 'add', 'x', '--url-env', 'bad.env'],
    ['string', 'get', 'k', '--migrate'], ['keys', 'delete', 'k'], ['string', 'get'],
  ]) assert.equal((await run(args, { REDIS_URL: 'redis://localhost', REDIS_CLI_ACCESS: 'read-write' }, 2)).code, 'invalid_arguments');
});

test('completion follows command flags and suggests saved profile names offline', async t => {
  const { dir, run } = await fixture(t);
  const env = { PATH: process.env.PATH, REDIS_CLI_CONFIG_DIR: dir, REDIS_URL: 'invalid' };
  await run(['profile', 'add', 'staging']);
  const complete = async (...args) => (await exec(process.execPath, [bin, '__complete', ...args], { env })).stdout.trimEnd();
  assert.equal(await complete('--db', '1', 'keys', 'sc'), 'scan');
  assert.equal(await complete('keys', 'scan', '--cu'), '--cursor');
  assert.equal(await complete('keys', 'scan', '--type', 'ha'), 'hash');
  assert.equal(await complete('databases', 'list', '--db'), '');
  assert.equal(await complete('keys', 'scan', '--count=10', '--cou'), '');
  assert.equal(await complete('keys', 'scan', '--', '--cur'), '');
  assert.equal(await complete('--output=j'), '--output=json');
  assert.equal(await complete('profile', 'use', 'stag'), 'staging');
  assert.equal(await complete('--profile', 'st'), 'staging');
  assert.equal(await complete('config', 'set', 'credential-store', 'ke'), 'keychain');
  assert.equal(await complete('--menu', 'config', 'set', 'credential-store', 'sec'),
    process.platform === 'darwin' ? 'security\tmacOS keychain via security\tvalue' : '');
  assert.equal(await complete('completion', 'z'), 'zsh');
  for (const shell of ['bash', 'fish', 'zsh']) {
    const { stdout } = await exec(process.execPath, [bin, 'completion', shell], { env });
    assert.match(stdout, /redys-cli/);
    assert.ok(!stdout.startsWith('{'));
  }
  await run(['completion', 'unknown'], {}, 2);
});

test('imports legacy profiles and preserves their environment-based connection', async t => {
  const { dir, run } = await fixture(t);
  await writeFile(join(dir, 'old.json'), JSON.stringify({ name: 'old', urlEnv: 'OLD_URL', access: 'read-only' }));
  await writeFile(join(dir, 'current'), 'old');
  assert.equal((await run(['profile', 'show'])).data.urlEnv, 'OLD_URL');
  assert.equal((await run(['profile', 'update', 'old', '--description', '旧环境'])).data.description, '旧环境');
  await run(['profile', 'update', 'old', '--access', 'read-write'], {}, 3);
  await run(['profile', 'update', 'old', '--disabled-tools', 'string.get', '--confirmation-required-tools', 'keys.scan']);
  assert.equal((await run(['string', 'get', 'key', '--yes'], {}, 3)).code, 'access_denied');
  assert.match((await run(['keys', 'scan'], {}, 2)).message, /--yes/);
  await run(['profile', 'update', 'old', '--disabled-tools', ''], {}, 3);
  await run(['profile', 'remove', 'old']);
  assert.deepEqual((await run(['profile', 'list'])).data.profiles, []);
  assert.match((await run(['init'], {}, 2)).message, /uri-stdin/);
});

async function startRedis(dir) {
  const reserve = createServer();
  reserve.listen(0, '127.0.0.1');
  await once(reserve, 'listening');
  const { port } = reserve.address();
  await new Promise(resolve => reserve.close(resolve));
  const child = spawn('redis-server', ['-', '--dir', dir], { stdio: ['pipe', 'pipe', 'inherit'] });
  const ready = new Promise((resolve, reject) => {
    let log = '';
    child.stdout.on('data', chunk => {
      log += chunk;
      if (log.includes('Ready to accept connections')) resolve();
    });
    child.once('error', reject);
    child.once('exit', () => reject(new Error('Redis stopped: ' + log)));
  });
  child.stdin.on('error', () => {});
  child.stdin.end('bind 127.0.0.1\nport ' + port + '\nsave ""\nappendonly no\nrequirepass fixture-password\n');
  const timer = setTimeout(() => child.kill(), 5000);
  try { await ready; } finally { clearTimeout(timer); }
  return { child, url: 'redis://:fixture-password@127.0.0.1:' + port };
}

test('real standalone Redis: ACL, database selection, reads, writes and cursor traversal', async t => {
  const { dir, run } = await fixture(t);
  const { child, url } = await startRedis(dir);
  try {
    const env = { REDIS_URL: url + '/1', REDIS_CLI_ACCESS: 'read-write' };
    const profEnv = { DEV_REDIS_URL: env.REDIS_URL };
    await run(['init', 'dev', '--url-env', 'DEV_REDIS_URL'], profEnv);
    assert.equal((await run(['doctor'], profEnv)).meta.profile, 'dev');
    await run(['init', 'bad', '--url-env', 'MISSING_URL'], profEnv, 3);
    assert.deepEqual((await run(['profile', 'list'])).data.profiles.map(p => p.name), ['dev']);
    const call = async (...args) => (await run(args, env)).data;
    assert.equal((await call('doctor')).ping, 'PONG');
    assert.equal((await run(['doctor'], { REDIS_URL: url.replace('fixture-password', 'wrong') }, 3)).code, 'access_denied');
    assert.equal(await call('string', 'set', 'k', '你好', '--ttl', '120'), 'OK');
    assert.equal(await call('string', 'get', 'k'), '你好');
    assert.equal(await call('keys', 'type', 'k'), 'string');
    assert.ok(await call('keys', 'ttl', 'k') > 0);
    const badDb = { ...env, REDIS_URL: url + '/32000' };
    assert.equal((await run(['string', 'set', 'k', 'oops'], badDb, 5)).code, 'server_error');
    assert.equal((await run(['string', 'get', 'k'], { REDIS_URL: url })).data, null);
    assert.equal(await call('--db', '0', 'string', 'set', 'k', 'DB zero'), 'OK');
    assert.equal(await call('string', 'get', 'k', '--db', '0'), 'DB zero');
    assert.equal(await call('string', 'get', 'k'), '你好');
    assert.equal((await run(['--db', '32000', 'string', 'set', 'k', 'wrong'], env, 5)).code, 'server_error');
    assert.equal(await call('--db', '0', 'string', 'get', 'k'), 'DB zero');
    assert.equal(await call('string', 'get', 'k'), '你好');
    const seed = new Redis(env.REDIS_URL);
    try {
      await seed.set('bytes', Buffer.from([255, 0]));
      await seed.hset('h', 'f', 'v');
      await seed.sadd('s', 'm');
      await seed.rpush('l', 'a', 'b');
      await seed.zadd('z', 2, 'v');
    } finally { seed.disconnect(); }
    assert.deepEqual(await call('string', 'get', 'bytes'), { base64: '/wA=' });
    assert.equal(await call('hash', 'get', 'h', 'f'), 'v');
    assert.deepEqual((await call('hash', 'scan', 'h')).items, ['f', 'v']);
    assert.deepEqual((await call('set', 'scan', 's')).items, ['m']);
    assert.deepEqual(await call('list', 'range', 'l', '--offset', '1'), ['b']);
    assert.deepEqual(await call('zset', 'range', 'z'), ['v', '2']);
    const id = await call('stream', 'add', 'stream', 'field', 'value');
    assert.deepEqual(await call('stream', 'range', 'stream'), [[id, ['field', 'value']]]);
    const batch = ['string', 'mget', 'k', 'missing', 'h', 'k', 'bytes'];
    assert.deepEqual(await call(...batch), ['你好', null, null, '你好', { base64: '/wA=' }]);
    const batchFile = join(dir, 'batch.txt');
    await run([...batch, '--output', 'table', '--out-file', batchFile], env);
    const table = await readFile(batchFile, 'utf8');
    assert.match(table, /key.*value/);
    assert.match(table, /'k'.*你好.*\n.*'missing'.*null.*\n.*'h'.*null.*\n.*'k'.*你好.*\n.*'bytes'.*base64/);
    await run(batch, { ...env, REDIS_CLI_DISABLED_TOOLS: 'string.get' }, 3);
    await run(batch, { ...env, REDIS_CLI_CONFIRMATION_REQUIRED_TOOLS: 'string.get' }, 2);
    assert.deepEqual((await call('keys', 'scan', '--type', 'HASH', '--count', '1', '--all')).items, ['h']);
    assert.deepEqual((await call('keys', 'scan', '--pattern', 'k*', '--type', 'hash', '--all')).items, []);
    const scan = await call('keys', 'scan', '--type', 'stream', '--cursor', '2', '--dry-run');
    assert.deepEqual(scan.request, ['SCAN', '2', 'MATCH', '*', 'COUNT', 50, 'TYPE', 'stream']);
    const keys = new Set();
    let cursor = '0';
    do {
      const page = await call('keys', 'scan', '--count', '1', '--cursor', cursor);
      page.items.forEach(key => keys.add(key));
      cursor = page.nextCursor;
    } while (cursor !== null);
    assert.deepEqual(keys, new Set(['k', 'bytes', 'h', 's', 'l', 'z', 'stream']));
    const path = join(dir, 'keys.json');
    await run(['keys', 'scan', '--all', '--count', '1', '--raw', '--out-file', path], env);
    const saved = await readFile(path, 'utf8');
    assert.deepEqual(new Set(JSON.parse(saved).items), keys);
    assert.equal(JSON.parse(saved).nextCursor, null);
    const limit = await run(['keys', 'scan', '--all', '--count', '1', '--max-pages', '1', '--out-file', path], env, 5);
    assert.equal(limit.code, 'page_limit');
    assert.equal(await readFile(path, 'utf8'), saved);
    assert.equal(await call('keys', 'delete', 'k', '--yes'), 1);
    assert.equal(await call('string', 'get', 'k'), null);
  } finally {
    const closed = once(child, 'exit');
    child.kill();
    await closed;
  }
});

test('saved credentials: verification, no-env reuse, rotation, cleanup and redaction', async t => {
  const { dir, run } = await fixture(t);
  const { child, url } = await startRedis(dir);
  const backend = process.env.REDIS_TEST_KEYCHAIN === '1' ? 'keychain' : 'file';
  const opts = { REDIS_CLI_CREDENTIAL_STORE: backend };
  try {
    await run(['profile', 'add', 'saved', '--description', 'test database']);
    const login = ['--profile', 'saved', 'auth', 'login', '--uri-stdin'];
    const result = await run(login, opts, 0, url);
    assert.equal(result.data.verified, true);
    assert.equal(result.data.credentialSource, backend);
    await run(['profile', 'use', 'saved']);
    assert.equal((await run(['doctor'])).data.ping, 'PONG');
    assert.deepEqual((await run(['databases', 'list'])).data, { first: 0, last: 15, count: 16 });
    const db1 = await run(['--db', '1', 'keys', 'scan']);
    assert.equal(db1.meta.database, 1);
    assert.equal((await run(['keys', 'scan'])).meta.database, 0);
    assert.equal((await run(['--db', '1', 'string', 'set', 'k', 'denied'], {}, 3)).code, 'read_only');
    assert.equal((await run(['auth', 'check'])).data, 'default');
    for (const args of [['config', 'show'], ['profile', 'show'], ['profile', 'list']]) {
      assert.ok(!JSON.stringify(await run(args)).includes('fixture-password'));
    }
    assert.ok(!(await readFile(join(dir, '.profiles.json'), 'utf8')).includes('fixture-password'));
    await run(login, opts, 3, url.replace('fixture-password', 'invalid'));
    assert.equal((await run(['doctor'])).data.ping, 'PONG');
    await run(login, opts, 0, url + '/1');
    if (backend === 'file') assert.equal((await readdir(join(dir, 'credentials'))).length, 1);
    else {
      await run(login, { REDIS_CLI_CREDENTIAL_STORE: 'file' }, 0, url);
      const migration = await run(['config', 'set', 'credential-store', 'keychain', '--migrate']);
      assert.equal(migration.data.migrated, 1);
      assert.deepEqual(await readdir(join(dir, 'credentials')), []);
      assert.equal((await run(['doctor'])).meta.credentialSource, 'keychain');
    }
    await run(['auth', 'logout']);
    assert.equal((await run(['profile', 'show'])).data.credentials.connectionString, false);
    await run(['doctor'], {}, 3);
    if (backend === 'file') assert.deepEqual(await readdir(join(dir, 'credentials')), []);
    await run([...login, '--no-verify'], {}, 0, 'redis://127.0.0.1:6379/1');
    assert.equal((await run(['profile', 'show'])).data.credentialSource, 'config');
  } finally {
    try { await run(['profile', 'remove', 'saved']); }
    finally { const closed = once(child, 'exit'); child.kill(); await closed; }
  }
});

test('interactive init saves and selects the verified profile and installs selected skills', { skip: process.platform !== 'darwin' }, async t => {
  const { dir, run } = await fixture(t);
  const { child, url } = await startRedis(dir);
  try {
    const backend = process.env.REDIS_TEST_KEYCHAIN === '1' ? 'keychain' : 'file';
    const env = { PATH: process.env.PATH, HOME: backend === 'keychain' ? process.env.HOME : dir, CLAUDE_CONFIG_DIR: join(dir, '.claude'), TERM: 'xterm-256color',
      REDIS_CLI_CONFIG_DIR: dir, FIXTURE_URI: url, REDIS_CLI_CREDENTIAL_STORE: backend };
    const script = fileURLToPath(new URL('./init.exp', import.meta.url));
    const { stdout } = await exec('/usr/bin/expect', [script, process.execPath, bin, 'init'], { env, timeout: 30000 });
    const prompt = stdout.split('Redis 连接串')[0];
    for (const example of [
      /无密码\s+redis:\/\/localhost:6379\r?\n/,
      /只有密码\s+redis:\/\/:PASSWORD@localhost:6379\r?\n/,
      /有用户名和密码\s+redis:\/\/USERNAME:PASSWORD@localhost:6379\r?\n/,
    ]) assert.ok(example.test(prompt), 'Missing connection example before masked input: ' + example);
    assert.ok(!stdout.includes('fixture-password'), 'The password must stay masked');
    const result = await run(['doctor']);
    assert.equal((await run(['config', 'show'])).data.language, 'zh');
    assert.equal(result.meta.profile, 'interactive');
    assert.equal(result.meta.credentialSource, backend);
    assert.equal(result.data.ping, 'PONG');
    assert.ok((await run(['skills', 'status', '--target', backend === 'keychain' ? 'claude' : 'all'], { HOME: dir })).data.every(s => s.status === 'current'));
  } finally {
    try {
      if ((await run(['profile', 'list'])).data.current) await run(['profile', 'remove', 'interactive']);
    } finally { const closed = once(child, 'exit'); child.kill(); await closed; }
  }
});

test('offline plans, JSON files and described completion use the same command options', async t => {
  const { dir, run } = await fixture(t);
  const path = join(dir, 'plan.json');
  const env = { REDIS_URL: 'invalid-secret-address' };
  await run(['--db', '3', 'string', 'set', 'k', 'v', '--ttl', '12', '--raw', '--dry-run', '--out-file', path], env);
  const saved = await readFile(path, 'utf8');
  assert.deepEqual(JSON.parse(saved), { executed: false, database: 3, requiredAccess: 'read-write', request: ['SET', 'k', 'v', 'EX', 12] });
  await run(['keys', 'scan', '--count', '0', '--dry-run', '--out-file', path], env, 2);
  assert.equal(await readFile(path, 'utf8'), saved);
  await run(['profile', 'add', 'work', '--url-env', 'WORK_URL']);
  await run(['config', 'use', 'work']);
  assert.equal((await run(['auth', 'status', '--raw'])).verified, false);
  const output = async (...args) => (await exec(process.execPath, [bin, ...args], {env: {...process.env, REDIS_CLI_CONFIG_DIR: dir}})).stdout;
  assert.match(await output('help', 'keys', 'scan'), /--dry-run/);
  assert.equal(await output('skill', 'show'), await output('skills', 'show'));
  assert.equal(await output('__complete', '--menu', 'keys', 'sc'), 'scan\tRead one scan page\tcommand\n');
  await run(['config', 'set', 'language', 'zh']);
  await run(['config', 'set', 'language', 'xx'], {}, 2);
  assert.equal(await output('__complete', '--menu', 'keys', 'sc'), 'scan\t按游标读取一页\tcommand\n');
  assert.match(await output('__complete', '--menu', 'keys', 'scan', '--out-f'), /--out-file\t[^\t]+\toption/);
});

test('zsh lists each output format on a separate terminal row', async t => {
  for (const tool of ['zsh', 'expect']) {
    try { await exec(tool, [tool === 'zsh' ? '--version' : '-v']); }
    catch (error) { if (error.code === 'ENOENT') return t.skip(tool + ' is unavailable'); throw error; }
  }
  const { dir } = await fixture(t);
  await symlink(bin, join(dir, 'redys-cli'));
  const script = (await exec(process.execPath, [bin, 'completion', 'zsh'])).stdout;
  await writeFile(join(dir, '_redys-cli'), script);
  const probe = fileURLToPath(new URL('zsh-rows.exp', import.meta.url));
  await exec('expect', [probe, 'redys-cli'], { env: { ...process.env, PATH: dir + ':' + process.env.PATH, ROW_FUNCTIONS: dir, REDIS_CLI_CONFIG_DIR: dir }, timeout: 15000 });
});

test('exports local commands silently, preserves old files on validation failure and reads legacy names', async t => {
  const {dir, run} = await fixture(t);
  const file = join(dir, 'nested', 'result');
  assert.equal(await run(['config', 'show', '--out-file', file]), null);
  const custom = join(dir, 'separate', 'config.json');
  await run(['--config-file', custom, 'profile', 'add', 'custom']);
  assert.deepEqual((await run(['profile', 'list'])).data.profiles, []);
  const completion = await exec(process.execPath, [bin, '__complete', '--config-file=' + custom, 'profile', 'use', 'cu'], {env: {REDIS_CLI_CONFIG_DIR: dir}});
  assert.equal(completion.stdout.trim(), 'custom');
  await run(['auth', 'status', '--profile', 'absent'], {REDIS_URL: 'redis://localhost'}, 3);
  const previous = await readFile(file, 'utf8');
  assert.equal(JSON.parse(previous).command, 'config.show');
  await run(['version', '--output', 'json', '--output', 'json', '--out-file', file], {}, 2);
  assert.equal(await readFile(file, 'utf8'), previous);
  assert.equal(await run(['completion', 'zsh', '--out-file', file]), null);
  assert.match(await readFile(file, 'utf8'), /^#compdef/);
  await run(['profile', 'add', 'qa.eu']);
  await run(['profile', 'add', '_old'], {}, 2);
  await run(['profile', 'show'], {}, 3);
  assert.equal((await run(['config', 'use', 'qa.eu'])).data.current, 'qa.eu');
  await run(['config', 'set', 'default-profile', 'qa.eu']);
  assert.equal((await run(['profile'])).data.current, 'qa.eu');
  await run(['profile', 'remove', 'qa.eu']);
  await run(['auth', 'status'], {}, 3);
  const path = join(dir, '.profiles.json');
  const legacy = JSON.parse(await readFile(path, 'utf8'));
  legacy.profiles._old = {name: '_old', access: 'read-only'};
  await writeFile(path, JSON.stringify(legacy));
  assert.equal((await run(['profile', 'show', '_old'])).data.name, '_old');
});

test('switching Keychain access preserves legacy and config-scoped references without reading secrets', async t => {
  const {dir, run} = await fixture(t);
  const select = ['config', 'set', 'credential-store'];
  if (process.platform !== 'darwin') {
    await run([...select, 'security', '--migrate'], {}, 2);
    return;
  }
  const path = join(dir, '.profiles.json');
  const profiles = {};
  for (const name of ['legacy', 'scoped']) {
    const ref = {id: name, store: 'keychain', ...(name === 'scoped' ? {scoped: true} : {})};
    profiles[name] = {name, access: 'read-only', target: 'redis://localhost', ref};
  }
  await writeFile(path, JSON.stringify({current: 'legacy', credentialStore: 'keychain', profiles}));
  await run([...select, 'security']);
  assert.equal((await run(['profile', 'show'])).data.credentialSource, 'keychain');
  for (const store of ['security', 'security', 'keychain']) {
    const {data} = await run([...select, store, '--migrate']);
    assert.deepEqual(data, {credentialStore: store, migrated: 0});
    for (const p of Object.values(profiles)) p.ref.store = store;
    const config = JSON.parse(await readFile(path, 'utf8'));
    assert.deepEqual(config.profiles, profiles);
    assert.equal(config.pendingCredentialRemovals, undefined);
    assert.equal((await run(['profile', 'show'])).data.credentialSource, store);
  }
  // An old cleanup record must never delete the active item through its other access method.
  const pendingCredentialRemovals = [['legacy', {...profiles.legacy.ref, store: 'security'}]];
  await writeFile(path, JSON.stringify({current: 'legacy', credentialStore: 'keychain', profiles, pendingCredentialRemovals}));
  assert.equal((await run(['config', 'show'], {}, 3)).code, 'config_error');
});

test('credential migration verifies all profiles, keeps sources on failure, and retries retired entries', async t => {
  const {dir, run} = await fixture(t);
  const loader = join(dir, 'keyring-loader.mjs');
  const mock = join(dir, 'keyring-fixture.mjs');
  await writeFile(loader, `export function resolve(specifier, context, next) {
    if (specifier === '@napi-rs/keyring') return {url: new URL('./keyring-fixture.mjs', import.meta.url).href, shortCircuit: true};
    return next(specifier, context);
  }`);
  await writeFile(mock, `import { readFile, writeFile, unlink } from 'node:fs/promises';
    import { join } from 'node:path';
    export class AsyncEntry {
      constructor(service, account) { this.path = join(process.env.REDIS_CLI_CONFIG_DIR, 'mock-' + account); }
      async setPassword(value) { await writeFile(this.path, value); }
      async getPassword() {
        const raw = await readFile(this.path, 'utf8');
        return process.env.MOCK_BAD_READ && raw.includes('second-fixture') ? '' : raw;
      }
      async deleteCredential() {
        if (process.env.MOCK_LOCKED) throw Error('test store unavailable');
        await unlink(this.path).catch(e => { if (e.code !== 'ENOENT') throw e; });
        return true;
      }
    }`);
  const env = {NODE_OPTIONS: '--no-warnings --loader=' + pathToFileURL(loader).href};
  for (const name of ['first', 'second']) {
    await run(['profile','add',name]);
    await run(['--profile',name,'auth','login','--uri-stdin','--no-verify'],
      {...env, REDIS_CLI_CREDENTIAL_STORE: 'file'}, 0, 'redis://:' + name + '-fixture@localhost');
  }
  await run(['profile', 'add', 'external', '--url-env', 'EXTERNAL_REDIS']);
  const file = join(dir, '.profiles.json');
  const original = await readFile(file, 'utf8');
  const credentialDir = join(dir, 'credentials');
  const sources = (await readdir(credentialDir)).sort();
  const store = ['config', 'set', 'credential-store', 'keychain'];
  assert.equal((await run(store, env)).data.migrated, 0);
  assert.equal((await run(['profile','show','first'], env)).data.credentialSource, 'file');
  const migrate = [...store, '--migrate'];
  await run(migrate, {...env, MOCK_BAD_READ: '1'}, 3);
  assert.deepEqual(await readFile(file, 'utf8'), original);
  assert.deepEqual((await readdir(credentialDir)).sort(), sources);
  assert.ok(!(await readdir(dir)).some(name => name.startsWith('mock-')));
  const newStore = await run(migrate, env);
  assert.deepEqual(newStore.data, {credentialStore:'keychain', migrated:2});
  assert.deepEqual(await readdir(credentialDir), []);
  assert.equal((await run(migrate, env)).data.migrated, 0);
  assert.equal((await run(['profile','show','external'])).data.urlEnv, 'EXTERNAL_REDIS');
  const rotate = ['--profile','first','auth','login','--uri-stdin','--no-verify'];
  assert.equal((await run(rotate, {...env, REDIS_CLI_CREDENTIAL_STORE:'file', MOCK_LOCKED:'1'}, 3,
    'redis://:rotated-fixture@localhost')).code, 'credential_cleanup');
  assert.equal((await run(['profile','show','first'])).data.credentialSource, 'file');
  const pending = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(pending.pendingCredentialRemovals.length, 1);
  assert.ok(!JSON.stringify(pending).includes('-fixture'));
  await run(store, env);
  assert.equal(JSON.parse(await readFile(file, 'utf8')).pendingCredentialRemovals, undefined);
  assert.equal((await readdir(dir)).filter(name => name.startsWith('mock-')).length, 1);

  // A security write beyond the command buffer must reach the same native Keychain entry.
  await exec(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { credential } from ${JSON.stringify(new URL('../src/storage.js', import.meta.url).href)};
    Object.defineProperty(process, 'platform', {value: 'darwin'});
    const value = 'redis://:' + 'x'.repeat(4096) + '@localhost';
    await credential('write', 'long', {store:'security', id:'fixture'}, value);
    assert.equal(await credential('read', 'long', {store:'keychain', id:'fixture'}), value);
  `], {env: {...env, REDIS_CLI_CONFIG_DIR: dir}});
});

test('Skill repair preserves user files, respects target isolation and reports unreadable managed paths', async t => {
  const {dir, run} = await fixture(t);
  const env = {HOME:dir, CLAUDE_CONFIG_DIR:join(dir,'custom-claude')};
  const statuses = (target='all') => run(['skills','status','--target',target], env);
  const install = (target='all', rc=0) => run(['skills','install','--target',target], env, rc);
  const [codex, claude] = (await statuses()).data;
  assert.equal(codex.status, 'missing');
  assert.equal(claude.status, 'missing');
  const [first] = (await install('codex')).data;
  assert.equal(first.path, codex.path);
  assert.equal((await statuses('claude')).data[0].status, 'missing');
  const ref = 'references/credentials.md';
  const userFile = join(first.path,'notes.md');
  await writeFile(userFile, 'my notes');
  await rm(join(first.path,ref));
  let state = (await statuses('codex')).data[0];
  assert.deepEqual(state.missingFiles, [ref]);
  assert.equal(state.status, 'different');
  assert.equal((await install('codex')).data[0].status, 'updated');
  assert.equal((await install('codex')).data[0].status, 'unchanged');
  assert.equal(await readFile(userFile,'utf8'), 'my notes');
  await mkdir(claude.path, {recursive:true});
  await symlink(dir, join(claude.path,'references'));
  state = (await statuses('claude')).data[0];
  assert.equal(state.status, 'unreadable');
  assert.deepEqual(state.unreadableFiles, [ref]);
  await install('all', 3);
  await assert.rejects(readFile(join(dir,'credentials.md')), {code:'ENOENT'});
  await assert.rejects(readFile(join(claude.path,'SKILL.md')), {code:'ENOENT'});
});

test('verified init retains its profile and reports how to repair an optional Skill', {skip: process.platform !== 'darwin'}, async t => {
  const {dir,run} = await fixture(t);
  const {child,url} = await startRedis(dir);
  try {
    const root = join(dir,'.agents','skills');
    await mkdir(root,{recursive:true});
    await symlink(dir,join(root,'redys-cli'));
    const env = {PATH:process.env.PATH,HOME:dir,TERM:'xterm-256color', FIXTURE_URI:url,
      REDIS_CLI_CONFIG_DIR:dir, REDIS_CLI_CREDENTIAL_STORE:'file'};
    const script = fileURLToPath(new URL('./init.exp', import.meta.url));
    const {stdout} = await exec('expect', [script,process.execPath,bin,'init','--json'], {env,timeout:30000});
    assert.match(stdout, /Retry Skill installation with redys-cli skills install --target all/);
    assert.ok(!stdout.includes('fixture-password'));
    assert.equal((await run(['doctor'])).meta.profile,'interactive');
    await assert.rejects(readFile(join(dir,'SKILL.md')),{code:'ENOENT'});
  } finally { const closed = once(child,'exit'); child.kill(); await closed; }
});

test('legacy file credentials remain readable and new credentials belong to one config file', async t => {
  const {dir,run} = await fixture(t);
  const {createHash} = await import('node:crypto');
  const {rename} = await import('node:fs/promises');
  const custom = join(dir, 'one.json');
  const copy = join(dir, 'two.json');
  const cfg = ['--config-file', custom];
  await run([...cfg,'profile','add','demo']);
  await run([...cfg,'--profile','demo','auth','login','--uri-stdin','--no-verify'],
    {REDIS_CLI_CREDENTIAL_STORE:'file'},0,'redis://:test-only@localhost');
  const config = JSON.parse(await readFile(custom,'utf8'));
  const ref = config.profiles.demo.ref;
  const account = scope => join(dir,'credentials',createHash('sha256').update(JSON.stringify([scope,'demo',ref.id])).digest('hex'));
  await writeFile(copy,JSON.stringify(config));
  await run(['--config-file',copy,'profile','remove','demo']);
  assert.equal(await readFile(account(custom),'utf8'),'redis://:test-only@localhost');
  await rename(account(custom),account(dir));
  delete ref.scoped;
  await writeFile(custom,JSON.stringify(config));
  const {selectConfigFile} = await import('../src/storage.js');
  const {profileUrl} = await import('../src/config.js');
  selectConfigFile(custom);
  try { assert.equal(await profileUrl(config.profiles.demo),'redis://:test-only@localhost'); }
  finally { selectConfigFile(); }
  await run([...cfg,'--profile','demo','auth','logout']);
  assert.deepEqual(await readdir(join(dir,'credentials')),[]);
});

test('the file backend refuses a linked credential directory and retains the saved profile', async t => {
  const {dir,run} = await fixture(t);
  const outside = join(dir,'external');
  await mkdir(outside,{mode:0o700});
  await symlink(outside,join(dir,'credentials'));
  await run(['profile','add','saved']);
  await run(['--profile','saved','auth','login','--uri-stdin','--no-verify'],{REDIS_CLI_CREDENTIAL_STORE:'file'},
    3,'redis://:fixture-only@localhost');
  assert.deepEqual(await readdir(outside),[]);
  assert.equal((await run(['profile','show','saved'])).data.credentials.connectionString,false);
});

test('Skill target aliases reuse shared files and custom installation is isolated', async t => {
  const {dir, run} = await fixture(t);
  const env = {HOME: dir, CLAUDE_CONFIG_DIR: join(dir, 'claude')};
  const skills = (...args) => run(['skills', ...args], env);
  const roots = (await skills('targets')).data;
  assert.equal(roots.find(r => r.target === 'agents').path, join(dir, '.agents/skills'));
  assert.equal(roots.find(r => r.target === 'claude').path, join(dir, 'claude/skills'));
  assert.equal((await skills('status', '--target', 'both')).data.length, 2);
  const custom = join(dir, 'custom root');
  await run(['skills','install','--dir',custom,'--target','all'], env, 2);
  assert.equal((await skills('install','--dir',custom,'--dry-run')).command, 'skills.plan');
  await assert.rejects(readdir(custom), {code:'ENOENT'});
  assert.equal((await skills('install','--dir',custom)).data[0].agent, 'custom');
  assert.equal((await skills('status','--dir',custom)).data[0].status, 'current');
  assert.equal((await skills('install','--target','cursor')).data[0].path, join(dir, '.agents/skills/redys-cli'));
  assert.equal((await skills('install','--target','codex')).data[0].status, 'unchanged');
  assert.equal((await skills('install','--target','trae-cn')).data[0].path, join(dir, '.trae-cn/skills/redys-cli'));
  const link = join(dir, 'link');
  await symlink(custom, link);
  await run(['skills','install','--dir',link], env, 3);
  assert.equal((await skills('status','--target','claude')).data[0].status, 'missing');
});

test('explicit file formats match piped output and config remains protected', async t => {
  const { dir, run } = await fixture(t);
  const config = join(dir, '.profiles.json');
  await run(['profile', 'add', 'demo']);
  const initial = await readFile(config, 'utf8');
  const nested = join(dir, 'nested');
  await mkdir(nested);
  const link = join(nested, 'link');
  await symlink(nested, link);
  for (const target of [config, config + '.lock', join(dir, 'credentials', 'report'), dir, link + '/../.profiles.json.lock']) {
    await run(['config', 'set', 'language', 'zh', '--out-file', target], {}, 2);
    assert.equal(await readFile(config, 'utf8'), initial);
  }
  const alias = join(dir, 'alias');
  await symlink(config, alias);
  await run(['--version', '--out-file', alias], {}, 2);
  for (const format of ['table', 'text', 'raw', 'auto', 'json']) {
    const file = join(dir, format);
    const args = ['profile', 'list', '--output', format];
    const result = await exec(process.execPath, [bin, ...args], {env:{ REDIS_CLI_CONFIG_DIR: dir }});
    assert.equal(await run([...args, '--out-file', file]), null);
    assert.equal(await readFile(file, 'utf8'), result.stdout);
  }
});

test('Skill checks keep the report and reject output over managed files', async t => {
  const { dir, run } = await fixture(t);
  const root = join(dir, 'project');
  const file = join(root, 'redys-cli/references/credentials.md');
  const status = ['skill', 'status', '--dir', root];
  const install = ['skills', 'install', '--dir', root];
  const check = (...flags) => exec(process.execPath, [bin, ...status, '--check', ...flags],
    { env: { PATH: process.env.PATH, HOME: dir } });
  await assert.rejects(check(), err => err.code === 1 && !err.stderr && JSON.parse(err.stdout).data[0].status === 'missing');
  await run([...install, '--check'], {}, 2);
  await run([...install, '--out-file', file], {}, 2);
  await assert.rejects(readdir(root), { code: 'ENOENT' });
  await run(install);
  assert.equal(JSON.parse((await check()).stdout).data[0].status, 'current');
  await writeFile(file, 'local');
  const alias = join(dir, 'alias');
  await symlink(root, alias);
  for (const args of [status, install, [...install, '--dry-run']]) {
    await run([...args, '--out-file', join(alias, 'redys-cli/references/credentials.md')], {}, 2);
    assert.equal(await readFile(file, 'utf8'), 'local');
  }
  const report = join(root, 'report.json');
  await assert.rejects(check('--out-file', report), { code: 1, stdout: '', stderr: '' });
  assert.deepEqual(JSON.parse(await readFile(report, 'utf8')), await run(status));
});
