import { realpathSync, statSync } from 'node:fs';
import { basename, dirname, resolve, sep } from 'node:path';
import { fail } from './storage.js';

// Resolve the existing prefix even for a config about to be created.
function location(path) {
  // Bun collapses '..' before following symlinks. Resolve the parent first.
  if (path.split(sep).includes('..')) path = resolve(location(dirname(path)), basename(path));
  try { return realpathSync.native(path); }
  catch (error) {
    const parent = dirname(path);
    if (error.code !== 'ENOENT' || parent === path) return resolve(path);
    return resolve(location(parent), basename(path));
  }
}

export function checkOutputPath(output, config) {
  let regular;
  try { regular = statSync(output).isFile(); }
  catch (error) { regular = error.code === 'ENOENT'; }
  if (!regular || output.endsWith(sep)) {
    fail('Expected a regular output file.');
  }
  if (overlapsOutput(output, [config, config + '.lock', resolve(dirname(config), 'credentials')])) {
    fail('Output must not overwrite configuration, locks or managed credentials.');
  }
}

export function overlapsOutput(output, paths) {
  const destinations = [location(output), location(resolve(output))];
  return paths.some(path => {
    const reserved = location(path);
    return resolve(output) === resolve(path) || destinations.some(file =>
      file === reserved || file.startsWith(reserved + sep) || reserved.startsWith(file + sep));
  });
}
