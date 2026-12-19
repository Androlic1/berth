#!/usr/bin/env node
import { BerthError } from '@berth/sdk';
import { run } from './commands.js';
import { UsageError } from './context.js';

run(process.argv.slice(2)).catch((error: unknown) => {
  if (error instanceof UsageError) console.error(`berth: ${error.message}`);
  else if (error instanceof BerthError) {
    console.error(`berth: the contract refused: ${error.errorName} (error ${error.code})`);
  } else if (error instanceof Error && !process.env.BERTH_DEBUG) {
    console.error(`berth: ${error.message}`);
  } else console.error(error);
  process.exitCode = 1;
});
