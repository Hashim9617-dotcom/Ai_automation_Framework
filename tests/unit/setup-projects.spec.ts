import { test, expect } from '@playwright/test';
import type { FullConfig, FullProject } from '@playwright/test/reporter';
import { setupProjectsOf } from '@aitp/reporting-engine';

/**
 * WHICH PROJECTS ARE INFRASTRUCTURE, derived from the dependency graph.
 *
 * The mail excludes these from its counts and its module table, so the set
 * decides which rows a reader is shown. §AE therefore forbids a hand-written
 * list: a missing entry would put `live-setup` back in the table, and a spurious
 * one would DROP A ROW the reader needs — the worse direction, and the silent
 * one.
 *
 * The definition used is Playwright's own: a project is infrastructure exactly
 * when another project names it in `dependencies`, or as its `teardown`.
 *
 * Nothing here reads `playwright.config.ts`, deliberately: this file tests the
 * RULE, and the fixtures below name `prepare` and `cleanup` rather than
 * `live-setup` so that a test of the rule cannot pass by agreeing with one
 * config. That this repo's own config comes out as `['live-setup']` is observable
 * in any `run.json` it writes, and `tests/unit/notify-body.spec.ts` B37–B39 are
 * the three readings of the result.
 */

/**
 * A `FullProject`, TYPED rather than cast (§AD).
 *
 * The code under test reads `name`, `dependencies` and `teardown`, and a cast
 * would let a future reader of a fourth field go unnoticed here. Playwright's
 * `FullProject` carries a dozen resolved fields this rule never looks at, so they
 * are supplied once with values that are obviously placeholders.
 */
function projectOf(
  name: string,
  dependencies: string[] = [],
  teardown?: string,
): Pick<FullProject, 'name' | 'dependencies' | 'teardown'> {
  return { name, dependencies, ...(teardown === undefined ? {} : { teardown }) };
}

function configOf(
  projects: Array<Pick<FullProject, 'name' | 'dependencies' | 'teardown'>>,
): Pick<FullConfig, 'projects'> {
  return { projects: projects as FullProject[] };
}

test.describe('the setup-project derivation @unit', () => {
  test('S1: a project another project DEPENDS ON is infrastructure', () => {
    // wrong: a hand-written `['live-setup']`. That is green on this repo today and
    // silently wrong the day the project is renamed — and the failure direction is
    // the bad one, because a stale name excludes nothing and the mail quietly goes
    // back to counting six tests for four cases. This fixture discriminates
    // because the dependency is named `prepare`, a word no hand-written list in
    // this repo contains.
    const derived = setupProjectsOf(
      configOf([
        projectOf('prepare'),
        projectOf('chromium', ['prepare']),
        projectOf('firefox', ['prepare']),
      ]),
    );
    expect(derived).toEqual(['prepare']);
  });

  test('S2: a project NOBODY depends on is not infrastructure', () => {
    // wrong: returning every project name, or every project with no tests of its
    // own. Either would satisfy S1 forever while excluding the whole run from the
    // reader's counts — the silent direction, since an empty module table reads as
    // a quiet run. This is S1's discriminating half: same shape of config, and the
    // only difference is that nothing names `chromium`.
    const derived = setupProjectsOf(
      configOf([projectOf('chromium'), projectOf('firefox'), projectOf('unit')]),
    );
    expect(derived).toEqual([]);
  });

  test('S3: a TEARDOWN project counts too, and the list is deduplicated and sorted', () => {
    // wrong: reading `dependencies` alone. A teardown project is as much not-a-test
    // as a setup one, and leaving it out is the denylist shape — the set of things
    // the renderer may exclude has to be derived, not enumerated hopefully. The
    // fixture also names `prepare` from two projects, so a missing dedupe would
    // return it twice, and orders the two so an unsorted result differs.
    const derived = setupProjectsOf(
      configOf([
        projectOf('prepare'),
        projectOf('cleanup'),
        projectOf('chromium', ['prepare'], 'cleanup'),
        projectOf('firefox', ['prepare']),
      ]),
    );
    expect(derived).toEqual(['cleanup', 'prepare']);
  });

  test('S4: a config with no projects at all derives an empty list, not a throw', () => {
    // wrong: assuming at least one project. `[]` here means "derived, and nothing
    // prepares anything", which the renderer must be able to tell from the absent
    // field meaning "this producer never derived it" — collapsing the two into one
    // falsy value is how three states become two.
    expect(setupProjectsOf(configOf([]))).toEqual([]);
  });
});
