import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { findRepoRoot } from '@aitp/shared';
import { execFileSyncClean } from '../support/spawn-clean';

/**
 * A PRINTED `--grep` VALUE IS QUOTED, BECAUSE AN UNQUOTED `@` DISAPPEARS.
 *
 * In PowerShell `@smoke` is SPLATTING syntax: it expands a variable named
 * `smoke`, which does not exist, so the argument vanishes before Playwright sees
 * it and Playwright answers
 *
 *     Error: '--grep <grep>' argument missing
 *
 * The error names the FLAG rather than the value, so it reads as a Playwright
 * problem and is not one. Every command this repo prints for a human is written
 * to be pasted into PowerShell — that is the shell `docs/dms-suite.md`,
 * `SETUP-NEW-MACHINE.md` and `docs/WHERE-WE-ARE.md` all use — and six of them
 * showed `--grep @smoke`, which cannot work as written. `--grep "@smoke"` is
 * correct in PowerShell, cmd and bash alike, so the quoted form costs nothing.
 *
 * > Whatever you tell a human to write, write it and run it first (§AG). A
 * > printed command is an interface nobody declared (§AI).
 *
 * Same shape as `app-arg-remedies.spec.ts`, and a guard for the same reason:
 * fixing the six and moving on leaves the seventh to be written next month by
 * somebody who has not read this.
 *
 * ## Scope, stated rather than implied
 *
 * | Surface                     | In scope                                     |
 * | --------------------------- | -------------------------------------------- |
 * | every tracked `.md`         | all of it                                    |
 * | every tracked `.json`       | all of it — `package.json`'s scripts ARE commands |
 * | `.ts` / `.tsx` / `.mjs`     | only lines carrying `pnpm.cmd` or `$env:`    |
 *
 * The third row is the judgement. A code file holds three different things that
 * all mention the flag, and only one of them is an instruction:
 *
 *   - `['--grep', '@write']` — an argv ARRAY, where the shell never runs and
 *     the quotes are the language's. Correct as it stands, and flagging it would
 *     teach people to weaken the rule.
 *   - prose about the flag, and dated records of commands somebody ran
 *     (`scripts/test-api.mjs` records `--grep-invert @smoke` as what a script
 *     USED to be). Rewriting a record to match today's advice falsifies it —
 *     the same reason `app-arg-remedies.spec.ts` leaves `docs/phase-2-*.md`
 *     alone.
 *   - a PowerShell line a reader is meant to paste. `pnpm.cmd` and `$env:` are
 *     what mark one: `pnpm.cmd` appears in exactly one code file in this repo
 *     and it is that file's run instruction.
 *
 * Note this scope INCLUDES comments, where `app-arg-remedies.spec.ts` strips
 * them. The two are not inconsistent: a comment explaining a command's history
 * is not an instruction, but a comment whose body is `pnpm.cmd test …` is the
 * only place that spec's run instructions live.
 *
 * **What it does not cover**, so the limit is known rather than rediscovered:
 * maintainer prose and runtime messages that mention the flag without a shell
 * marker. Four such sites were quoted by hand in this batch
 * (`tests/apps/ecom/fixtures.ts`'s re-run message among them) and nothing stops
 * a fifth. Covering them needs a rule that can tell a message to a human from a
 * note to a maintainer, which a line scan cannot.
 */

const ROOT = findRepoRoot();

/**
 * A grep flag whose value starts with a bare `@`.
 *
 * `--grep "@smoke"`, `--grep '@smoke'` and `--grep \"@smoke\"` (JSON) all put a
 * quote where this expects the `@`, so none of them match. `-g` is bounded on
 * the left so `--config -g` style suffixes and words ending in `-g` cannot
 * stand in for the short flag.
 */
const UNQUOTED_GREP = /(?:--grep(?:-invert)?|(?<![\w-])-g)(?:=|\s+)@/g;

/** A line meant for a shell, wherever it lives. */
const POWERSHELL_MARKERS = ['pnpm.cmd', '$env:'] as const;

interface Finding {
  file: string;
  line: number;
  text: string;
}

/**
 * Deliberate instances, each with the reason it must stay.
 *
 * Both are the SAME hostile argv element, quoted verbatim in the write-up of
 * the no-shell spawn: the whole point of `--grep=@smoke & whoami` is that it is
 * raw attacker-controlled text reaching `argv` as one element, not a command a
 * human types. Quoting it would destroy the example.
 */
const ALLOWED: ReadonlyArray<{ file: string; why: string }> = [
  {
    file: 'docs/phase-2-command-box.md',
    why: 'the argv-injection payload `--grep=@smoke & whoami`, quoted to show it is never split',
  },
  {
    file: 'docs/security-findings.md',
    why: 'the same payload in the security finding that records the property',
  },
];

function inScope(file: string, line: string): boolean {
  if (file.endsWith('.md') || file.endsWith('.json')) return true;
  if (/\.(?:ts|tsx|mjs)$/.test(file)) {
    return POWERSHELL_MARKERS.some((marker) => line.includes(marker));
  }
  return false;
}

/**
 * THIS FILE, excluded from the scan — the one exclusion, named rather than a rule.
 *
 * Q2's planted offenders are real PowerShell command lines in a `.ts` file, which
 * is precisely what `inScope` admits, so the guard flags its own controls. It has
 * to: a fixture that the detector would not catch is not a fixture.
 *
 * Found by the guard itself and worth recording, because the first run of this
 * file was GREEN and said nothing. `git ls-files` lists tracked files only, and
 * the file was untracked until it was committed — so the controls were invisible
 * to the scan for exactly as long as the file was new. That is the same shape as
 * every file-list failure in this repo, arriving in the loud direction for once.
 */
const SELF = 'tests/unit/grep-quoting.spec.ts';

/**
 * `git` is exempt from the scrubbing helper by design — it consults neither
 * `NODE_PATH` nor `NODE_OPTIONS`, so its answer cannot differ between the
 * runner's environment and a clean one.
 */
function scannedFiles(): string[] {
  return execFileSyncClean('git', ['ls-files', '--', '*.md', '*.json', '*.ts', '*.tsx', '*.mjs'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 20 * 1024 * 1024,
  })
    .split('\n')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .filter((file) => file !== SELF);
}

function scan(files: readonly string[]): Finding[] {
  const findings: Finding[] = [];
  for (const file of files) {
    let body: string;
    try {
      body = readFileSync(path.join(ROOT, file), 'utf8');
    } catch {
      // A tracked file absent from the working tree (git reports it deleted).
      continue;
    }
    for (const [index, line] of body.split('\n').entries()) {
      if (!inScope(file, line)) continue;
      for (const match of line.matchAll(UNQUOTED_GREP)) {
        findings.push({ file, line: index + 1, text: match[0] });
      }
    }
  }
  return findings;
}

test.describe('printed grep values are quoted @unit', () => {
  test('Q1: no command this repo prints shows an unquoted @ grep value', () => {
    // wrong: before this batch six did — `pnpm.cmd test --project=chromium --grep
    // @smoke` in two instruction documents, `package.json`'s two live scripts and
    // two run instructions in code — and every one of them fails in the shell they
    // were written for, with an error that blames the flag.
    const files = scannedFiles();
    // §T: a scan that read nothing reports clean. This repo tracks hundreds of
    // such files; a number near zero would mean the listing changed, not the tree.
    expect(files.length, 'the scan must have had a subject').toBeGreaterThan(200);

    const findings = scan(files);
    const allowed = new Set(ALLOWED.map((entry) => entry.file));

    // §AA, and the reason this assertion is written in two halves: over a clean
    // tree "no findings" and "no findings my pattern can see" are the same output.
    // The allowlisted payloads are two occurrences the scan is KNOWN to find, in
    // real tracked files, so every run proves the detector still matches something
    // before it reports the rest clean.
    //
    // FILTERED to the allowlisted files on purpose. Written as an equality over
    // ALL findings it DOMINATED the verdict below: a planted offender changed this
    // list, so this assertion fired and the one that carries the meaning never ran.
    // Measured, not reasoned about — the control reported red for the wrong reason
    // (§X), which is the second species, a guard where nothing can reach it.
    const known = [...new Set(findings.filter((f) => allowed.has(f.file)).map((f) => f.file))];
    expect(
      known.sort(),
      'the known-findable occurrences disappeared — the detector or its scope moved',
    ).toEqual([...allowed].sort());

    const offenders = findings.filter((f) => !allowed.has(f.file));
    expect(
      offenders.map((f) => `${f.file}:${f.line}  ${f.text.trim()}`),
      'quote the grep value: --grep "@smoke"',
    ).toEqual([]);
  });

  test('Q2: the detector CATCHES an unquoted value and stays SILENT on a quoted one', () => {
    // wrong: a regex that matched nothing would make Q1 green forever, and one
    // that matched an argv array would make the rule read as noise and get
    // relaxed. The silent half is what Q1's emptiness is actually written
    // against (§W).
    const caught = [
      'pnpm.cmd test --project=chromium --grep @smoke',
      '$env:ALLOW_WRITES="true"; pnpm.cmd test --grep @write',
      'playwright test --grep=@regression',
      'playwright test --grep-invert @smoke',
      'pnpm.cmd test -g @write',
    ];
    for (const planted of caught) {
      expect([...planted.matchAll(UNQUOTED_GREP)], planted).not.toEqual([]);
    }

    const silent = [
      'pnpm.cmd test --project=chromium --grep "@smoke"',
      "pnpm.cmd test --grep '@write'",
      // package.json, where the quotes are escaped.
      'playwright test --grep \\"@smoke\\"',
      // Not a grep value at all.
      'pnpm.cmd test --grep app-agnostic',
      // A word ending in -g must not stand in for the short flag.
      'pnpm.cmd inspect --config @app',
    ];
    for (const planted of silent) {
      expect([...planted.matchAll(UNQUOTED_GREP)], planted).toEqual([]);
    }
  });

  test('Q3: scope admits a pasteable command and refuses an argv array', () => {
    // wrong: without the scope half the same text would be flagged wherever it
    // appears, including `['--grep', '@write']`, which is correct as it stands —
    // and a guard that flags correct code is a guard someone deletes. Both
    // directions are asserted on ONE body of text, so only the file and the
    // marker differ between them.
    const instruction = ' *   $env:ALLOW_WRITES="true"; pnpm.cmd test --grep @write';
    expect(inScope('tests/apps/dms/file-explorer.spec.ts', instruction)).toBe(true);

    const notInstructions = [
      "      '--grep @smoke',",
      ' * an explicit `--grep @write` as a second signal beside its opt-in variable',
      ' *     --project=api --grep-invert @smoke  -> 11 tests in 3 files',
    ];
    for (const line of notInstructions) {
      expect(inScope('tests/unit/diagnose-tag-scope.spec.ts', line), line).toBe(false);
    }

    // The same prose in a document IS in scope, because a document is typed from.
    expect(inScope('docs/dms-suite.md', 'pnpm.cmd test --grep @smoke')).toBe(true);
    expect(inScope('package.json', '"test:regression": "playwright test --grep @regression"')).toBe(
      true,
    );
  });

  test('Q5: the one excluded file is excluded, and it is excluded for a reason that holds', () => {
    // wrong: an exclusion that outlives its reason. This file is skipped because its
    // own controls are real unquoted commands — and if Q2's planted lines were ever
    // reworded away, the exclusion would silently start covering a genuine offender
    // added here later. So the reason is asserted rather than described: scanned
    // WITHOUT the exclusion, this file must still be flagged.
    expect(scannedFiles()).not.toContain(SELF);
    // §T for the exclusion itself — it has to have a subject, or it is covering
    // nothing and should go.
    expect(scan([SELF]).length, 'this file no longer plants an unquoted command').toBeGreaterThan(
      0,
    );
    // And the exclusion is ONE file, not a rule that could grow: every other spec
    // in this directory is still scanned.
    expect(scannedFiles()).toContain('tests/unit/counterfactual.spec.ts');
  });

  test('Q4: every allowlist entry still has a subject', () => {
    // wrong: an exemption whose occurrence has been reworded away stops being a
    // decision and becomes a hole — the next unquoted command in that file would
    // be waved through by an entry nobody meant to cover it. Deleting a stale
    // entry has to be a visible act, so a stale one fails here.
    const found = new Set(scan(ALLOWED.map((entry) => entry.file)).map((f) => f.file));
    for (const entry of ALLOWED) {
      expect(found.has(entry.file), `${entry.file}: ${entry.why}`).toBe(true);
    }
  });
});
