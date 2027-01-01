import { confirm, isCancel, password, select, text } from '@clack/prompts';
import { checkName, displayTarget, loadConfig, manageProfile, newProfile, profileUrl, saveLogin, selected } from './config.js';
import { effectiveStore, fail } from './storage.js';
import { endpoint, execute } from './client.js';
import { skills } from './skills.js';

const output = process.stderr;
const tty = () => process.stdin.isTTY && process.stdout.isTTY && output.isTTY;
const hint = '请在交互终端运行 init，或运行 profile add NAME，再通过 --profile NAME auth login --uri-stdin 传入连接串。';
async function answer(promise) {
  const result = await promise;
  if (isCancel(result)) fail('配置已取消。');
  return result;
}
export async function approve(message) {
  if (!tty()) fail('此变更需要在交互终端确认。', 'access_denied', 3);
  if (!await answer(confirm({ message, initialValue: false, output }))) fail('变更已取消。');
}
function choose(message, choices, initialValue) {
  return answer(select({ message, initialValue, output, options: choices.map(([value, label]) => ({ value, label })) }));
}
function askUrl() {
  return answer(password({ message: 'Redis 连接串（输入已隐藏）', output, validate(value) {
    try { displayTarget(value); } catch { return '请输入有效的 redis:// 或 rediss:// 连接串。'; }
  } }));
}
async function stdinUrl() {
  if (process.stdin.isTTY) fail('--uri-stdin requires a pipe.');
  let uri = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    uri += chunk;
    if (uri.length > 65538) fail('Connection string is too long.');
  }
  uri = uri.replace(/\r?\n$/, '');
  if (uri.length > 65536) fail('Connection string is too long.');
  return uri;
}
export async function login(options, timeout) {
  const c = await loadConfig();
  let name = options.profile;
  if (!name && !c.current && tty() && Object.keys(c.profiles).length > 1) {
    name = await choose('选择登录的 profile', Object.keys(c.profiles).map(n => [n, n]));
  }
  const p = selected(c, name, true);
  if (!options['uri-stdin'] && !tty()) fail(hint);
  const uri = options['uri-stdin'] ? await stdinUrl() : await askUrl();
  displayTarget(uri);
  if (!options['no-verify']) await execute(endpoint(uri), ['PING'], undefined, timeout);
  const saved = await saveLogin(p.name, uri);
  return { profile: p.name, target: saved.target, credentialSource: saved.credentialSource, stored: true, verified: !options['no-verify'] };
}
export async function init(name, options, timeout, meta) {
  if (options['url-env'] !== undefined) {
    const draft = newProfile(name ?? options.profile ?? 'default', options);
    await execute(endpoint(await profileUrl(draft)), ['PING'], undefined, timeout);
    return manageProfile('add', draft.name, { ...options, activate: true });
  }
  if (!tty()) fail(hint);
  const c = await loadConfig();
  name ??= options.profile;
  if (name === undefined && Object.keys(c.profiles).length) {
    name = await choose('选择要配置的 profile', [['', '新建 profile'], ...Object.values(c.profiles).map(p => [p.name, p.name + ' · ' + p.access])], c.current ?? '');
  }
  if (!name) name = await answer(text({ message: 'Profile 名称', defaultValue: 'default', placeholder: 'default', output,
    validate(value) { try { checkName(value || 'default'); } catch (err) { return err.message; } } }));
  if (!c.profiles[name]) checkName(name);
  let access = options.access ?? c.profiles[name]?.access ?? 'read-only';
  if (!['read-only', 'read-write'].includes(access)) fail('Expected access read-only or read-write.');
  const language = await choose('Completion language / 补全语言', [['en', 'English'], ['zh', '中文']], c.language);
  setup: for (;;) {
    output.write([
      '连接串示例',
      '  无密码          redis://localhost:6379',
      '  只有密码        redis://:PASSWORD@localhost:6379',
      '  有用户名和密码  redis://USERNAME:PASSWORD@localhost:6379',
      '同一连接可访问多个逻辑库。按命令加 --db 1 即可选择数据库 1；省略时使用 URL 指定的库或数据库 0。',
      '',
    ].join('\n'));
    const uri = await askUrl();
    access = await choose('此 profile 的访问权限', [['read-only', '只读'], ['read-write', '读写']], access);
    const target = await choose('安装 Redis Agent Skill', [['all', '共享目录和 Claude Code'], ['codex', '共享目录（Codex 等）'], ['claude', '仅 Claude Code'], ['skip', '跳过']], 'all');
    const display = displayTarget(uri);
    const { username, password: secret } = new URL(uri);
    const hasSecret = Boolean(username || secret);
    output.write('Profile ' + name + ' · ' + display + ' · ' + access + ' · ' + (hasSecret ? effectiveStore(c) : 'config') + '\n');
    if (!await answer(confirm({ message: '验证并保存此配置？', initialValue: true, output }))) fail('配置已取消。');
    for (;;) {
      try { await execute(endpoint(uri), ['PING'], undefined, timeout); break; }
      catch (err) {
        output.write('验证失败：' + err.message + '\n');
        const action = await choose('接下来如何处理？', [['retry', '重试'], ['edit', '修改连接信息'], ['cancel', '取消']], 'retry');
        if (action === 'cancel') fail('配置已取消。');
        if (action === 'edit') continue setup;
        continue;
      }
    }
    const saved = await saveLogin(name, uri, { access, language, activate: true });
    let installed = [];
    if (target !== 'skip') {
      try { installed = await skills('install', target); }
      catch { meta.warnings = ['Profile saved. Retry Skill installation with redys-cli skills install --target ' + target]; }
    }
    return { profile: name, access, target: display, credentialSource: saved.credentialSource, verified: true, skills: installed };
  }
}
