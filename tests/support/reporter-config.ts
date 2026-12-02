import type { FullConfig, FullProject } from '@playwright/test/reporter';

/**
 * A `FullConfig` for `AitpReporter.onBegin`, with ONE cast, here.
 *
 * ## Why this file exists
 *
 * Four test files passed `{} as FullConfig`. That compiled, ran, and was correct
 * right up to the moment the reporter started reading a field — then sixteen
 * tests failed with `config.projects is not iterable`, which is §AD arriving
 * exactly as it is written down:
 *
 * > **A test fixture is TYPED, not cast.** The instrument must be required to
 * > supply every field the code under test reads; the field a cast lets you
 * > forget is the one no test will ever mention.
 *
 * A fully typed `FullConfig` literal is thirty-odd resolved fields the reporter
 * never looks at, so the cast cannot be removed outright. What it can be is
 * SINGULAR: the next field the reporter reads off its config breaks one place
 * instead of four, and the list below says what that is today.
 *
 * READ BY THE REPORTER, as of 2026-12-02: `projects` (each project's `name`,
 * `dependencies` and `teardown`, for the setup-project derivation). Nothing
 * else — `onBegin` otherwise takes its facts from the suite.
 */
export function reporterConfig(
  projects: Array<Pick<FullProject, 'name' | 'dependencies' | 'teardown'>> = [],
): FullConfig {
  return { projects } as unknown as FullConfig;
}
