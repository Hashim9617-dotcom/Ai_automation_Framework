import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { findRepoRoot } from '@aitp/shared';
import { execFileSyncClean } from '../support/spawn-clean';

/**
 * ONE DERIVATION OF THE COUNTS A READER SEES.
 *
 * The tiles, the plain-text summary and the SUBJECT must agree, so they all go
 * through `readerFacingSummary`. Two of the three were separately derived once
 * and a `6/6 passed` subject sat over a body headed `Tests 4`; the fix held for
 * about an hour, because `scripts/notify-preview.ts` was a THIRD derivation
 * nobody had written down, and it printed `66/66 passed` for a run whose real
 * subject said `64/64`.
 *
 * > A disagreement like that is never reported, because each half reads as
 * > correct on its own.
 *
 * So the rule is a scan rather than a resolution: no reader-facing renderer may
 * read `run.summary` for a COUNT. The allowlist below is the complete set of
 * places that legitimately want the recorded figure, each with the reason — and
 * each reason is about needing the WHOLE run rather than about convenience.
 */

const ROOT = findRepoRoot();

/**
 * Files in scope: everything that builds something a reader reads.
 *
 * DERIVED from the notify directory listing rather than named one by one, so a
 * new renderer is in scope the moment it exists (§AE). `scripts/` is added by
 * name because that is where the third derivation was, and a script is exactly
 * the kind of file nobody thinks of as a renderer.
 */
function filesInScope(): string[] {
  const tracked = execFileSyncClean('git', [
    'ls-files',
    '--',
    'packages/reporting-engine/src/notify/*.ts',
    'scripts/notify-*.ts',
  ])
    .toString()
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
  return tracked;
}

/**
 * The reads that are CORRECT, and why.
 *
 * Keyed by file and by the identifier the read sits in, because "this file may
 * read it" would grow into permission for the next one somebody adds there.
 */
const ALLOWED: Array<{ file: string; inside: string; because: string }> = [
  {
    file: 'packages/reporting-engine/src/notify/body.ts',
    inside: 'readerFacingSummary',
    because: 'it IS the one derivation — this is where the recorded summary is read',
  },
  {
    file: 'packages/reporting-engine/src/notify/body.ts',
    inside: 'verdictOf',
    because:
      'the VERDICT is about the whole run: a failing live-setup must still read FAILED, ' +
      'which is the property that keeps the exclusion from being able to change a verdict',
  },
];

/** `run.summary` / `input.run.summary`, reading a COUNT off it. */
const PATTERN = /\brun\.summary\b/;

/** Which exported or declared function a line sits inside, by the last one seen above it. */
function enclosingFunction(lines: string[], index: number): string {
  for (let at = index; at >= 0; at -= 1) {
    const m = /^(?:export )?function (\w+)/.exec(lines[at]!);
    if (m) return m[1]!;
  }
  return '(top level)';
}

interface Finding {
  file: string;
  line: number;
  inside: string;
  text: string;
}

function findings(files: string[]): Finding[] {
  const out: Finding[] = [];
  for (const file of files) {
    const lines = readFileSync(path.join(ROOT, file), 'utf8').split('\n');
    lines.forEach((text, index) => {
      // Comments and doc blocks talk ABOUT the field constantly, and must.
      const code = text.trim();
      if (code.startsWith('*') || code.startsWith('//') || code.startsWith('/*')) return;
      if (!PATTERN.test(code)) return;
      out.push({ file, line: index + 1, inside: enclosingFunction(lines, index), text: code });
    });
  }
  return out;
}

test.describe('the reader-facing counts have one derivation @unit', () => {
  test('R1: nothing reader-facing reads run.summary except the allowlisted places', () => {
    // wrong: no scan at all, which is where this started — and the cost was a
    // preview that printed 66/66 for a run whose subject said 64/64. A grep by
    // hand found two of the three call sites; this finds all of them, which is
    // the difference between a rule and an intention.
    const files = filesInScope();
    // §T: the scan had a subject. "No offenders" over an empty file list is the
    // same output as "no offenders", and the git pathspec is the thing most
    // likely to silently stop matching.
    expect(files.length, 'the scan found no files — the pathspec stopped matching').toBeGreaterThan(
      3,
    );
    expect(files).toContain('packages/reporting-engine/src/notify/body.ts');
    expect(files).toContain('scripts/notify-preview.ts');

    const all = findings(files);
    // §AA: an input it is KNOWN to find. The two allowlisted reads are real and
    // in tracked files, so a scanner that matched nothing would fail here rather
    // than reporting a clean run.
    for (const entry of ALLOWED) {
      expect(
        all.some((f) => f.file === entry.file && f.inside === entry.inside),
        `the scan no longer finds the known read in ${entry.file} ${entry.inside} — ` +
          'it is finding nothing, not finding nothing wrong',
      ).toBe(true);
    }

    const offenders = all.filter(
      (f) => !ALLOWED.some((a) => a.file === f.file && a.inside === f.inside),
    );
    expect(
      offenders.map((f) => `${f.file}:${f.line} in ${f.inside} — ${f.text}`),
      'read the counts through readerFacingSummary(run), or add the place to ALLOWED with its reason',
    ).toEqual([]);
  });

  test('R2: the scan FINDS a planted read, so an empty result means something', () => {
    // wrong: trusting R1's empty list. Over a clean tree a detector that works
    // and one whose pattern matches nothing produce the same output, so the
    // failing case is handed to the matcher directly rather than planted on disk
    // — the pattern is the thing under test, not the file walk.
    const planted = [
      'export function renderSomething(run: Run): string {',
      '  const summary = run.summary ?? emptySummary();',
      '  return `${summary.total}`;',
      '}',
    ];
    const hit = planted.findIndex((line) => PATTERN.test(line.trim()));
    expect(hit, 'the pattern did not match a plain `run.summary` read').toBeGreaterThan(0);
    expect(enclosingFunction(planted, hit)).toBe('renderSomething');

    // And the SILENT case (§W): a line that merely mentions the field in prose
    // is not a finding, or the allowlist would have to carry every doc comment
    // and would stop being read.
    expect(PATTERN.test('   * `run.summary` is the recorded figure.'.trim())).toBe(true);
    const commentOnly = findings(['packages/reporting-engine/src/notify/history.ts']);
    expect(
      commentOnly.every((f) => !f.text.startsWith('*')),
      'a doc comment was reported as a code read',
    ).toBe(true);
  });
});
