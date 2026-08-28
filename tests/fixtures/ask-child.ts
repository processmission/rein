/**
 * Child fixture for ask-mode SIGINT regressions: boots the real composition
 * with a stub LLM adapter and runs the exported ask runner. The scenario
 * chooses between an active long-running bash call and a pending dsh sandbox
 * escalation approval (interactive terminal over a never-fed stream).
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
            yield { type: 'text-delta', index: 0, text: 'done' };
            yield { type: 'block-end', index: 0, block: { type: 'text', text: 'done' } };
            yield { type: 'finish', reason: { kind: 'stop' } };
            return;
        }
        const scenario = process.env.ASK_SCENARIO;
        const args = scenario === 'approval'
            ? JSON.stringify({ command: 'printf approval-ok', description: 'Run approval integration check', sandbox_permissions: 'danger-full-access', justification: 'run the approval integration check' })
            : JSON.stringify({ command: 'sleep 60', description: 'Wait for cancellation' });
        yield { type: 'block-start', index: 0, blockType: 'tool-call' };
        yield { type: 'tool-call-delta', index: 0, id: 'call-1' as never, name: 'bash', argumentsDelta: args };
        yield { type: 'block-end', index: 0, block: { type: 'tool-call', id: 'call-1' as never, name: 'bash', arguments: args } };
        yield { type: 'finish', reason: { kind: 'tool-calls' } };
    }
}

const home = process.env.ASK_HOME!;
const work = process.env.ASK_WORK!;
mkdirSync(work, { recursive: true });
const scenario = process.env.ASK_SCENARIO;
if (scenario === 'approval') {
    // The built-in minimal preset shadows the host bash tool with persistent
    // Bash, whose contract has no sandbox escalation fields. Use an empty
    // user preset to exercise the host dsh bash + approval seam directly.
    const preset = join(home, '.agent-presets', 'approval');
    mkdirSync(preset, { recursive: true });
    writeFileSync(join(preset, 'agent.cordis.yml'), '[]\n');
    writeFileSync(join(preset, 'preset.yml'), 'name: approval\ndescription: approval test\n');
}
// Route the agent at the stub provider through the default-model settings.
writeFileSync(join(home, 'settings.yaml'), 'agent-default-model:\n  provider: stub\n  model: stub-model\n');
const interactive = process.env.ASK_INTERACTIVE === '1';
const stdin = interactive ? new PassThrough() : process.stdin;
const term = createTerminal({ yes: false, stdin, stdout: process.stdout, stderr: process.stderr, isTTY: interactive });
const ctx = await bootRein({ cwd: work, home, terminal: term });
ctx.llm.registerAdapter(['stub'], new StubAdapter());
const code = await runAsk(ctx, term, scenario === 'approval' ? 'delete everything' : 'run a long command', {
    model: null,
    preset: scenario === 'approval' ? 'approval' : null,
    resume: null,
});
await ctx.fiber.dispose();
process.exitCode = code;
