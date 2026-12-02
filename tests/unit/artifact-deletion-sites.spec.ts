import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { findRepoRoot, LEDGER_DIR_NAME } from '@aitp/shared';
import { spawnSyncClean } from '../support/spawn-clean';

/**
 * EVERY PLACE THIS REPOSITORY DELETES SOMETHING UNDER `artifacts/` IS WRITTEN
 * DOWN, WITH A REASON IT CANNOT REACH THE WRITE LEDGER.
 *
 * ## Why the pruner's own refusal was the smaller half
 *
 * `pruneDirectories` now refuses a root from which `artifacts/ledger` is
 * reachable. But the pruner is not what destroyed the records this ledger exists
 * to replace — `globalSetup`'s `rmSync(artifacts/reports)` is, and it runs at the
 * start of EVERY invocation including `pnpm test:unit`. Guarding only the
 * mechanism that happened to be under discussion is the mistake CLAUDE.md records
 * against the compiled-dependency finding: **fixing the instance you found is the
 * smaller half; enumerate the class.**
 *
 * The class is "code in this repository that deletes a path under `artifacts/`".
 * Enumerated 2026-12-02, and it is three sites — small enough that freezing the
 * set costs nothing and a fourth appearing is worth a human looking at it.
 *
 * ## What this scan CANNOT see, stated rather than implied
 *
 * It is textual. It finds a deletion whose first argument MENTIONS `artifacts`,
 * because that is the signal available without dataflow analysis. So:
 *
 * - `rmSync(entry.path, …)` inside `pruneDirectories` is invisible here. That
 *   path is a real deletion of a real artifacts subdirectory, and it is covered
 *   by the pruner's own refusal and `ledger-not-pruned.spec.ts` instead. The two
 *   guards are complementary, and NEITHER is sufficient alone.
 * - a future `rmSync(someHelper())` would be invisible too.
 *
 * That is the vigilance this adds and the bound on it. The structural protection
 * is the refusal inside the pruner; this is the net that catches the obvious new
 * call before it ships.
 *
 * ## Why it does not simply flag `ledger`
 *
 * A scan for the word `ledger` in deletion calls would pass today, pass over a
 * `rmSync(artifacts, …)` that deletes the ledger along with everything else, and
 * report green either way — a detector bounded by whoever wrote the word list
 * (CLAUDE.md, on the U+FEFF that got past the invisible-character scan). The
 * subject is the artifacts tree, so the scan is over the artifacts tree.
 */

const ROOT = findRepoRoot();

/** The functions that delete. Matched as whole identifiers. */
const DELETERS = ['rmSync', 'rmdirSync', 'rm', 'unlinkSync', 'unlink'];

interface Site {
  file: string;
  line: number;
  call: string;
  argument: string;
}

/** The first argument's source text, read by balancing parentheses rather than splitting on `,`. */
function firstArgument(source: string, openParen: number): string {
  let depth = 0;
  for (let index = openParen; index < source.length; index += 1) {
    const character = source[index];
    if (character === '(' || character === '[' || character === '{') depth += 1;
    else if (character === ')' || character === ']' || character === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(openParen + 1, index);
    } else if (character === ',' && depth === 1) {
      return source.slice(openParen + 1, index);
    }
  }
  return source.slice(openParen + 1);
}

function deletionSites(relativePath: string): Site[] {
  const source = readFileSync(`${ROOT}/${relativePath}`, 'utf8');
  const sites: Site[] = [];
  const pattern = new RegExp(`\\b(${DELETERS.join('|')})\\s*\\(`, 'g');
  for (let match = pattern.exec(source); match !== null; match = pattern.exec(source)) {
    const openParen = match.index + match[0].length - 1;
    const argument = firstArgument(source, openParen).trim();
    sites.push({
      file: relativePath,
      line: source.slice(0, match.index).split('\n').length,
      call: match[1]!,
      argument,
    });
  }
  return sites;
}

/** A deletion whose target text names the artifacts tree. */
function concernsArtifacts(site: Site): boolean {
  return /\bartifacts\b/i.test(site.argument);
}

/**
 * THE ALLOWLIST (§AC — what is permitted, never what is forbidden).
 *
 * Each entry says why that deletion cannot reach `artifacts/ledger`. A new site
 * fails this suite until somebody writes that sentence, which is the entire
 * mechanism: the sentence is the review.
 */
const ALLOWED: { file: string; argument: string; why: string }[] = [
  {
    file: 'tests/support/global-setup.ts',
    argument: "path.join(artifacts, 'reports')",
    why:
      'names the `reports` subdirectory, a sibling of `ledger`. THIS is the deletion that ' +
      'destroyed the run.json copies the ledger replaces, so it is the one entry here that ' +
      'must never widen to `artifacts` itself.',
  },
  {
    file: 'tests/support/global-setup.ts',
    argument: "path.join(artifacts, 'test-results')",
    why: 'names the `test-results` subdirectory; Playwright owns it and rewrites it per run.',
  },
  {
    file: 'tests/demo/flaky-evidence-e2e.spec.ts',
    argument: 'artifacts',
    why:
      'a `mkdtempSync(tmpdir())` root the spec created for a CHILD Playwright run, not this ' +
      "repository's artifacts tree. Verified at authoring: line 87 assigns it from mkdtempSync.",
  },
];

test.describe('every artifacts deletion site is accounted for', () => {
  const tracked = (): string[] => {
    const listed = spawnSyncClean('git', ['ls-files', '*.ts', '*.mjs'], { cwd: ROOT });
    expect(listed.status, 'git ls-files must succeed').toBe(0);
    return (listed.stdout ?? '')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
  };

  /**
   * §T — ASSERT THE SCAN HAD A SUBJECT, and §AA — include an input it is KNOWN
   * to find.
   */
  test('D1: the scan reads real files and finds the deletions it is known to contain', () => {
    // wrong: a scan whose file list came back empty, or whose pattern no longer
    // matched `rmSync(`, reports "no unexplained sites" just as confidently as a
    // correct one. Both halves are asserted here so that the verdict in D2 is
    // about the repository rather than about the instrument.
    const files = tracked();
    expect(files.length, 'the file list must not be empty').toBeGreaterThan(100);

    const all = files.flatMap(deletionSites);
    expect(all.length, 'this repository certainly deletes things').toBeGreaterThan(5);

    // The two known-found inputs: global-setup's pair, which exist in a tracked
    // file and are the reason this suite exists.
    const setupSites = all.filter(
      (site) => site.file === 'tests/support/global-setup.ts' && concernsArtifacts(site),
    );
    expect(setupSites.map((site) => site.argument).sort()).toEqual([
      "path.join(artifacts, 'reports')",
      "path.join(artifacts, 'test-results')",
    ]);
  });

  test('D2: no artifacts deletion site is unexplained', () => {
    // wrong: before the allowlist existed, a new `rmSync(path.join(artifacts))`
    // anywhere in the repository was a silent change. This test's own emptiness is
    // only meaningful because D1 proved the scan can see the two sites that are
    // there — which is the pairing §AA asks for.
    const found = tracked().flatMap(deletionSites).filter(concernsArtifacts);

    const unexplained = found.filter(
      (site) =>
        !ALLOWED.some((entry) => entry.file === site.file && entry.argument === site.argument),
    );

    expect(
      unexplained.map((site) => `${site.file}:${site.line} ${site.call}(${site.argument})`),
      'a new deletion under artifacts/ needs an ALLOWED entry saying why it cannot reach the ' +
        'write ledger — see the doc at the top of this file',
    ).toEqual([]);
  });

  test('D3: every allowlist entry still matches a real site', () => {
    // wrong: an allowlist entry for a site that has moved or been deleted goes on
    // protecting nothing, and the list reads as a current description of the
    // repository while describing a previous one. Without this, D2 can be made
    // green by adding entries rather than by looking at the code.
    const found = tracked().flatMap(deletionSites).filter(concernsArtifacts);

    const stale = ALLOWED.filter(
      (entry) =>
        !found.some((site) => site.file === entry.file && site.argument === entry.argument),
    );

    expect(
      stale.map((entry) => `${entry.file} ${entry.argument}`),
      'stale allowlist entries',
    ).toEqual([]);
    for (const entry of ALLOWED) {
      expect(entry.why.length, `${entry.file} needs a reason, not a placeholder`).toBeGreaterThan(
        40,
      );
    }
  });

  test('D4: no allowed site names the ledger, and none deletes the artifacts root in-repo', () => {
    // wrong: an allowlist entry whose target is `artifacts` itself, or the ledger
    // directory, would be permission to delete the ledger written in the file whose
    // job is to prevent that. The one entry that names a bare `artifacts` is a
    // temp-dir root, so the test is scoped to sites in this repository's own tree.
    for (const entry of ALLOWED) {
      expect(entry.argument, `${entry.file} must not name the ledger`).not.toContain(
        LEDGER_DIR_NAME,
      );
      if (entry.file.startsWith('tests/demo/')) continue; // temp-dir roots, per their reason
      expect(
        entry.argument.replace(/\s/g, ''),
        `${entry.file} must delete a SUBDIRECTORY, never the artifacts root`,
      ).not.toBe('artifacts');
    }
  });
});
