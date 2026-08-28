import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { createTerminal } from '../src/term.ts';

async function waitForOutput(read: () => string, needle: string): Promise<void> {
    const deadline = Date.now() + 2_000;
    while (!read().includes(needle)) {
        if (Date.now() >= deadline) throw new Error(`terminal did not render ${needle}`);
        await new Promise(resolve => setImmediate(resolve));
    }
}

test('piped approval fails closed while yes mode is an explicit allow', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const safe = createTerminal({ yes: false, stdin: input, stdout: output, stderr: output, isTTY: false });
    try {
        assert.equal(await safe.confirm('approve? '), false);
    } finally {
        safe.close();
    }

    const yes = createTerminal({ yes: true, stdin: new PassThrough(), stdout: new PassThrough(), isTTY: false });
    try {
        assert.equal(await yes.confirm('approve? '), true);
    } finally {
        yes.close();
    }
});

test('interactive questions and approvals serialize access to one input stream', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    let rendered = '';
    output.on('data', (chunk: Buffer) => {
        rendered += chunk.toString();
    });
    const term = createTerminal({ yes: false, stdin: input, stdout: output, stderr: output, isTTY: true });
    try {
        const answer = term.question('question> ');
        const approval = term.confirm('approve? ');
        await waitForOutput(() => rendered, 'question> ');
        input.write('hello\n');
        assert.equal(await answer, 'hello');
        await waitForOutput(() => rendered, 'approve? ');
        input.write('n\n');
        assert.equal(await approval, false);
    } finally {
        term.close();
    }
});

test('TTY history is seeded newest-first and Escape has one endpoint handler', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    let rendered = '';
    output.on('data', (chunk: Buffer) => {
        rendered += chunk.toString();
    });
    const term = createTerminal({ yes: false, stdin: input, stdout: output, stderr: output, isTTY: true });
    let escapes = 0;
    try {
        term.setHistory(['latest prompt', 'older prompt']);
        term.setEscapeHandler(() => {
            escapes += 1;
        });
        const answer = term.question('❯ ');
        await waitForOutput(() => rendered, '❯ ');
        input.write('\x1b[A\n');
        assert.equal(await answer, 'latest prompt');

        input.emit('keypress', '', { name: 'escape' });
        assert.equal(escapes, 1);
    } finally {
        term.close();
    }
});

test('TTY redraw keeps the active prompt visible after resize', async () => {
    const input = new PassThrough();
    const output = new PassThrough() as PassThrough & { columns: number };
    output.columns = 100;
    let rendered = '';
    output.on('data', (chunk: Buffer) => {
        rendered += chunk.toString();
    });
    const term = createTerminal({ yes: false, stdin: input, stdout: output, stderr: output, isTTY: true });
    try {
        const answer = term.question('❯ ');
        await waitForOutput(() => rendered, '❯ ');
        const redrawStart = rendered.length;
        output.emit('resize');
        await new Promise(resolve => setImmediate(resolve));
        assert.match(rendered.slice(redrawStart), /❯ /, 'readline redraw must own and preserve the prompt');
        input.write('hello\n');
        assert.equal(await answer, 'hello');
    } finally {
        term.close();
    }
});

test('terminal titles are sanitized and never leak to non-TTY output', () => {
    const ttyOutput = new PassThrough();
    let ttyRendered = '';
    ttyOutput.on('data', (chunk: Buffer) => {
        ttyRendered += chunk.toString();
    });
    const tty = createTerminal({ yes: false, stdin: new PassThrough(), stdout: ttyOutput, isTTY: true });
    try {
        tty.setTitle(`rein · safe\x07\x1b]2;owned${'é'.repeat(100)}`);
        tty.setTitle();
        assert.match(ttyRendered, /^\x1b\]2;rein · safe\]2;owned/);
        const firstTitle = ttyRendered.split('\x07')[0]!.slice('\x1b]2;'.length);
        assert.doesNotMatch(firstTitle, /\x1b/);
        assert.ok(Buffer.byteLength(firstTitle) <= 128);
        assert.ok(ttyRendered.endsWith('\x1b]2;\x07'));
    } finally {
        tty.close();
    }

    const plainOutput = new PassThrough();
    let plainRendered = '';
    plainOutput.on('data', (chunk: Buffer) => {
        plainRendered += chunk.toString();
    });
    const plain = createTerminal({ yes: false, stdin: new PassThrough(), stdout: plainOutput, isTTY: false });
    try {
        plain.setTitle('must stay hidden');
        assert.equal(plainRendered, '');
    } finally {
        plain.close();
    }
});
