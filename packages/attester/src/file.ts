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
      let state: unknown;
      try {
        state = JSON.parse(readFileSync(file, 'utf8'));
      } catch {
        state = undefined;
      }
      // A state file is an object. Anything else was not written here, and
      // going on from it would lose what the file was meant to remember.
      if (typeof state !== 'object' || state === null || Array.isArray(state)) {
        throw new Error(
          `${file} does not hold a saved state: mend it, or delete it to start again from the ledger`,
        );
      }
      return state as Partial<S>;
    },
    save(state) {
      mkdirSync(dirname(file), { recursive: true });
      // Write to a temporary file first so a crash never leaves half a state.
      writeFileSync(`${file}.tmp`, JSON.stringify(state, null, 2));
      renameSync(`${file}.tmp`, file);
    },
  };
}
