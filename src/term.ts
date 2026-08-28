/**
 * Terminal seam shared by the bin, the REPL, and the approval answerer.
 *
 * One input mechanism owns stdin for the whole process. Interactive stdin
 * goes through a single readline interface; piped stdin is read through a
 * plain line splitter, because `readline/promises` never settles a question
 * issued after the piped stream has ended. `question()` and `confirm()` are
 * serialized, so an approval prompt issued mid-turn can never race the REPL
 * prompt for the same input line. `--yes` auto-approves; a non-TTY stdin
 * fails closed on confirm.
 *
 * @module rein/term
 */

import { closeSync, openSync } from 'node:fs';
import { type CompleterResult, type Key } from 'node:readline';
import { createInterface, type Completer, type Interface } from 'node:readline/promises';
import type { Readable, Writable } from 'node:stream';
import { ReadStream as TtyReadStream, WriteStream as TtyWriteStream } from 'node:tty';

export type TerminalCompleter = Completer;

export interface ReinTerminal {
    /** Whether a human-facing interaction is active, independent of transport type. */
    readonly interactive: boolean;
    /** Whether the transport supports TTY readline editing and completion. */
    readonly tty: boolean;
    /** Current output width used to format line-oriented pickers and completion. */
    readonly columns: number;
    /** `--yes` is in effect: answer every approval question with yes. */
    readonly yesMode: boolean;
    /** Write one line to stdout. */
    out(line: string): void;
    /** Write raw text to stdout (streaming, no newline added). */
    write(text: string): void;
    /** Write one line to stderr. */
    err(line: string): void;
    /** Read one input line (REPL prompt); rejects when stdin is exhausted or interrupted. */
    question(prompt: string): Promise<string>;
    /** Replace the interactive readline completer; omitted disables completion. */
    setCompleter(completer: TerminalCompleter | undefined): void;
    /** Seed TTY editor history before the first question. Newest entry first. */
    setHistory(entries: readonly string[]): void;
    /** Handle Escape/Ctrl+[ keypresses; only available on a real TTY. */
    setEscapeHandler(handler: (() => void) | undefined): void;
    /** Set a sanitized terminal title, or clear it when omitted. TTY only. */
    setTitle(title?: string): void;
    /** Settle a pending read with rejection and refuse further reads. */
    interrupt(): void;
    /**
     * Ask a yes/no question. `yesMode` short-circuits to true; a non-TTY
     * stdin fails closed with false; otherwise read one line. An aborted
     * `signal` settles the prompt (closing the read) so the input seam is
     * never left locked behind a withdrawn approval.
     */
    confirm(question: string, signal?: AbortSignal): Promise<boolean>;
    /** Close the underlying interface. */
    close(): void;
}

/** Piped-stdin line reader that settles even when the stream has ended. */
class PipeLines {
    private buffer = '';
    private lines: string[] = [];
    private waiters: Array<{ resolve(line: string): void; reject(error: Error): void }> = [];
    private ended = false;
    private readonly closedError = new Error('stdin closed');
    private readonly onData = (chunk: string): void => {
        this.buffer += chunk;
        const parts = this.buffer.split('\n');
        this.buffer = parts.pop() ?? '';
        this.lines.push(...parts);
        this.drain();
    };
    private readonly onEnd = (): void => {
        this.end();
    };
    private readonly onError = (): void => {
        this.ended = true;
        this.drain();
    };

    /** Settle pending waiters, then detach stdin so the loop can drain. */
    end(): void {
        if (this.ended) return;
        this.ended = true;
        if (this.buffer !== '') {
            this.lines.push(this.buffer);
            this.buffer = '';
        }
        this.drain();
        this.input.removeListener('data', this.onData);
        this.input.removeListener('end', this.onEnd);
        this.input.removeListener('error', this.onError);
        // An open stdin stays in flowing mode after the last data listener is
        // removed and would keep the process alive; pause it explicitly.
        this.input.pause();
    }

    constructor(private readonly input: Readable) {
        input.setEncoding('utf8');
        input.on('data', this.onData);
        input.on('end', this.onEnd);
        input.on('error', this.onError);
    }

    private drain(): void {
        while (this.waiters.length > 0 && this.lines.length > 0) {
            const waiter = this.waiters.shift()!;
            waiter.resolve(this.lines.shift()!);
        }
        while (this.waiters.length > 0 && this.ended) {
            const waiter = this.waiters.shift()!;
            waiter.reject(this.closedError);
        }
    }

    next(signal?: AbortSignal): Promise<string> {
        if (signal?.aborted) return Promise.reject(new Error('stdin interrupted'));
        if (this.lines.length > 0) return Promise.resolve(this.lines.shift()!);
        if (this.ended) return Promise.reject(this.closedError);
        return new Promise<string>((resolve, reject) => {
            let waiter: { resolve(line: string): void; reject(error: Error): void };
            const release = (): void => signal?.removeEventListener('abort', onAbort);
            const onAbort = (): void => {
                const index = this.waiters.indexOf(waiter);
                if (index >= 0) this.waiters.splice(index, 1);
                release();
                reject(new Error('stdin interrupted'));
            };
            waiter = {
                resolve(line): void {
                    release();
                    resolve(line);
                },
                reject(error): void {
                    release();
                    reject(error);
                },
            };
            signal?.addEventListener('abort', onAbort, { once: true });
            this.waiters.push(waiter);
        });
    }
}

export interface CreateTerminalOptions {
    yes: boolean;
    /** Injectable streams for tests; defaults to the process streams. */
    stdin?: Readable;
    stdout?: Writable;
    /** Error stream for `err()`; defaults to process.stderr. */
    stderr?: Writable;
    /** Override TTY detection for tests. */
    isTTY?: boolean;
    /** Force human-interactive behavior even when the transport is not a TTY. */
    humanInteractive?: boolean;
    /** Recover the controlling terminal after the CLI classifies inherited stdin as idle. */
    recoverControllingTTY?: boolean;
}

export interface CreateCliTerminalOptions {
    yes: boolean;
    /** True for the no-argument REPL; false for one-shot ask mode. */
    interactive: boolean;
}

interface ControllingTerminal {
    readonly input: TtyReadStream;
    readonly output: TtyWriteStream;
    close(): void;
}

function openControllingTerminal(): ControllingTerminal | undefined {
    if (process.platform === 'win32') return undefined;
    let inputFd: number | undefined;
    let outputFd: number | undefined;
    try {
        inputFd = openSync('/dev/tty', 'r');
        outputFd = openSync('/dev/tty', 'w');
        const input = new TtyReadStream(inputFd);
        const output = new TtyWriteStream(outputFd);
        let closed = false;
        return {
            input,
            output,
            close(): void {
                if (closed) return;
                closed = true;
                input.destroy();
                output.end();
            },
        };
    } catch {
        if (inputFd !== undefined) closeSync(inputFd);
        if (outputFd !== undefined) closeSync(outputFd);
        return undefined;
    }
}

/** Select process stdin or the controlling terminal for the top-level CLI. */
export function createCliTerminal(options: CreateCliTerminalOptions): ReinTerminal {
    return createTerminal({
        yes: options.yes,
        recoverControllingTTY: options.interactive,
        ...(options.interactive ? { humanInteractive: true } : {}),
    });
}

export function createTerminal(options: CreateTerminalOptions): ReinTerminal {
    const inheritedInput = options.stdin ?? process.stdin;
    const controlling = options.recoverControllingTTY === true
        && options.stdin === undefined
        && options.isTTY === undefined
        && (inheritedInput as NodeJS.ReadStream).isTTY !== true
        ? openControllingTerminal()
        : undefined;
    const input = controlling?.input ?? inheritedInput;
    const output = options.stdout ?? controlling?.output ?? process.stdout;
    const errorOutput = options.stderr ?? controlling?.output ?? process.stderr;
    const tty = options.isTTY ?? (controlling !== undefined || (input as NodeJS.ReadStream).isTTY === true);
    const interactive = options.humanInteractive ?? tty;
    let rl: Interface | null = null;
    let pipes: PipeLines | null = null;
    let chain: Promise<unknown> = Promise.resolve();
    let interrupted = false;
    const interruptError = new Error('stdin interrupted');
    let completer: TerminalCompleter = (line): CompleterResult => [[], line];
    let initialHistory: string[] = [];
    let escapeHandler: (() => void) | undefined;
    let keypressEventsReady = false;
    const onKeypress = (_text: string, key: Key): void => {
        if (key.name === 'escape') escapeHandler?.();
    };

    const prepareKeypressEvents = (): void => {
        if (!tty || keypressEventsReady) return;
        input.on('keypress', onKeypress);
        keypressEventsReady = true;
    };

    const withLock = <T>(work: () => Promise<T>): Promise<T> => {
        const next = chain.then(work, work);
        chain = next.then(
            () => undefined,
            () => undefined,
        );
        return next;
    };

    const questionInteractive = (prompt: string, signal?: AbortSignal): Promise<string> => {
        if (interrupted) return Promise.reject(interruptError);
        if (signal?.aborted) return Promise.reject(new Error('stdin interrupted'));
        if (rl === null) {
            rl = createInterface({
                input,
                output,
                terminal: tty,
                completer: (line) => completer(line),
                history: initialHistory,
                historySize: 500,
                removeHistoryDuplicates: true,
            });
            // readline attaches its own keypress decoder first, so bytes that
            // arrived before the Interface existed are delivered to the line
            // editor instead of being consumed by the Escape side channel.
            prepareKeypressEvents();
        }
        // Race the question against interface close (Ctrl+D) and the caller's
        // abort signal; on abort the interface is closed so the pending
        // question settles and the shared read lock is released.
        const active = rl;
        return new Promise<string>((resolve, reject) => {
            const onClose = (): void => {
                if (rl === active) rl = null;
                reject(new Error('stdin closed'));
            };
            const onAbort = (): void => {
                active.close();
                if (rl === active) rl = null;
            };
            if (signal) signal.addEventListener('abort', onAbort, { once: true });
            active.once('close', onClose);
            // readline must own the prompt text. Writing it beside an empty
            // question looks correct initially, but a resize redraws the
            // Interface's empty prompt and erases the visible `❯` / `…`.
            active.question(prompt).then(
                (answer) => {
                    active.removeListener('close', onClose);
                    if (signal) signal.removeEventListener('abort', onAbort);
                    resolve(answer);
                },
                (error: unknown) => {
                    active.removeListener('close', onClose);
                    if (signal) signal.removeEventListener('abort', onAbort);
                    reject(error instanceof Error ? error : new Error(String(error)));
                },
            );
        });
    };

    const questionPiped = (prompt: string, signal?: AbortSignal): Promise<string> => {
        if (interrupted) return Promise.reject(interruptError);
        if (signal?.aborted) return Promise.reject(interruptError);
        if (interactive && prompt !== '') output.write(prompt);
        if (pipes === null) pipes = new PipeLines(input);
        return pipes.next(signal);
    };

    return {
        interactive,
        tty,
        get columns(): number {
            const columns = (output as Writable & { columns?: number }).columns;
            return typeof columns === 'number' && columns > 0 ? columns : 100;
        },
        yesMode: options.yes,
        out(line: string): void {
            output.write(line + '\n');
        },
        write(text: string): void {
            output.write(text);
        },
        err(line: string): void {
            errorOutput.write(line + '\n');
        },
        question(prompt: string): Promise<string> {
            return withLock(async () => (tty ? await questionInteractive(prompt) : await questionPiped(prompt)));
        },
        setCompleter(next: TerminalCompleter | undefined): void {
            completer = next ?? ((line): CompleterResult => [[], line]);
        },
        setHistory(entries: readonly string[]): void {
            // The REPL calls this before its first question. Refuse to rebuild
            // an active Interface because doing so could steal a line from an
            // approval or user-question prompt sharing this seam.
            if (rl !== null) return;
            initialHistory = [...entries].slice(0, 500);
        },
        setEscapeHandler(handler: (() => void) | undefined): void {
            escapeHandler = handler;
            if (handler !== undefined && rl !== null) prepareKeypressEvents();
        },
        setTitle(title?: string): void {
            if (!tty) return;
            output.write(`\u001b]2;${title === undefined ? '' : boundedTerminalTitle(title)}\u0007`);
        },
        async confirm(question: string, signal?: AbortSignal): Promise<boolean> {
            if (options.yes) return true;
            if (!interactive) return false;
            if (signal?.aborted) return false;
            return await withLock(async () => {
                if (signal?.aborted) return false;
                try {
                    let answer: string;
                    if (tty) {
                        answer = await questionInteractive(question, signal);
                    } else {
                        answer = await questionPiped(question, signal);
                    }
                    return /^\s*y(?:es)?\s*$/i.test(answer);
                } catch (error) {
                    // The abort closes the readline interface, which surfaces
                    // as a closed-input rejection; an aborted question is a
                    // settled "no", never an error.
                    if (signal?.aborted) return false;
                    throw error;
                }
            });
        },
        interrupt(): void {
            interrupted = true;
            pipes?.end();
            if (rl !== null) rl.close();
        },
        close(): void {
            interrupted = true;
            pipes?.end();
            if (rl !== null) rl.close();
            if (keypressEventsReady) input.removeListener('keypress', onKeypress);
            controlling?.close();
        },
    };
}

const TERMINAL_TITLE_MAX_BYTES = 128;

/** Remove control characters and truncate on a UTF-8 boundary. */
function boundedTerminalTitle(raw: string): string {
    const safe = [...raw].filter(character => {
        const codepoint = character.codePointAt(0)!;
        return codepoint >= 0x20 && !(codepoint >= 0x7f && codepoint <= 0x9f);
    }).join('');
    if (Buffer.byteLength(safe) <= TERMINAL_TITLE_MAX_BYTES) return safe;
    const marker = '…';
    const limit = TERMINAL_TITLE_MAX_BYTES - Buffer.byteLength(marker);
    let result = '';
    for (const character of safe) {
        if (Buffer.byteLength(result + character) > limit) break;
        result += character;
    }
    return result + marker;
}

/** ANSI CSI / OSC escape sequence scrubber for tool output. */
export function stripAnsi(text: string): string {
    // eslint-disable-next-line no-control-regex
    return text.replace(/\u001b\[[0-9;?]*[a-zA-Z]|\u001b\][^\u0007]*(\u0007|\u001b\\)/g, '');
}
