import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './db.js';

let provided = null;

/** Use in-memory files instead of the disk. Pass an empty map to go back to disk. */
export function provideFiles(map) {
  provided = map && Object.keys(map).length ? map : null;
}

/** Read a project file by its path from the repository root. */
export function readBundled(name) {
  if (provided && Object.prototype.hasOwnProperty.call(provided, name)) {
    return Buffer.from(provided[name]);
  }
  return fs.readFileSync(path.join(ROOT, name));
}
