import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ArgsError, parseArgs } from '../src/args.ts';

test('no arguments enters interactive mode', () => {
    const args = parseArgs([]);
    assert.equal(args.ask, null);
    assert.equal(args.model, null);
    assert.equal(args.yes, false);
});

test('ask collects the prompt', () => {
    const args = parseArgs(['ask', 'run', 'the', 'tests']);
    assert.equal(args.ask, 'run the tests');
});

test('a direct positional prompt selects one-shot mode', () => {
    const args = parseArgs(['run', 'the', 'tests']);
    assert.equal(args.ask, 'run the tests');
});

test('the --ask option selects one-shot mode', () => {
    const args = parseArgs(['--ask', 'run', 'the', 'tests']);
    assert.equal(args.ask, 'run the tests');
});

test('ask without a prompt fails', () => {
    assert.throws(() => parseArgs(['ask']), ArgsError);
});

test('flags parse independently of position', () => {
    const args = parseArgs(['--model', 'deepseek-v4-pro', '--preset', 'minimal', '--yes', 'ask', 'hi']);
    assert.equal(args.model, 'deepseek-v4-pro');
    assert.equal(args.preset, 'minimal');
    assert.equal(args.yes, true);
    assert.equal(args.ask, 'hi');
});

test('resume and config flags', () => {
    const args = parseArgs(['--resume', 'rein-abcd1234', '--config', '/tmp/x.yml']);
    assert.equal(args.resume, 'rein-abcd1234');
    assert.equal(args.config, '/tmp/x.yml');
});

test('missing flag value fails', () => {
    assert.throws(() => parseArgs(['--model']), /missing value for --model/);
});

test('unknown option fails', () => {
    assert.throws(() => parseArgs(['--frobnicate']), /unknown option/);
});

test('end-of-options and command-aware parsing', () => {
    assert.equal(parseArgs(['ask', '--', '--help']).ask, '--help');
    assert.equal(parseArgs(['ask', '-n', 'something']).ask, '-n something');
    assert.equal(parseArgs(['ask', '--', 'run', '--model', 'x']).ask, 'run --model x');
    const helpAfterAsk = parseArgs(['ask', '--help']);
    assert.equal(helpAfterAsk.help, true);
    assert.equal(helpAfterAsk.ask, null);
    assert.equal(parseArgs(['--', 'ask', 'hi']).ask, 'hi');
    // Flags still work after the command.
    const flagged = parseArgs(['ask', 'hi', '--yes', '--model', 'm']);
    assert.equal(flagged.ask, 'hi');
    assert.equal(flagged.yes, true);
    assert.equal(flagged.model, 'm');
    // Unknown flags before the command still fail.
    assert.throws(() => parseArgs(['--frobnicate', 'ask', 'hi']), /unknown option/);
});

test('version and help short-circuit', () => {
    assert.equal(parseArgs(['--version']).version, true);
    assert.equal(parseArgs(['--help']).help, true);
});
