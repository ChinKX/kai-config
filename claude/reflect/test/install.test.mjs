import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Exercises the exact jq-merge filter used by claude/reflect/install.sh, against a
// TEMP settings.json only. This must never touch the real ~/.claude/settings.json.
const JQ_FILTER =
  '.hooks.SessionEnd = ((.hooks.SessionEnd // []) as $e | if any($e[]?.hooks[]?; .command == $cmd) then $e else $e + [{"hooks":[{"type":"command","command":$cmd,"async":true}]}] end)';

function mergeOnce(settingsPath, cmd) {
  const out = execFileSync('jq', ['--arg', 'cmd', cmd, JQ_FILTER, settingsPath], { encoding: 'utf8' });
  writeFileSync(settingsPath, out);
  return JSON.parse(out);
}

test('jq hook-merge is idempotent: running twice yields exactly one SessionEnd entry', () => {
  const dir = mkdtempSync(join(tmpdir(), 'reflect-install-'));
  const settingsPath = join(dir, 'settings.json');
  writeFileSync(settingsPath, JSON.stringify({ hooks: {} }));

  const cmd = '/fake/src/claude/reflect/hook/reflect-hook.sh';

  const first = mergeOnce(settingsPath, cmd);
  assert.equal(first.hooks.SessionEnd.length, 1);
  assert.equal(first.hooks.SessionEnd[0].hooks[0].command, cmd);
  assert.equal(first.hooks.SessionEnd[0].hooks[0].async, true);

  const second = mergeOnce(settingsPath, cmd);
  const matching = second.hooks.SessionEnd.filter((entry) =>
    entry.hooks.some((h) => h.command === cmd),
  );
  assert.equal(matching.length, 1, 'expected exactly one matching SessionEnd entry after re-running the merge');
  assert.equal(matching[0].hooks[0].async, true);
});

test('jq hook-merge preserves pre-existing unrelated SessionEnd entries', () => {
  const dir = mkdtempSync(join(tmpdir(), 'reflect-install-'));
  const settingsPath = join(dir, 'settings.json');
  const other = { hooks: [{ type: 'command', command: '/some/other/hook.sh' }] };
  writeFileSync(settingsPath, JSON.stringify({ hooks: { SessionEnd: [other] } }));

  const cmd = '/fake/src/claude/reflect/hook/reflect-hook.sh';
  const result = mergeOnce(settingsPath, cmd);

  assert.equal(result.hooks.SessionEnd.length, 2);
  const ours = result.hooks.SessionEnd.find((entry) => entry.hooks.some((h) => h.command === cmd));
  assert.ok(ours);
  assert.equal(ours.hooks[0].async, true);
  const untouched = result.hooks.SessionEnd.find((entry) => entry === other || entry.hooks[0].command === '/some/other/hook.sh');
  assert.ok(untouched, 'pre-existing unrelated hook entry must survive the merge');
});

// "Seed only if absent" is a shell idiom ([ -e "$CFG/x.json" ] || echo ... > "$CFG/x.json")
// exercised here directly (not by invoking install.sh) so the test never touches ~/.claude.
function seedIfAbsent(path, contents) {
  if (!existsSync(path)) {
    writeFileSync(path, contents);
    return true; // seeded
  }
  return false; // no-op, already present
}

test('seed-if-absent idiom is a no-op when the config file already exists', () => {
  const dir = mkdtempSync(join(tmpdir(), 'reflect-install-cfg-'));
  const path = join(dir, 'pii-patterns.json');
  const original = '["custom-pattern-already-here"]';
  writeFileSync(path, original);

  const seeded = seedIfAbsent(path, '["(?<![0-9])\\\\d{6}-\\\\d{2}-\\\\d{4}(?![0-9])"]');

  assert.equal(seeded, false);
  assert.equal(readFileSync(path, 'utf8'), original, 'existing config must not be clobbered');
});

test('seed-if-absent idiom writes the seed when the config file is missing', () => {
  const dir = mkdtempSync(join(tmpdir(), 'reflect-install-cfg-'));
  const path = join(dir, 'topic-exclude.json');

  const seeded = seedIfAbsent(path, '["\\\\bAML\\\\b"]');

  assert.equal(seeded, true);
  assert.ok(existsSync(path));
});

// --- opt-in gate: root install.sh step 5 -------------------------------------
//
// Installing reflect enables a SessionEnd hook that reads transcripts, so a
// plain `install.sh` run must NOT enable it. Exercises the real bash idiom
// against a stub installer in a temp dir — never claude/reflect/install.sh.

function runOptInGate({ optIn }) {
  const dir = mkdtempSync(join(tmpdir(), 'reflect-optin-'));
  const marker = join(dir, 'installer-ran');
  const stub = join(dir, 'stub-install.sh');
  writeFileSync(stub, `#!/usr/bin/env bash\ntouch "${marker}"\n`);
  const gate = join(dir, 'gate.sh');
  writeFileSync(gate, [
    '#!/usr/bin/env bash',
    'set -euo pipefail',
    'if [ -n "${REFLECT_INSTALL:-}" ]; then',
    `  bash "${stub}"`,
    'else',
    '  echo "skip     reflect (opt-in)"',
    'fi',
    '',
  ].join('\n'));

  const env = { ...process.env };
  if (optIn) env.REFLECT_INSTALL = '1';
  else delete env.REFLECT_INSTALL;

  const stdout = execFileSync('bash', [gate], { encoding: 'utf8', env });
  return { ran: existsSync(marker), stdout };
}

test('opt-in gate: without REFLECT_INSTALL the reflect installer is not run', () => {
  const { ran, stdout } = runOptInGate({ optIn: false });
  assert.equal(ran, false, 'reflect must not be installed by a plain install.sh run');
  assert.match(stdout, /skip\s+reflect \(opt-in\)/);
});

test('opt-in gate: REFLECT_INSTALL=1 runs the reflect installer', () => {
  const { ran } = runOptInGate({ optIn: true });
  assert.equal(ran, true);
});
