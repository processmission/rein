#!/usr/bin/env node
/**
 * `rein` entry: parse args, initialize the layout, boot the composition, and
 * dispatch to the one-shot driver or the REPL.
 *
 * @module rein/bin
 */

import { ArgsError, parseArgs, usage } from './args.js';
import { bootRein } from './boot.js';
import { runAsk } from './driver.js';
import { startRepl } from './plugins/repl.js';
import { createCliTerminal } from './term.js';
import { VERSION } from './version.js';

async function main(): Promise<number> {
    const argv = process.argv.slice(2);
    const args = parseArgs(argv);
    if (args.help) {
        process.stdout.write(usage() + '\n');
        return 0;
    }
    if (args.version) {
        process.stdout.write(`rein ${VERSION}\n`);
        return 0;
    }
    const term = createCliTerminal({
        yes: args.yes,
        interactive: args.ask === null,
    });
    const ctx = await bootRein({ cwd: process.cwd(), configFlag: args.config, terminal: term });
    try {
        if (args.ask !== null) {
            return await runAsk(ctx, term, args.ask, args);
        }
        return await startRepl(ctx, term, args);
    } finally {
        // One-shot mode owns the same terminal lifecycle as the REPL: an
        // interactive approval created a readline interface that must be
        // closed (idempotent) or the process stays attached to the TTY.
        term.close();
        await ctx.fiber.dispose();
    }
}

main()
    .then((code) => {
        process.exitCode = code;
    })
    .catch((error) => {
        const detail = error instanceof ArgsError ? `${error.message}\n` : `rein: ${error instanceof Error ? error.message : String(error)}\n`;
        process.stderr.write(detail);
        process.exitCode = 2;
    });
