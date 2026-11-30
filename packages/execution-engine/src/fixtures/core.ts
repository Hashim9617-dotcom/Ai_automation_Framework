import { test as base } from '@playwright/test';
import { type Logger, rootLogger } from '@aitp/shared';
import { loadEnvironment } from '../config/environment';
import type { EnvironmentConfig } from '../config/schema';
import { ApiClient } from '../api/api-client';
import { dataFactory } from '../data/factory';

/**
 * Fixtures with no browser dependency. API-layer tests use these alone, which is
 * what keeps the `api` project from launching Chromium it never needs.
 */
export interface CoreFixtures {
  env: EnvironmentConfig;
  log: Logger;
  api: ApiClient;
  data: typeof dataFactory;
}

/**
 * Options a PROJECT sets, so a pinned target reaches the tests (SEC-3a).
 *
 * Pinning `baseURL` in the config was not enough: everything a test reads from
 * `env` — credentials, timeouts, the application slug — came from a SECOND,
 * ambient resolution inside this worker fixture. Measured: with the fixture
 * still ambient, the demo suite ran with the demo's URL and the live
 * environment's config, and all twelve tests failed. A half-pinned target is
 * not pinned.
 */
export interface AitpProjectOptions {
  /** The environment a project is pinned to. Unset means "ask the ambient one". */
  environmentName: string | undefined;
  /**
   * WHAT THE RUN ASKED FOR on the command line, as text.
   *
   * Resolved in `playwright.config.ts`, which runs in the PARENT process where
   * `process.argv` is the real invocation, and handed to workers as an option.
   *
   * It exists because neither obvious source works from inside a test. A worker
   * is spawned with its own arguments, so `process.argv` there does not contain
   * the CLI's `--grep`; and `testInfo.config.grep` is the CONFIG's value, which
   * a CLI filter does not write back. Measured 2026-11-30: a gate reading either
   * one refused every write test for a condition that was actually met — correct
   * by accident, which is the worst way for a gate to be right.
   */
  requestedGrep: string;
}

/**
 * The `--grep` of this invocation, read from the parent's own arguments.
 *
 * Both spellings Playwright accepts, and `-g`. Returns '' when the run asked for
 * nothing, which is the honest answer and the one that opens no gate.
 */
/** The variable the parent's answer travels to its workers in. */
export const REQUESTED_GREP_VAR = 'AITP_REQUESTED_GREP';

/**
 * The run's `--grep`, resolved once in the parent and inherited by its workers.
 *
 * ## Why this is not simply `cliGrepText(process.argv)`
 *
 * `playwright.config.ts` is evaluated in the PARENT and AGAIN IN EVERY WORKER.
 * Measured 2026-11-30: the parent computed `"@write"` and the worker recomputed
 * `""` from its own arguments, so a config-level `use` value was overwritten by
 * the process that actually ran the test, and the gate refused every write for a
 * condition that was met.
 *
 * So the parent — the only process whose `argv` is the command line — WRITES its
 * answer into the environment, and a process whose own argv carries no grep
 * READS it back. The order of preference is what makes this safe in both
 * directions: a real `--grep` always wins over an inherited value, so a stale
 * variable in somebody's shell cannot claim a run asked for something it did not.
 */
export function resolveRequestedGrep(
  argv: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): string {
  const fromArgv = cliGrepText(argv);
  if (fromArgv !== '') {
    env[REQUESTED_GREP_VAR] = fromArgv;
    return fromArgv;
  }
  return env[REQUESTED_GREP_VAR] ?? '';
}

export function cliGrepText(argv: readonly string[]): string {
  const found: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--grep' || arg === '-g') {
      const next = argv[i + 1];
      if (next !== undefined) found.push(next);
    } else if (arg.startsWith('--grep=')) {
      found.push(arg.slice('--grep='.length));
    } else if (arg.startsWith('-g=')) {
      found.push(arg.slice('-g='.length));
    }
  }
  return found.join(' ');
}

export const coreTest = base.extend<
  CoreFixtures,
  { workerEnv: EnvironmentConfig } & AitpProjectOptions
>({
  environmentName: [undefined, { scope: 'worker', option: true }],
  requestedGrep: ['', { scope: 'worker', option: true }],

  workerEnv: [
    async ({ environmentName }, use) => {
      // A project that names its environment gets that one, whatever the
      // ambient value says. A project that does not falls through to
      // resolveEnvName(), which REFUSES rather than assuming a live system.
      await use(environmentName ? loadEnvironment(environmentName) : loadEnvironment());
    },
    { scope: 'worker' },
  ],

  env: async ({ workerEnv }, use) => {
    await use(workerEnv);
  },

  // eslint-disable-next-line no-empty-pattern
  log: async ({}, use, testInfo) => {
    await use(rootLogger.child(testInfo.title.slice(0, 60)));
  },

  // eslint-disable-next-line no-empty-pattern
  data: async ({}, use) => {
    await use(dataFactory);
  },

  api: async ({ playwright, env }, use) => {
    const baseURL = env.apiBaseUrl ?? env.baseUrl;
    const context = await playwright.request.newContext({ baseURL, ignoreHTTPSErrors: true });
    await use(new ApiClient(context, baseURL));
    await context.dispose();
  },
});
