import { realpathSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';

// Resolve the existing prefix even for a config about to be created.
function location(path) {
  const absolute = resolve(path);
  try { return realpathSync.native(absolute); }
  catch (error) {
    const parent = dirname(absolute);
    if (error.code !== 'ENOENT' || parent === absolute) return absolute;
    return resolve(location(parent), basename(absolute));
  }
}

export function conflictsWithConfig(output, config) {
  return resolve(output) === resolve(config) || location(output) === location(config);
}
