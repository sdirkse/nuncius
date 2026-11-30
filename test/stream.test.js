import { test } from 'node:test';
import assert from 'node:assert/strict';
import { run } from '../src/spawn.js';
import { parseCursorJson, lastAssistantText, runCursor } from '../src/runners/cursor.js';

const node = (script) => run(process.execPath, ['-e', script], { cwd: process.cwd() });

test('onLine: lines across chunks, the last line without a newline, and an oversized line dropped whole', async () => {
  const seen = [];
  // One line written in three pieces, a 9 MB line, then a last line with no newline after it.
  const script = `
    const w = (s) => new Promise((r) => process.stdout.write(s, r));
    (async () => {
      await w('{"a":'); await w('1}\\nsecond'); await w(' line\\n');
      await w('x'.repeat(9 * 1024 * 1024) + 'TAIL\\n');
      await w('last');
    })();`;
  const res = await run(process.execPath, ['-e', script], { cwd: process.cwd(), onLine: (l) => seen.push(l) });
  assert.equal(res.code, 0);
  assert.deepEqual(seen, ['{"a":1}', 'second line', 'last'], 'no part of the long line, not even its tail, is handed on');
});

test('onLine is optional and a throwing listener does not break the run', async () => {
  assert.equal((await node('console.log("x")')).stdout, 'x\n');
  const res = await run(process.execPath, ['-e', 'console.log("a"); console.log("b")'], { cwd: process.cwd(), onLine: () => { throw new Error('x'); } });
  assert.equal(res.code, 0);
});

test('parseCursorJson: the result event; without one, the last error object', () => {
  const events = (...e) => e.map((o) => JSON.stringify(o)).join('\n');
  assert.equal(parseCursorJson(events({ type: 'system' }, { type: 'result', result: 'ok' }, { type: 'assistant' })).result, 'ok');
  const failed = parseCursorJson(events({ type: 'system' }, { type: 'error', message: 'quota exceeded' }, { type: 'assistant' }));
  assert.equal(failed.message, 'quota exceeded');
  assert.equal(parseCursorJson(events({ type: 'system' }, { type: 'assistant' })), null, 'a broken-off run without an error has nothing to report');
  assert.equal(parseCursorJson('not json\n{bad'), null);
});

test('lastAssistantText: the final message only when nothing follows it', () => {
  const events = (...e) => e.map((o) => JSON.stringify(o)).join('\n');
  const say = (...texts) => ({ type: 'assistant', message: { role: 'assistant', content: texts.map((text) => ({ type: 'text', text })) } });
  assert.equal(lastAssistantText(events({ type: 'system' }, say('first'), { type: 'tool_call' }, say('Part 1', ' and 2')) + '\nnot json'), 'Part 1 and 2');
  assert.equal(lastAssistantText(events(say('answer'), { type: 'tool_call', subtype: 'started' })), null, 'a step after it: broken off');
  assert.equal(lastAssistantText(events(say('  '))), null);
  assert.equal(lastAssistantText(events({ type: 'assistant', message: { content: 'not a list' } })), null);
  assert.equal(lastAssistantText(''), null);
  assert.equal(lastAssistantText(events(say('answer')) + '\n{"type":"tool_call","subtype":"sta'), null, 'a cut-off event after it');
});

test('runCursor: no answer from output cut off at the capture limit', async () => {
  // Exactly 64 MB that ends with a complete assistant message, then the rest of the run (cut off).
  const script = `
    const say = JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: 'in between' }] } }) + '\\n';
    const pad = 64 * 1024 * 1024 - Buffer.byteLength(say);
    process.stdout.write('x'.repeat(pad - 1) + '\\n' + say + JSON.stringify({ type: 'tool_call' }) + '\\n');`;
  const res = await runCursor({ bin: 'cursor-agent', prompt: 'x', extraArgs: [], cwd: process.cwd(), env: process.env, timeoutMs: 60000, replyOnly: true,
    wrap: () => ({ bin: process.execPath, args: ['-e', script] }) });
  assert.equal(res.ok, false);
  assert.equal(res.output, '');
  assert.equal(res.error, 'Cursor exited without a result or an answer');
});
