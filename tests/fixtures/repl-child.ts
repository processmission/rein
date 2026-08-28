/**
 * Child fixture for piped-REPL regressions: boots the real composition with
 * a stub LLM adapter and runs the exported REPL over piped stdin.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LlmAdapter } from '@deepseek-ai/dsh-llm';
import type { GenerateOptions, LlmProviderInfo, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm';
import { bootRein } from '../../src/boot.ts';
import { startRepl } from '../../src/plugins/repl.ts';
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

    override async *stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
        throw new Error('adapter exploded');
    }
}

const home = process.env.REPL_HOME!;
const work = process.env.REPL_WORK!;
mkdirSync(work, { recursive: true });
// Route the agent at the stub provider through the default-model settings.
writeFileSync(join(home, 'settings.yaml'), 'agent-default-model:\n  provider: stub\n  model: stub-model\n');
const term = createTerminal({ yes: false, stdin: process.stdin, stdout: process.stdout, stderr: process.stderr });
const ctx = await bootRein({ cwd: work, home, terminal: term });
ctx.llm.registerAdapter(['stub'], new StubAdapter());
const code = await startRepl(ctx, term, {});
await ctx.fiber.dispose();
process.exitCode = code;
