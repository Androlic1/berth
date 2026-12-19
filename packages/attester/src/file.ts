import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { AttesterState } from './attester.js';

/**
 * Keeps state in a JSON file: the attester's, or with another type
 * argument the notifier's.
 */
export function fileStore<S = AttesterState>(
  file: string,
): { load(): Partial<S> | undefined; save(state: S): void } {
  return {
    load() {
      if (!existsSync(file)) return undefined;
      return JSON.parse(readFileSync(file, 'utf8')) as Partial<S>;
    },
    save(state) {
      mkdirSync(dirname(file), { recursive: true });
      // Write to a temporary file first so a crash never leaves half a state.
      writeFileSync(`${file}.tmp`, JSON.stringify(state, null, 2));
      renameSync(`${file}.tmp`, file);
    },
  };
}
