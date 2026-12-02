import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import ts from 'typescript';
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

/** The functions that delete. Matched as the called name, however it is qualified. */
const DELETERS = ['rmSync', 'rmdirSync', 'rm', 'unlinkSync', 'unlink'];

interface Site {
  file: string;
  line: number;
  call: string;
  argument: string;
}

/**
 * PARSED, NOT PATTERN-MATCHED — and the two textual attempts that came first are
 * why.
 *
 * **First attempt: a regex over the raw source.** The files explaining this
 * mechanism quote it, so `rmSync(artifacts/reports)` in the write ledger's own
 * header and four sentences in this file were all reported as unexplained
 * deletion sites. Prose about a deletion must not read as a deletion, or the only
 * way to keep this green is to stop explaining anything.
 *
 * It was green for exactly one commit, and not because it worked: the subject is
 * `git ls-files`, and when this suite was written both the ledger package and
 * this file were still UNTRACKED, so the scan never saw the prose it would have
 * flagged. §AB — re-take a measurement before quoting it, above all one that
 * something outside the code can change.
 *
 * **Second attempt: `stripComments` first.** Correct for its two existing
 * callers, wrong here, and MEASURED wrong: handed
 * `tests/demo/flaky-evidence-e2e.spec.ts` it blanked a whole region — a `/*`
 * sequence inside a string swallowed everything to a later close — and both
 * genuine `rmSync` calls at the end of that file disappeared. Its own doc calls
 * that fail-closed, and for a scan looking FOR something it is. This scan is a
 * PROHIBITION, so a lost match is a deletion site silently permitted: the same
 * text, the opposite safety direction.
 *
 * D3 is what caught it — "every allowlist entry still matches a real site" went
 * red because a site the scan used to find had vanished. A prohibition cannot
 * notice what it stopped seeing; only the inverse test can.
 *
 * **So: the structural version of the question.** A TypeScript parse has no
 * opinion to drift. A comment is not a CallExpression and neither is a string
 * literal, so prose is excluded by construction rather than by a cleaning step
 * that can take code with it — and the planted fixture in D5, which is an array
 * of strings in this very file, stops being a finding for the same reason.
 *
 * Exported in the source-taking form so the scan has a falsifier (D5): handed
 * source directly it can be shown both the case it must flag and the case it must
 * stay silent about, instead of being trusted because a real tree happens to look
 * clean.
 */
export function deletionSitesInSource(source: string, label: string): Site[] {
  const parsed = ts.createSourceFile(label, source, ts.ScriptTarget.Latest, true);
  const sites: Site[] = [];

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      // The called NAME, however it is qualified: `rmSync(...)`,
      // `fs.rmSync(...)` and `fs.promises.rm(...)` are the same deletion.
      const callee = node.expression;
      const name = ts.isPropertyAccessExpression(callee)
        ? callee.name.text
        : ts.isIdentifier(callee)
          ? callee.text
          : undefined;
      const first = node.arguments[0];
      if (name !== undefined && DELETERS.includes(name) && first !== undefined) {
        sites.push({
          file: label,
          line: parsed.getLineAndCharacterOfPosition(node.getStart(parsed)).line + 1,
          call: name,
          argument: first.getText(parsed),
        });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  return sites;
}

function deletionSites(relativePath: string): Site[] {
  return deletionSitesInSource(readFileSync(`${ROOT}/${relativePath}`, 'utf8'), relativePath);
}

/**
 * A deletion whose target text names the artifacts tree, or the ledger itself.
 *
 * The second half is not a vocabulary guess: `ledgerDir` and `writeLedgerPath`
 * are the only two functions that construct a path to the ledger, so a deletion
 * built from either is one aimed at it. Naming them beats matching the word
 * `ledger`, which a variable called `existing.file` would slip past — the gap
 * that let `--rebuild`'s deliberate deletion stay invisible to this scan until
 * it was pointed at the helper instead of a local.
 *
 * The bound that remains, stated: a deletion whose path is built somewhere else
 * and passed in as a plain variable is still invisible here. That is why
 * `pruneDirectories` carries a refusal of its own rather than relying on this
 * scan, and why neither guard is sufficient alone.
 */
const LEDGER_PATH_HELPERS = ['ledgerDir', 'writeLedgerPath'];

function concernsArtifacts(site: Site): boolean {
  if (/\bartifacts\b/i.test(site.argument)) return true;
  return LEDGER_PATH_HELPERS.some((helper) => site.argument.includes(`${helper}(`));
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
    file: 'scripts/ledger-backfill.ts',
    argument: 'writeLedgerPath(ROOT, application)',
    why:
      'THE ONE DELIBERATE DELETION OF THE LEDGER, behind `--rebuild`, and it refuses unless ' +
      'EVERY line in the file has `source: "backfilled"`. Append-only protects lines recorded ' +
      'at the moment of a write; a reconstruction is derived from sources that are all still ' +
      'there and can be produced again. One line of real evidence and the rebuild is refused.',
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
  /**
   * TRACKED **AND** UNTRACKED-BUT-NOT-IGNORED, which plain `git ls-files` is not.
   *
   * This cost three separate reds in one session, each time for the same reason
   * and each time looking like a different bug: `ls-files` with no flags lists
   * only what is in the index, so a file being written right now is invisible to
   * the scan until somebody stages it. The suite was green over prose it would
   * have flagged, and then reported its own new deletion site as a stale
   * allowlist entry.
   *
   * A guard that cannot see uncommitted work is a guard that passes at exactly
   * the moment it is needed and fails afterwards, which is the worst available
   * ordering: the review happens before the commit.
   *
   * `--exclude-standard` keeps `.gitignore` respected, so `artifacts/` and
   * `scratch/` stay out — the ledger's own data file and one-shot probes are not
   * source and must not be scanned as if they were.
   */
  const sources = (): string[] => {
    const listed = spawnSyncClean(
      'git',
      ['ls-files', '--cached', '--others', '--exclude-standard', '*.ts', '*.mjs'],
      { cwd: ROOT },
    );
    expect(listed.status, 'git ls-files must succeed').toBe(0);
    return [
      ...new Set(
        (listed.stdout ?? '')
          .split('\n')
          .map((line) => line.trim())
          .filter((line) => line.length > 0),
      ),
    ];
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
    const files = sources();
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
    const found = sources().flatMap(deletionSites).filter(concernsArtifacts);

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
    const found = sources().flatMap(deletionSites).filter(concernsArtifacts);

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

  test('D5: the scan reads CODE and not prose, proved on planted source', () => {
    // wrong: without blanking comments the scan flags every sentence that quotes a
    // deletion, which is what it did — six findings, all of them doc comments in
    // the two files that explain this mechanism. Without the CATCHING half it
    // would be equally satisfied by a scan that matches nothing at all, so both
    // are planted here rather than inferred from a clean tree (§W).
    const planted = [
      '// rmSync(path.join(artifacts, "ledger")) would delete the write ledger.',
      '/**',
      ' * Prose about `rmSync(artifacts)` must not read as a deletion.',
      ' */',
      'export function housekeeping(artifacts: string): void {',
      '  rmSync(path.join(artifacts, "reports"), { recursive: true });',
      '}',
    ].join('\n');

    const sites = deletionSitesInSource(planted, 'planted.ts');

    // Exactly ONE: the real call, not the two sentences describing one.
    expect(sites.map((site) => site.argument)).toEqual(['path.join(artifacts, "reports")']);
    // And it names the line a human would open — the point of preserving newlines.
    expect(sites[0]!.line).toBe(6);
    expect(sites.filter(concernsArtifacts)).toHaveLength(1);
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
