import { constants } from 'node:fs';
import { lstat, open, readFile } from 'node:fs/promises';
import { overlapsOutput } from './output-path.js';
import { selectSkillRoots } from './skill-targets.js';
import { dirname, join } from 'node:path';
import pkg from '../package.json' with { type: 'json' };
import { atomicWrite, fail } from './storage.js';

const source = new URL('../skills/redys-cli/', import.meta.url);
const managed = ['SKILL.md', 'references/credentials.md'];
export const bundledSkill = () => readFile(new URL('SKILL.md', source), 'utf8');

async function inspect(directory, relative, expected) {
  try {
    for (const root of [dirname(dirname(directory)), dirname(directory)]) {
      if (!(await lstat(root)).isDirectory()) return { status: 'unreadable' };
    }
    let parent = directory;
    for (const part of ['', ...relative.split('/').slice(0, -1)]) {
      parent = join(parent, part);
      if (!(await lstat(parent)).isDirectory()) return { status: 'unreadable' };
    }
    const path = join(directory, relative);
    if (!(await lstat(path)).isFile()) return { status: 'unreadable' };
    const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
    try {
      const stat = await file.stat();
      if (!stat.isFile()) return { status: 'unreadable' };
      if (stat.size > 1024 * 1024) return { status: 'different' };
      const content = await file.readFile();
      const header = content.toString('utf8', 0, 4096).split('\n---\n', 1)[0];
      const version = relative === 'SKILL.md' && header.startsWith('---\n') ? /^(?:version|  cli-version): (\S+)$/m.exec(header)?.[1] : undefined;
      return { status: content.equals(expected) ? 'current' : 'different', version };
    } finally { await file.close(); }
  } catch (error) { return { status: error.code === 'ENOENT' ? 'missing' : 'unreadable' }; }
}

export async function skills(action, target, dir, output) {
  const roots = selectSkillRoots(target, dir);
  const bundled = new Map(await Promise.all(managed.map(async name => [name, await readFile(new URL(name, source))])));
  const results = [];
  for (const {target: agent, path: root} of roots) {
    const path = join(root, 'redys-cli');
    const result = { agent, target: agent, skill: 'redys-cli', path, directory: path, bundledVersion: pkg.version,
      installedVersion: null, missingFiles: [], changedFiles: [], unreadableFiles: [] };
    for (const [relative, expected] of bundled) {
      const { status, version } = await inspect(path, relative, expected);
      if (relative === 'SKILL.md') result.installedVersion = version ?? null;
      if (status === 'missing') result.missingFiles.push(relative);
      if (status === 'different') result.changedFiles.push(relative);
      if (status === 'unreadable') result.unreadableFiles.push(relative);
    }
    result.status = result.unreadableFiles.length ? 'unreadable' : result.missingFiles.includes('SKILL.md') ? 'missing'
      : result.missingFiles.length || result.changedFiles.length ? 'different' : 'current';
    results.push(result);
  }
  if (output && overlapsOutput(output, results.flatMap(row => managed.map(file => join(row.path, file))))) {
    fail('Output conflicts with managed Skill files.');
  }
  if (action === 'install') {
    if (results.some(result => result.unreadableFiles.length)) fail('Cannot inspect managed Skill files. Check skills status.', 'skill_unreadable', 3);
    for (const result of results) {
      for (const relative of [...result.missingFiles, ...result.changedFiles]) {
        await atomicWrite(join(result.path, relative), bundled.get(relative));
      }
      result.status = result.status === 'current' ? 'unchanged' : result.status === 'missing' ? 'installed' : 'updated';
      result.installedVersion = pkg.version;
    }
  }
  return results;
}
