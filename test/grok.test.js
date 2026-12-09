// Cursor is called Grok Build since 2026-11-30. Grok Build's own CLI (`grok`) is not a target yet:
// agents must not run it around nuncius, and a `cursor-agent` that was switched to it is not offered.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { findDirectCall } from '../hooks/require-nuncius.js';
import { underAgent } from '../src/tasks.js';
import { grokSwitched, targetStatus, callerTool, GROK_SWITCHED_REASON } from '../src/targets.js';
import { sensitiveFiles } from '../src/worktree.js';
import { buildProfile } from '../src/sandbox.js';

const tmp = () => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'nuncius-grok-')));
const exe = (file) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '#!/bin/sh\n');
  fs.chmodSync(file, 0o755);
  return file;
};

test('the hook stops direct grok / gork runs, with a reason, and lets housekeeping through', () => {
  for (const c of ['grok -p "fix it"', 'grok', 'gork -p hi', '~/.grok/bin/grok --single x', 'bash -c "grok -p x"', 'cd x && grok exec y']) {
    const hit = findDirectCall(c);
    assert.equal(hit?.tool, 'grok', c);
    assert.match(hit.reason, /nuncius cannot run Grok Build yet/, c);
  }
  for (const c of ['grok --version', 'grok login', 'grok models', 'grok about', 'gork whoami', 'grep grok README.md', 'echo grok']) assert.equal(findDirectCall(c), null, c);
});

test('Grok Build as an ancestor means an agent, not a person, is typing', () => {
  for (const cli of ['/Users/u/.grok/bin/grok -p x', '/Users/u/.local/bin/agent', '/Users/u/.grok/downloads/agent-host-2.0.15-darwin-arm64 --single x', 'gork'])
    assert.equal(underAgent({}, ['/bin/zsh', cli]), true, cli);
  assert.equal(underAgent({}, ['/bin/zsh', '/usr/bin/ssh-agent']), false);
});

test('a cursor-agent that runs Grok Build is recognised from its path or the switch record', () => {
  const home = tmp();
  const cursorReal = exe(path.join(home, '.local/share/cursor-agent/versions/2026.10.16-e3cb207/cursor-agent'));
  const link = path.join(home, '.local/bin/cursor-agent');
  fs.mkdirSync(path.dirname(link), { recursive: true });
  fs.symlinkSync(cursorReal, link);
  const env = {};
  assert.equal(grokSwitched(link, { env, home }), false, "Cursor's own CLI");

  // The switch record: only an active switch counts.
  fs.mkdirSync(path.join(home, '.cursor'));
  const record = path.join(home, '.cursor', 'grok-switch.json');
  fs.writeFileSync(record, JSON.stringify({ schema: 1, state: 'pending' }));
  assert.equal(grokSwitched(link, { env, home }), false, 'pending');
  fs.writeFileSync(record, JSON.stringify({ schema: 1, state: 'active' }));
  assert.equal(grokSwitched(link, { env, home }), true, 'active');
  fs.writeFileSync(record, '{not json');
  assert.equal(grokSwitched(link, { env, home }), false, 'unreadable');
  fs.rmSync(record);

  // CURSOR_CONFIG_DIR / XDG_CONFIG_HOME move the record.
  const moved = tmp();
  fs.writeFileSync(path.join(moved, 'grok-switch.json'), JSON.stringify({ state: 'active' }));
  assert.equal(grokSwitched(link, { env: { CURSOR_CONFIG_DIR: moved }, home }), true);
  const xdg = tmp();
  fs.mkdirSync(path.join(xdg, 'cursor'));
  fs.writeFileSync(path.join(xdg, 'cursor', 'grok-switch.json'), JSON.stringify({ state: 'active' }));
  assert.equal(grokSwitched(link, { env: { XDG_CONFIG_HOME: xdg }, home }), true);

  // The link itself pointing into Grok Build's install.
  const grokReal = exe(path.join(home, '.grok/downloads/agent-host-2.0.15-darwin-arm64'));
  fs.rmSync(link);
  fs.symlinkSync(grokReal, link);
  assert.equal(grokSwitched(link, { env, home }), true, 'links to agent-host');
});

test('a switched cursor-agent is not offered, and says why', () => {
  const dir = tmp();
  const bin = path.join(dir, 'cursor-agent');
  fs.symlinkSync(exe(path.join(dir, '.grok/bin/agent-host')), bin);
  const cursor = targetStatus({ targets: { cursor: { bin } } }).find((t) => t.name === 'cursor');
  assert.equal(cursor.installed, true);
  assert.equal(cursor.available, false);
  assert.equal(cursor.reason, GROK_SWITCHED_REASON);
  assert.match(cursor.reason, /cursor-agent update --channel cursor/);
});

test('Grok Build connecting over MCP counts as the Cursor caller', () => {
  assert.equal(callerTool('grok-shell-nuncius'), 'cursor');
  assert.equal(callerTool('Grok Build'), 'cursor');
  assert.equal(callerTool('cursor-vscode'), 'cursor');
});

test("Grok Build's project files are flagged for review, and its login is closed to tasks", () => {
  assert.deepEqual(sensitiveFiles(['.grok/config.toml', 'app/.grok/rules/style.md', 'src/grok.js']), ['.grok/config.toml', 'app/.grok/rules/style.md']);
  const profile = buildProfile({ worktree: tmp(), target: 'codex' });
  const home = os.homedir();
  assert.ok(profile.includes(JSON.stringify(path.join(home, '.grok', 'auth.json'))) || profile.includes(path.join(home, '.grok', 'auth.json')), 'auth.json denied');
  assert.ok(profile.includes(path.join(home, '.grok')), '~/.grok closed for writing');
});
