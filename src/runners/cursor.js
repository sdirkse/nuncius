import { run } from '../spawn.js';
import { num, tokens } from '../num.js';

// `cursor-agent -p --output-format stream-json` prints one JSON object per line while it works
// (system, user, assistant, thinking, tool_call started/completed) and ends with the type "result"
// object that plain json prints alone:
// { type, subtype, is_error, duration_ms, duration_api_ms, result, session_id, request_id,
//   usage: { inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens } } (usage since 2026-10).
// No result object: the last object that reports an error, so its reason still reaches the caller;
// null when there is none (a run that broke off, or one that exited 0 after its answer: lastAssistantText).
export function parseCursorJson(stdout) {
  const lines = stdout.trim().split('\n');
  let failure = null;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].startsWith('{')) continue;
    let o;
    try {
      o = JSON.parse(lines[i]);
    } catch {
      continue; // not JSON
    }
    if (o?.type === 'result') return o;
    if (!failure && (o?.is_error === true || o?.type === 'error')) failure = o;
  }
  return failure;
}

// The answer of a run that ended cleanly without its result object: Cursor sometimes exits 0 right
// after its final assistant message. Only when that message is the last thing it printed, so a run
// that broke off between steps is not mistaken for a finished one; a cut-off last event counts as
// something after it.
export function lastAssistantText(stdout) {
  const lines = stdout.trim().split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].startsWith('{')) continue;
    let o;
    try {
      o = JSON.parse(lines[i]);
    } catch {
      return null; // a cut-off event: something followed the last complete one
    }
    if (o?.type !== 'assistant' || !Array.isArray(o.message?.content)) return null;
    const text = o.message.content.filter((c) => c?.type === 'text' && typeof c.text === 'string').map((c) => c.text).join('');
    return text.trim() ? text : null;
  }
  return null;
}

export const NO_RESULT_WARNING = 'Cursor exited without its final result event; the answer is its last message, which may be incomplete, and its token usage is unknown.';
export const NO_RESULT_ERROR = 'Cursor exited without its final result event; its last message is in the output and its work is kept for inspection, not committed.';

export async function runCursor({ bin, prompt, extraArgs, cwd, env, timeoutMs, echoStderr, wrap, onSpawn, onLine, replyOnly = false }) {
  // In print mode Cursor only proposes edits unless --force is given. The nuncius adds it itself
  // (callers cannot) because the outer sandbox (wrap) confines writes to the worktree.
  // Network for Cursor and its commands goes through the nuncius's egress proxy.
  // `--` ends option parsing, so a prompt starting with '-' can never become a flag.
  // --disable-auto-update (a hidden option, in the CLI since at least 2026.10.16): without it Cursor
  // checks for a new version two seconds in, downloads it into the task's throw-away HOME, and starts
  // a detached cleanup process that outlives the task. A task runs the version the user installed.
  // stream-json, not json: nuncius sees what Cursor does while it works (src/progress.js), and a run
  // that times out still leaves a record of its steps in runs/<id>.out.
  const args = ['-p', '--output-format', 'stream-json', '--force', '--disable-auto-update', ...extraArgs, '--', prompt];
  const cmd = wrap ? wrap(bin, args) : { bin, args };
  const res = await run(cmd.bin, cmd.args, { cwd, env: cmd.env ?? env, input: cmd.input, timeoutMs, echoStderr, onSpawn, onLine });
  const obj = parseCursorJson(res.stdout);
  // Exit 0, no result and no error, but a final answer. Output cut off at the capture limit lost its
  // end, so its last message can be from the middle of the run: no answer then.
  const answer = res.code === 0 && !res.timedOut && !res.truncated && !obj ? lastAssistantText(res.stdout) : null;
  // The last message may still be an in-between one whose later events were lost. A reply-only task
  // finishes with it and a warning (its answer is the whole result); a task that edits files is not
  // committed on that guess: it fails, with the message as its output and the worktree kept.
  const answered = answer !== null && replyOnly;
  const ok = res.code === 0 && ((obj?.type === 'result' && !obj.is_error) || answered);
  return {
    exitCode: res.code,
    timedOut: res.timedOut,
    ok,
    // Whatever Cursor wrote to stderr is the likeliest reason it stopped early: kept with the fixed text.
    error: ok ? null : answer !== null ? withReason(NO_RESULT_ERROR, lastLine(res.stderr)) : cursorError(obj) || lastLine(res.stderr) || (res.code === 0 ? 'Cursor exited without a result or an answer' : `exit code ${res.code}`),
    ...(answered ? { warning: NO_RESULT_WARNING } : {}),
    sessionId: obj?.session_id ?? null,
    output: obj?.type === 'result' ? (obj.result ?? '') : (answer ?? ''),
    rawStdout: res.stdout,
    usage: cursorUsage(obj),
    limits: null,
  };
}

// The reason in a failed result, or in an error object (its message, or its error as text).
function cursorError(obj) {
  if (!obj) return '';
  const why = obj.type === 'result' ? (obj.is_error ? obj.result : null) : (obj.message ?? obj.error ?? obj.result);
  if (why == null || why === '') return '';
  return (typeof why === 'string' ? why : JSON.stringify(why)).slice(0, 300);
}

function withReason(message, reason) {
  return reason ? `${message} Cursor said: ${reason}` : message;
}

function lastLine(s) {
  return s.trim().split('\n').pop()?.slice(0, 300) || '';
}

export function cursorUsage(obj) {
  const timing = { durationMs: obj?.duration_ms == null ? null : num(obj.duration_ms), apiDurationMs: obj?.duration_api_ms == null ? null : num(obj.duration_api_ms) };
  // Older CLIs and error results carry no usage: unknown, not zero.
  if (!obj?.usage) return { inputTokens: null, cachedInputTokens: null, outputTokens: null, totalTokens: null, ...timing };
  const u = obj.usage;
  const cached = tokens(u.cacheReadTokens);
  const input = tokens(u.inputTokens) + cached + tokens(u.cacheWriteTokens);
  const output = tokens(u.outputTokens);
  return {
    inputTokens: input,
    cachedInputTokens: cached,
    outputTokens: output,
    totalTokens: input + output,
    ...timing,
  };
}
