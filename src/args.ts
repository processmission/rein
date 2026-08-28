/**
 * CLI argument parsing for `rein`.
 *
 * Hand-rolled (no commander dependency): the surface is small and stable —
 * `rein`, `rein --ask "<prompt>"`, `rein "<prompt>"`, `rein ask "<prompt>"`,
 * and a handful of flags. Keeps the install small and the help text in one
 * place.
 *
 * @module rein/args
 */

export interface ReinArgs {
    /** Prompt text when invoked as `rein --ask`, `rein "..."`, or `rein ask`. */
    ask: string | null;
    /** Model id for this run only (never written back to settings). */
    model: string | null;
    /** Preset id for this run only. */
    preset: string | null;
    /** Session id to resume. */
    resume: string | null;
    /** Alternate cordis.yml path. */
    config: string | null;
    /** Auto-approve dsh approval requests. */
    yes: boolean;
    version: boolean;
    help: boolean;
}

const USAGE = `Usage: rein [--ask "<prompt>"] [options]

Commands:
  (none)              enter the interactive REPL
  "<prompt>"          run one prompt and exit
  ask "<prompt>"      run one prompt and exit

Options:
  --ask "<prompt>"    run one prompt and exit
  --model <id>        model id for this run only
  --preset <id>       preset id for this run only
  --resume <id>       resume a persisted session
  --config <path>     alternate cordis.yml (default ~/.rein/cordis.yml)
  --yes               auto-approve dsh approval requests
  --version           print version
  --help              show this help`;

export class ArgsError extends Error {}

/**
 * Parse process.argv (without the node/bin prefix) into {@link ReinArgs}.
 * Unknown flags fail loud with {@link ArgsError}; positional text is a direct
 * one-shot prompt unless the explicit `ask` command was used.
 */
export function parseArgs(argv: readonly string[]): ReinArgs {
    const out: ReinArgs = {
        ask: null,
        model: null,
        preset: null,
        resume: null,
        config: null,
        yes: false,
        version: false,
        help: false,
    };
    const take = (flag: string, i: number): string => {
        const value = argv[i + 1];
        if (value === undefined || value.startsWith('--')) {
            throw new ArgsError(`missing value for ${flag}`);
        }
        return value;
    };
    // Command-aware parsing: once `ask`, `--ask`, or a direct prompt starts,
    // every following non-flag token is prompt text (hyphen-leading included);
    // `--` ends option parsing everywhere; recognized flags keep working after
    // `ask` or a direct prompt (`rein ask --help` is help).
    const flagTarget = new Map<string, 'model' | 'preset' | 'resume' | 'config'>([
        ['--model', 'model'],
        ['--preset', 'preset'],
        ['--resume', 'resume'],
        ['--config', 'config'],
    ]);
    const booleanFlags = new Map<string, 'yes' | 'version' | 'help'>([
        ['--yes', 'yes'],
        ['-y', 'yes'],
        ['--version', 'version'],
        ['-V', 'version'],
        ['--help', 'help'],
        ['-h', 'help'],
    ]);
    const positionals: string[] = [];
    let commandSeen = false;
    let endOfOptions = false;
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (!endOfOptions && arg === '--') {
            endOfOptions = true;
            continue;
        }
        if (!endOfOptions && booleanFlags.has(arg)) {
            const target = booleanFlags.get(arg)!;
            out[target] = true;
            continue;
        }
        if (!endOfOptions && flagTarget.has(arg)) {
            out[flagTarget.get(arg)!] = take(arg, i++);
            continue;
        }
        if (!endOfOptions && arg === 'ask') {
            commandSeen = true;
            positionals.push(arg);
            continue;
        }
        if (!endOfOptions && arg === '--ask') {
            commandSeen = true;
            positionals.push(take(arg, i++));
            continue;
        }
        if (!endOfOptions && arg.startsWith('-') && arg !== '-') {
            if (commandSeen) {
                // Hyphen-leading prompt content after the command.
                positionals.push(arg);
                continue;
            }
            throw new ArgsError(`unknown option: ${arg}\n\n${USAGE}`);
        }
        positionals.push(arg);
        if (arg !== 'ask') commandSeen = true;
    }
    if (positionals.length > 0 && positionals[0] === 'ask') {
        out.ask = positionals.slice(1).join(' ');
        if (out.ask.trim() === '') {
            if (out.help || out.version) {
                out.ask = null;
            } else {
                throw new ArgsError('ask: a prompt is required, e.g. rein ask "run the tests"');
            }
        }
    } else if (positionals.length > 0) {
        out.ask = positionals.join(' ');
        if (out.ask.trim() === '') {
            if (out.help || out.version) {
                out.ask = null;
            } else {
                throw new ArgsError(`a prompt is required, e.g. rein "run the tests"`);
            }
        }
    }
    return out;
}

export function usage(): string {
    return USAGE;
}
