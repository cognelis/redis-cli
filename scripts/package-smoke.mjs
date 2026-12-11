// Exercise the packed files and its npm bin entry from a clean consumer project.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('..', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'redys-pack-'));
try {
  const npm = process.env.npm_execpath;
  const runNpm = (args, cwd) => execFileSync(process.execPath, [npm, ...args], { cwd, encoding: 'utf8' });
  const packed = JSON.parse(runNpm(['pack', '--json', '--ignore-scripts', '--pack-destination', dir], repo));
  const [pack] = Object.values(packed);
  const consumer = join(dir, 'consumer');
  mkdirSync(consumer);
  writeFileSync(join(consumer, 'package.json'), '{"private":true}');
  runNpm(['install', '--ignore-scripts', '--no-audit', '--no-fund', join(dir, pack.filename)], consumer);
  const installed = join(consumer, 'node_modules', '@cognelis', 'redys-cli');
  const manifest = JSON.parse(readFileSync(join(installed, 'package.json')));
  assert.equal(manifest.license, 'MIT');
  assert.equal(JSON.parse(readFileSync(join(repo, 'package-lock.json'))).packages[''].license, 'MIT');
  const license = readFileSync(join(installed, 'LICENSE'), 'utf8');
  assert.match(license, /^MIT License/);
  assert.equal(license, readFileSync(join(repo, 'LICENSE'), 'utf8'));
  const run = (...args) => execFileSync(process.execPath, [join(installed, manifest.bin['redys-cli']), ...args], {
    cwd: consumer, encoding: 'utf8', env: { ...process.env, HOME: consumer, CLAUDE_CONFIG_DIR: join(consumer, '.claude'), REDIS_CLI_CONFIG_DIR: join(dir, 'config') },
  });
  assert.equal(run('--version').trim(), pack.version);
  const markdown = run('skills', 'show');
  assert.match(markdown, /^---\n/);
  const frontmatter = markdown.split('\n---\n')[0];
  assert.ok(frontmatter.split('\n').includes('  cli-version: ' + pack.version));
  assert.ok(frontmatter.split('\n').includes('license: MIT'));
  for (const tool of ['.codex-plugin', '.claude-plugin']) {
    const plugin = JSON.parse(readFileSync(join(installed, 'skills', tool, 'plugin.json')));
    assert.equal(plugin.version, pack.version);
    assert.equal(plugin.license, 'MIT');
  }
  for (const skill of JSON.parse(run('skills', 'install')).data) {
    assert.equal(skill.status, 'installed');
    assert.match(readFileSync(join(skill.path, 'references', 'credentials.md'), 'utf8'), /--migrate/);
  }
  assert.match(run('completion', 'zsh'), /^#compdef redys-cli/);
  const output = join(dir, 'exports', 'plan.json');
  assert.equal(run('keys', 'scan', '--dry-run', '--out-file', output), '');
  assert.equal(JSON.parse(readFileSync(output)).data.executed, false);
  if (process.env.TESTED_PACKAGE_DIR) {
    copyFileSync(join(dir, pack.filename), join(process.env.TESTED_PACKAGE_DIR, pack.filename));
  }
  console.log('Verified packed redys-cli', pack.version);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
