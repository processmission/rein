/** The REPL keeps the dsh-TUI command vocabulary while replacing visual flows with text. */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { PassThrough } from 'node:stream'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { LlmAdapter } from '@deepseek-ai/dsh-llm'
import type { GenerateOptions, LlmProviderInfo, LlmResolvedModelInfo, StreamChunk } from '@deepseek-ai/dsh-llm'
import { bootRein } from '../src/boot.ts'
import { startRepl } from '../src/plugins/repl.ts'
import { createTerminal } from '../src/term.ts'

class StubAdapter extends LlmAdapter {
    override providerInfo(provider: string): LlmProviderInfo {
        return { id: provider, name: 'stub' }
    }

    override resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
        return Promise.resolve({ provider, id: model, name: model, context: { contextWindow: 100_000 } })
    }

    override listModels(): Promise<never[]> {
        return Promise.resolve([])
    }

    override async *stream(_options: GenerateOptions): AsyncIterable<StreamChunk> {
        yield { type: 'block-start', index: 0, blockType: 'text' }
        yield { type: 'text-delta', index: 0, text: 'ok' }
        yield { type: 'block-end', index: 0, block: { type: 'text', text: 'ok' } }
        yield { type: 'finish', reason: { kind: 'stop' } }
    }
}

test('REPL dispatches the retained command groups as text', async () => {
    const home = mkdtempSync(join(tmpdir(), 'rein-surface-home-'))
    const work = mkdtempSync(join(tmpdir(), 'rein-surface-work-'))
    const input = new PassThrough()
    const output = new PassThrough()
    let rendered = ''
    output.on('data', chunk => { rendered += chunk.toString() })
    writeFileSync(join(home, 'settings.yaml'), 'agent-default-model:\n  provider: stub\n  model: stub-model\n')
    const term = createTerminal({ yes: true, stdin: input, stdout: output, stderr: output, isTTY: false })
    const ctx = await bootRein({ cwd: work, home, terminal: term })
    try {
        ctx.llm.registerAdapter(['stub'], new StubAdapter())
        const repl = startRepl(ctx, term)
        input.end([
            '/help',
            '/status',
            '/context',
            '/activity status',
            '/color status',
            '/thinking status',
            '/lang en',
            '/theme dark',
            '/activity frames moon8',
            '/permission status',
            '/plan off',
            '/rename command-surface',
            '/trace',
            '/tree',
            '/export',
            '!printf local-command',
            '/q',
            '',
        ].join('\n'))
        assert.equal(await repl, 0)
        assert.match(rendered, /\/workspace\s+Resume, rename, or open a workspace/)
        assert.match(rendered, /model stub\/stub-model/)
        assert.match(rendered, /activity /)
        assert.match(rendered, /color /)
        assert.match(rendered, /thinking /)
        assert.ok(existsSync(join(home, 'lang.json')))
        assert.ok(existsSync(join(home, 'theme.json')))
        assert.ok(existsSync(join(home, 'working-activity.json')))
        assert.match(rendered, /Plan mode is already inactive|plan off/)
        assert.match(rendered, /command-surface/)
        assert.match(rendered, /turn|no turns recorded/)
        assert.match(rendered, /session fork|1 session\(s\)/)
        assert.match(rendered, /export written to/)
        assert.match(rendered, /local-command/)
    } finally {
        term.close()
        await ctx.fiber.dispose()
        rmSync(home, { recursive: true, force: true })
        rmSync(work, { recursive: true, force: true })
    }
})
