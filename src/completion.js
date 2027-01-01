import { skillTargetLabel, skillTargetNames } from './skill-targets.js';
import { readFile } from 'node:fs/promises';
import { commands, commandFlags, keyTypes, valueFlags } from './commands.js';
import { loadConfig } from './config.js';
import { fail, selectConfigFile } from './storage.js';

const shells = ['zsh', 'bash', 'fish', 'powershell', 'elvish'];
const enums = { type: keyTypes, output: ['auto', 'json', 'raw', 'table', 'text'], access: ['read-only', 'read-write'], target: skillTargetNames };
export function completionScript(shell) {
  if (!shells.includes(shell)) fail('Expected completion ' + shells.join('|') + '.');
  return readFile(new URL('./completions/' + shell, import.meta.url), 'utf8');
}

export async function suggestions(words, menu = false) {
  const partial = words.at(-1) ?? '';
  const args = [];
  const used = new Set();
  let pending, literal = false;
  for (const word of words.slice(0, -1)) {
    if (pending) { if (pending === 'config-file' && word.trim()) selectConfigFile(word); pending = undefined; continue; }
    if (word === '--') { literal = true; continue; }
    if (literal || !word.startsWith('-')) { args.push(word); continue; }
    const flag = word.slice(2).split('=')[0];
    used.add(flag);
    if (word.startsWith('--config-file=') && word.slice(14).trim()) selectConfigFile(word.slice(14));
    if (!word.includes('=') && valueFlags.includes(flag)) pending = flag;
  }

  if (args[0] === 'help') args.shift();
  if (args[0] === 'skill') args[0] = 'skills';
  const names = Object.keys(commands);
  const [group, sub, ...rest] = args;
  const name = names.includes(group) ? group : [group, sub].join('.');
  const def = Object.hasOwn(commands, name) ? commands[name] : undefined;
  const equal = !literal && !pending && /^(--([\w-]+)=)/.exec(partial);
  const flag = pending || equal?.[2];
  let choices = [];
  if (flag === 'profile' || (!flag && !partial.startsWith('-') && !rest.length &&
      ['profile.show', 'profile.use', 'profile.update', 'profile.remove', 'config.use'].includes(name))) {
    try { choices = Object.keys((await loadConfig()).profiles); } catch { return []; }
  } else if (flag) {
    choices = Object.hasOwn(enums, flag) ? enums[flag] : [];
  } else if (!literal && (partial.startsWith('-') || (!partial && def && args.length >= name.split('.').length + (def.args ? def.args.split(' ').length : 0)))) {
    const flags = def ? commandFlags(name) : ['config-file', 'profile', 'db', 'output', 'raw', 'json', 'dry-run', 'out-file', 'timeout', 'timeout-seconds'];
    choices = [...flags, 'help', ...(!group ? ['version'] : [])].filter(f => !used.has(f)).map(f => '--' + f);
  } else if (!group) {
    choices = [...names.map(n => n.split('.')[0]), 'help', 'skill'];
  } else if (!sub && !def) {
    choices = names.filter(n => n.startsWith(group + '.')).map(n => n.split('.')[1]);
  } else if (group === 'completion' && !sub) {
    choices = shells;
  } else if (name === 'config.set' && !rest.length) {
    choices = ['credential-store', 'language', 'default-profile'];
  } else if (name === 'config.set' && rest.length === 1 && rest[0] === 'language') {
    choices = ['en', 'zh'];
  } else if (name === 'config.set' && rest.length === 1 && rest[0] === 'default-profile') {
    choices = Object.keys((await loadConfig().catch(() => ({ profiles: {} }))).profiles);
  } else if (name === 'config.set' && rest.length === 1 && rest[0] === 'credential-store') {
    choices = ['keychain', ...(process.platform === 'darwin' ? ['security'] : []), 'file'];
  }

  const kind = flag || (def && !choices[0]?.startsWith('--')) ? 'value'
    : choices[0]?.startsWith('--') ? 'option' : 'command';
  const chinese = menu && (await loadConfig().catch(() => null))?.language === 'zh';
  const context = kind === 'option' ? 'flags' : kind === 'command' ? group ?? 'root'
    : flag ?? (name === 'config.set' ? rest[0] ?? name : '');
  return [...new Set(choices)].flatMap(token => {
    const value = equal ? equal[1] + token : token;
    if (!value.startsWith(partial)) return [];
    if (!menu) return [value];
    const label = context === 'target' ? skillTargetLabel(token) : labels[context + '.' + token] ?? (kind === 'value' ? undefined : labels[token]);
    return [[value, label?.[chinese ? 1 : 0] ?? '', kind].join('\t')];
  });
}

const labels = {
  "databases": ["List logical databases", '列出逻辑数据库'],
  "keys": ["Inspect and manage keys", '查看和管理键'],
  "string": ["Read and write strings", '读写字符串'],
  "hash": ["Read hash fields", '读取哈希字段'],
  "set": ["Scan sets", '遍历集合'],
  "list": ["Read lists", '读取列表'],
  "zset": ["Read sorted sets", '读取有序集合'],
  "stream": ["Read or append stream entries", '读取或追加消息'],
  "profile.list": ["List saved profiles", "列出已保存的 profile"],
  "databases.list": ["Show logical database numbers", '显示数据库编号范围'],
  "scan": ["Read one scan page", '按游标读取一页'],
  "type": ["Show the key type", '查看键类型'],
  "ttl": ["Show the remaining lifetime", '查看剩余有效期'],
  "delete": ["Delete a key", '删除键'],
  "mget": ["Read multiple strings in key order", "按键顺序批量读取字符串"],
  "--type": ["Filter keys by Redis type", "按 Redis 数据类型筛选键"],
  "get": ["Read a value", '读取值'],
  "string.set": ["Set a string value", '设置字符串'],
  "range": ["Read a range", '读取一段数据'],
  "stream.add": ["Append a stream entry", '追加消息'],
  "auth.check": ["Verify credentials", "验证凭据"],
  "auth.status": ["Show the credential source", "显示凭据来源"],
  "config.set": ["Change a configuration setting", "修改配置项"],
  "profile.add": ["Add a profile", "添加 profile"],
  "--config-file": ["Select the configuration file", "选择配置文件"],
  "--timeout": ["Set the timeout in seconds", '设置超时秒数'],
  "--timeout-seconds": ["Set the timeout in seconds", "设置超时秒数"],
  "--json": ["Print JSON", "输出 JSON"],
  "--no-update-check": ["Skip the update check", "跳过更新检查"],
  "--all": ["Read all scan pages", '读取全部扫描页'],
  "--max-pages": ["Limit scan pages", '设置最多扫描页数'],
  "--help": ["Show command help", "显示命令帮助"],
  "--version": ["Show the CLI version", "显示 CLI 版本"],
  "--profile": ["Select a profile", "选择 profile"],
  "--db": ["Select a logical database", '选择逻辑数据库'],
  "--raw": ["Print only the JSON payload", "只输出 JSON 数据"],
  "--dry-run": ["Preview without executing", "预览而不执行"],
  "--check": ["Exit 1 unless all Skills match", "Skill 有差异时返回 1"],
  "--out-file": ["Save output to a regular file", "保存输出到普通文件"],
  "--output": ["Select the output format", "选择输出格式"],
  "--yes": ["Confirm the operation", '确认操作'],
  "--ttl": ["Set the lifetime in seconds", '设置有效期（秒）'],
  "--offset": ["Set the starting offset", '设置起始偏移'],
  "--count": ["Set the number of items", '设置读取数量'],
  "--start": ["Set the first stream ID", '起始消息 ID'],
  "--pattern": ["Filter keys or members", '筛选键或成员'],
  "--cursor": ["Resume from a cursor", '从游标继续'],
  "--access": ["Set the access mode", '设置读写权限'],
  "--description": ["Describe the connection", '设置连接说明'],
  "skills.targets": ["List Skill targets and directories", "列出 Skill 目标和目录"],
  "--dir": ["Choose a skills root directory", "指定 Skill 根目录"],
  "--target": ["Select an agent", "选择 Agent"],
  "--url-env": ["Select a connection URL environment variable", '指定连接串环境变量'],
  "--disabled-tools": ["Disable operations", '禁用指定操作'],
  "--confirmation-required-tools": ["Choose operations requiring confirmation", '指定需要确认的操作'],
  "--migrate": ["Migrate stored credentials", "迁移已保存的凭据"],
  "--uri-stdin": ["Read the URL from stdin", '从标准输入读取连接串'],
  "--no-verify": ["Skip connection verification", "跳过连接验证"],
  "root.init": ["Set up a connection", "交互配置连接"],
  "root.doctor": ["Check connection health", "检查连接状态"],
  "root.auth": ["Manage credentials", "管理凭据"],
  "root.profile": ["Manage profiles", "管理 profile"],
  "root.config": ["Manage configuration", "管理配置"],
  "root.skills": ["Manage agent Skills", "管理 Agent Skill"],
  "root.skill": ["Manage agent Skills", "管理 Agent Skill"],
  "root.completion": ["Generate shell completions", "生成 Shell 补全脚本"],
  "root.version": ["Show the CLI version", "显示 CLI 版本"],
  "root.help": ["Show command help", "显示命令帮助"],
  "profile.show": ["Show profile details", "显示 profile 详情"],
  "profile.update": ["Update a profile", "更新 profile"],
  "profile.remove": ["Remove a profile", "删除 profile"],
  "profile.use": ["Select the current profile", "选择当前 profile"],
  "config.path": ["Show the configuration file path", "显示配置文件路径"],
  "config.show": ["Show configuration", "显示配置"],
  "config.use": ["Select the current profile", "选择当前 profile"],
  "auth.login": ["Save credentials", "保存凭据"],
  "auth.logout": ["Remove saved credentials", "移除已保存的凭据"],
  "skills.status": ["Check installed Skill files", "检查已安装的 Skill 文件"],
  "skills.install": ["Install or update Skills", "安装或更新 Skill"],
  "skills.show": ["Show the bundled Skill", "显示随包 Skill"],
  "config.set.language": ["Completion language", "补全语言"],
  "config.set.default-profile": ["Default profile", "默认 profile"],
  "config.set.credential-store": ["Credential store", "凭据存储"],
  "language.en": ["English", "英文"],
  "language.zh": ["Chinese", "中文"],
  "credential-store.keychain": ["System keychain", "系统钥匙串"],
  "credential-store.security": ["macOS keychain via security", "通过 security 访问 macOS 钥匙串"],
  "credential-store.file": ["Private local file", "本地私有文件"],
  "output.auto": ["Choose automatically", "自动选择"],
  "output.json": ["JSON envelope", "JSON 封装"],
  "output.raw": ["JSON payload", "JSON 数据"],
  "output.table": ["Table", "表格"],
  "output.text": ["Text", "文本"],
};
