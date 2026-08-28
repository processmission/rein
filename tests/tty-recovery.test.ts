/** Top-level input selection distinguishes an idle launcher stream from a ready script pipe. */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { test } from 'node:test'

const scriptProbe = spawnSync('/bin/sh', ['-c', 'command -v script'], { encoding: 'utf8' })
const scriptPath = scriptProbe.status === 0 ? scriptProbe.stdout.trim() : ''

function quote(value: string): string {
    return `'${value.replaceAll("'", "'\\''")}'`
}

function runUnderControllingTerminal(command: string, feed: string, home: string, work: string) {
    const args = process.platform === 'darwin'
        ? ['-q', '/dev/null', '/bin/sh', '-c', command]
        : ['-q', '-c', command, '/dev/null']
    const harness = `${feed} | ${quote(scriptPath)} ${args.map(quote).join(' ')}`
    return spawnSync('/bin/sh', ['-c', harness], {
        cwd: work,
        encoding: 'utf8',
        timeout: 15_000,
        env: { ...process.env, REIN_HOME: home, DSH_SHELL: '' },
    })
}

test('interactive CLI reopens the controlling terminal when inherited stdin is an idle pipe', {
    skip: scriptPath === '' ? 'the script PTY utility is unavailable' : false,
}, () => {
    const home = mkdtempSync(join(tmpdir(), 'rein-tty-home-'))
    const work = mkdtempSync(join(tmpdir(), 'rein-tty-work-'))
    const bin = resolve('dist/bin.js')
    const command = `sleep 3 | ${quote(process.execPath)} ${quote(bin)}`
    try {
        const result = runUnderControllingTerminal(
            command,
            `(sleep 1; printf '/status\\n'; sleep 1; printf '/q\\n')`,
            home,
            work,
        )
        assert.equal(result.error, undefined)
        assert.equal(result.status, 0, result.stderr)
        assert.match(result.stdout, /session rein-/)
        assert.match(result.stdout, /❯ /)
        assert.match(result.stdout, /tokens 0 in \/ 0 out/)
    } finally {
        rmSync(home, { recursive: true, force: true })
        rmSync(work, { recursive: true, force: true })
    }
})

test('interactive CLI ignores incidental inherited pipe bytes when a controlling terminal exists', {
    skip: scriptPath === '' ? 'the script PTY utility is unavailable' : false,
}, () => {
    const home = mkdtempSync(join(tmpdir(), 'rein-pipe-home-'))
    const work = mkdtempSync(join(tmpdir(), 'rein-pipe-work-'))
    const bin = resolve('dist/bin.js')
    const command = `(printf '\\n'; sleep 3) | ${quote(process.execPath)} ${quote(bin)}`
    try {
        const result = runUnderControllingTerminal(
            command,
            `(sleep 1; printf '/status\\n'; sleep 1; printf '/q\\n')`,
            home,
            work,
        )
        assert.equal(result.error, undefined)
        assert.equal(result.status, 0, result.stderr)
        assert.match(result.stdout, /session rein-/)
        assert.match(result.stdout, /❯ /)
        assert.match(result.stdout, /tokens 0 in \/ 0 out/)
    } finally {
        rmSync(home, { recursive: true, force: true })
        rmSync(work, { recursive: true, force: true })
    }
})

test('interactive CLI renders prompts when stdin works without a controlling terminal', async () => {
    const home = mkdtempSync(join(tmpdir(), 'rein-prompt-home-'))
    const work = mkdtempSync(join(tmpdir(), 'rein-prompt-work-'))
    const bin = resolve('dist/bin.js')
    try {
        const child = spawn(process.execPath, [bin], {
            cwd: work,
            detached: true,
            stdio: ['pipe', 'pipe', 'pipe'],
            env: { ...process.env, REIN_HOME: home, DSH_SHELL: '' },
        })
        let stdout = ''
        let stderr = ''
        child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
        child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
        child.stdin.end('/status\n/q\n')
        const status = await new Promise<number | null>((resolveExit, rejectExit) => {
            const timer = setTimeout(() => {
                child.kill('SIGKILL')
                rejectExit(new Error('detached CLI did not exit'))
            }, 15_000)
            child.once('error', rejectExit)
            child.once('exit', (code) => {
                clearTimeout(timer)
                resolveExit(code)
            })
        })
        assert.equal(status, 0, stderr)
        assert.match(stdout, /❯ /)
        assert.match(stdout, /tokens 0 in \/ 0 out/)
    } finally {
        rmSync(home, { recursive: true, force: true })
        rmSync(work, { recursive: true, force: true })
    }
})
