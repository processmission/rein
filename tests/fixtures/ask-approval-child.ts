/**
 * Child fixture for the one-shot terminal lifecycle regression: runs the
 * exported ask runner with an INTERACTIVE terminal over a never-fed stream
 * and a stub adapter issuing a dsh sandbox escalation; the parent answers the
 * approval with `y`, the turn completes (allowed-once), and the child's
 * outer finally — mirroring the bin lifecycle — must close the terminal so
 * the process exits instead of hanging on the readline interface.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import { LlmAdapter } from '@deepseek-ai/dsh-llm';
import type { GenerateOptions, LlmProviderInfo, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm';
import { bootRein } from '../../src/boot.ts';
import { runAsk } from '../../src/driver.ts';
import { createTerminal } from '../../src/term.ts';

class StubAdapter extends LlmAdapter {
    override providerInfo(provider: string): LlmProviderInfo {
        return { id: provider, name: 'stub' };
    }

    override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
        return Promise.resolve({ provider, id: model, name: model, context: { contextWindow: 100_000 } });
    }

    override listModels(): Promise<never[]> {
        return Promise.resolve([]);
    }

    override async *stream(options: GenerateOptions): AsyncIterable<StreamChunk> {
        const reversed = [...options.messages].reverse();
        const hasToolResult = reversed[0]?.role === 'user' && reversed[0].content.some((b) => b.type === 'tool-result');
        if (hasToolResult) {
            yield { type: 'block-start', index: 0, blockType: 'text' };
            yield { type: 'text-delta', index: 0, text: 'approved' };
            yield { type: 'block-end', index: 0, block: { type: 'text', text: 'approved' } };
            yield { type: 'finish', reason: { kind: 'stop' } };
            return;
        }
        yield { type: 'block-start', index: 0, blockType: 'tool-call' };
        const args = JSON.stringify({ command: 'printf approval-ok', description: 'Run approval integration check', sandbox_permissions: 'danger-full-access', justification: 'run the approval integration check' });
        yield { type: 'tool-call-delta', index: 0, id: 'call-rm' as never, name: 'bash', argumentsDelta: args };
        yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'call-rm' as never, name: 'bash', arguments: args } };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
    }
}

const home = process.env.REPL_HOME!;
const work = process.env.REPL_WORK!;
mkdirSync(work, { recursive: true });
const preset = join(home, '.agent-presets', 'approval');
mkdirSync(preset, { recursive: true });
writeFileSync(join(preset, 'agent.cordis.yml'), '[]\n');
writeFileSync(join(preset, 'preset.yml'), 'name: approval\ndescription: approval test\n');
// Route the agent at the stub provider through the default-model settings.
writeFileSync(join(home, 'settings.yaml'), 'agent-default-model:\n  provider: stub\n  model: stub-model\n');
const input = new PassThrough();
// Bridge the real stdin (the parent's piped answer) into the interactive
// terminal stream.
process.stdin.on('data', (chunk: Buffer) => input.write(chunk));
process.stdin.on('end', () => input.end());
const output = new PassThrough();
output.on('data', (chunk: Buffer) => process.stdout.write(chunk));
const term = createTerminal({ yes: false, stdin: input, stdout: output, stderr: output, isTTY: true });
const ctx = await bootRein({ cwd: work, home, terminal: term });
ctx.llm.registerAdapter(['stub'], new StubAdapter());
let code = 1;
try {
    code = await runAsk(ctx, term, 'approve me', { model: null, preset: 'approval', resume: null });
} finally {
    term.close();
    await ctx.fiber.dispose();
}
process.exitCode = code;
