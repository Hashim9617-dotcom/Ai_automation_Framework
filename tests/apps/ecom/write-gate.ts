/**
 * MAY THIS RUN WRITE? Every condition, in one place, as a pure function.
 *
 * ## Why a gate at all
 *
 * Everything before this batch was read-only against a development environment
 * that QA, BA and developers share. This batch creates real records in it. The
 * difference between "a write test ran where it was meant to" and "a write test
 * ran against a customer's UAT system" is a handful of environment values, and
 * nobody is going to re-check all of them at five o'clock.
 *
 * ## Why a pure function, and why it takes everything explicitly
 *
 * Nothing here reads `process.env`, resolves a URL or asks Playwright anything.
 * The caller supplies what it read (§AJ), so every refusal path has a unit test
 * that does not need an environment to produce it — which matters more here than
 * anywhere else in the repo, because the refusal paths are the product.
 *
 * ## It is an ALLOWLIST of conditions, all of which must hold
 *
 * Not a denylist of dangerous situations. A denylist is one unfamiliar
 * environment away from letting a write through, and the first unfamiliar
 * environment is always the one nobody wrote a rule for (§AC).
 */

/** The ONE host these writes may touch. */
export const ECOM_WRITE_HOST = 'synergystore.aitalkx.com';

/** The ONE application. */
export const ECOM_WRITE_APPLICATION = 'ecom';

/** The ONE environment key. */
export const ECOM_WRITE_ENVIRONMENT = 'ecom';

/** The opt-in variable, and the ONE value that counts as opting in. */
export const WRITE_OPT_IN_VAR = 'AITP_ECOM_WRITES';
export const WRITE_OPT_IN_VALUE = '1';

/** Named here so the refusal above can say it; the mode lives in rehearsal.ts. */
export const REHEARSAL_VAR = 'AITP_ECOM_REHEARSAL';

/** The tag a write test must carry, and the tags that forbid writing outright. */
export const WRITE_TAG = '@write';
export const READ_ONLY_TAGS = ['@readonly', '@smoke', '@nightly', '@diagnose'] as const;

export interface WriteGateInput {
  /** The resolved application slug. */
  application: string;
  /** The resolved environment KEY — not a label read from somewhere else. */
  environment: string;
  /** The URL the run actually resolved, so the host can be checked rather than trusted. */
  baseUrl: string;
  /** The raw opt-in value, exactly as the caller read it. `undefined` when unset. */
  optIn: string | undefined;
  /**
   * The grep the run RESOLVED, as text.
   *
   * Not `process.argv`. Measured 2026-11-30 against the real suite: a Playwright
   * WORKER is spawned with its own arguments, so the CLI's `--grep @write` is
   * simply not in the worker's argv and the gate refused every test for a
   * condition that was actually met. The refusal was correct by accident, which
   * is the worst way for a gate to be right — the next person would have "fixed"
   * it by deleting the check.
   *
   * `testInfo.config.grep` is the value Playwright itself resolved, so it says
   * what the run asked for wherever the test is executing.
   */
  grep: string;
  /** The tags on the test asking to write. */
  tags: readonly string[];
  /**
   * This run is a REHEARSAL: the create is intercepted and answered locally.
   *
   * It replaces the opt-in variable and nothing else. Every other condition —
   * the application, the environment, the resolved host, the explicit grep, the
   * tags — still has to hold, because a rehearsal drives the real UI of the
   * real system and the only thing standing between it and a write is an
   * interceptor that must be pointed at the right place.
   *
   * It is deliberately NOT a way to write without opting in: `AITP_ECOM_WRITES`
   * and this are mutually exclusive, and asking for both is refused rather than
   * resolved in either direction (§AC).
   */
  rehearsal: boolean;
}

export interface WriteGateVerdict {
  allowed: boolean;
  /** Every reason it was refused. ALL of them, not the first. */
  refusals: string[];
  /** One sentence, already phrased for whoever has to act on it. */
  why: string;
}

/**
 * Is `--grep` selecting write tests?
 *
 * Playwright takes `--grep X` and `--grep=X`, so both are read. The question is
 * deliberately "does the grep MENTION the write tag" rather than "does it equal
 * it": `--grep "@write"` and `--grep "@ecom.*@write"` are both a person asking
 * for writes on purpose, and neither is a scheduled suite that happened to
 * collect one.
 */
export function grepSelectsWrites(grep: string): boolean {
  return grep.includes(WRITE_TAG);
}

/**
 * Playwright's resolved grep, flattened to text.
 *
 * `FullConfig.grep` is a RegExp or an array of them, and with no `--grep` it is
 * `/.*` + `/` — which matches everything and mentions nothing, so it reads as
 * "the run did not ask for writes" without needing a special case.
 */
export function grepText(grep: RegExp | RegExp[] | string | undefined): string {
  if (grep === undefined) return '';
  if (typeof grep === 'string') return grep;
  if (Array.isArray(grep)) return grep.map((one) => one.source).join(' ');
  return grep.source;
}

/** The host of a URL, or `null` when it is not one. */
function hostOf(url: string): string | null {
  try {
    return new URL(url).host;
  } catch {
    return null;
  }
}

export function checkWriteGate(input: WriteGateInput): WriteGateVerdict {
  const refusals: string[] = [];

  if (input.application !== ECOM_WRITE_APPLICATION) {
    refusals.push(
      `the application is "${input.application}", and these writes are only ever for ` +
        `"${ECOM_WRITE_APPLICATION}". DMS is a live UAT system and the demo is a fixture; ` +
        'neither may be written to by this suite, whatever else is set.',
    );
  }

  if (input.environment !== ECOM_WRITE_ENVIRONMENT) {
    refusals.push(
      `the environment is "${input.environment}", not "${ECOM_WRITE_ENVIRONMENT}". The ` +
        'application and the environment are checked separately on purpose: one names which ' +
        'module map applies and the other names where the run goes, and a write needs both.',
    );
  }

  /**
   * THE HOST, read from the URL the run RESOLVED — not from the environment name.
   *
   * SEC-2 in this repo is an ambient `BASE_URL` redirecting every environment key,
   * `local` included, at a live customer system while the run printed the right
   * label. A gate that trusted the label would have let that through, so the one
   * thing that cannot be redirected — the host of the URL actually in use — is
   * what is checked, and it is checked for EXACT equality.
   */
  const host = hostOf(input.baseUrl);
  if (host === null) {
    refusals.push(`the base URL "${input.baseUrl}" is not a URL, so its host cannot be checked.`);
  } else if (host !== ECOM_WRITE_HOST) {
    refusals.push(
      `the run resolved to host "${host}", and writes are permitted only against ` +
        `"${ECOM_WRITE_HOST}". The host is checked rather than the environment NAME because a ` +
        'name can be redirected by an ambient variable and a resolved URL cannot (SEC-2).',
    );
  }

  /**
   * REHEARSING AND WRITING ARE EXCLUSIVE, and asking for both is a refusal.
   *
   * Not "the rehearsal wins" and not "the write wins". Somebody who has set
   * both has two beliefs about what this run does, and a gate that picks one
   * of them has made the decision for them — in a place where the two outcomes
   * are "nothing happened" and "a record exists in a shared system".
   */
  if (input.rehearsal && input.optIn === WRITE_OPT_IN_VALUE) {
    refusals.push(
      `both ${WRITE_OPT_IN_VAR} and ${REHEARSAL_VAR} are set. A rehearsal intercepts the ` +
        'create and a real run sends it; a run cannot be both, and guessing which was meant ' +
        'decides between "nothing happened" and "a record exists". Unset one.',
    );
  } else if (!input.rehearsal && input.optIn !== WRITE_OPT_IN_VALUE) {
    refusals.push(
      `${WRITE_OPT_IN_VAR} is ${input.optIn === undefined ? 'not set' : `"${input.optIn}"`}, ` +
        `and it must be exactly "${WRITE_OPT_IN_VALUE}". Anything else — empty, "true", "0", a ` +
        'leftover from another shell — is not an opt-in, because a gate that accepts several ' +
        'spellings is a gate somebody opens by accident.',
    );
  }

  if (!grepSelectsWrites(input.grep)) {
    refusals.push(
      `this run's grep is ${JSON.stringify(input.grep)}, which does not mention ${WRITE_TAG}. ` +
        'The variable alone is not enough: a ' +
        'scheduled suite running in a shell where it happens to be set must not start writing, ' +
        'so the run has to ASK for write tests as well as be allowed to have them.',
    );
  }

  if (!input.tags.includes(WRITE_TAG)) {
    refusals.push(`this test does not carry ${WRITE_TAG}, so it is not a write test.`);
  }

  /**
   * A READ-ONLY TAG FORBIDS WRITING, whatever else is true.
   *
   * This is the clause that makes "smoke runs can never write" a property rather
   * than a scheduling convention. If somebody tags a test `@smoke @write` — by
   * copying a describe block, which is how it would happen — the smoke tag wins
   * and the test refuses, instead of a nightly run quietly creating records.
   */
  const forbidding = READ_ONLY_TAGS.filter((tag) => input.tags.includes(tag));
  if (forbidding.length > 0) {
    refusals.push(
      `this test carries ${forbidding.join(', ')}, which forbids writing. A test cannot be both ` +
        'part of a read-only suite and a write test; the read-only tag wins so that a ' +
        'copy-pasted describe block fails loudly instead of writing quietly.',
    );
  }

  if (refusals.length > 0) {
    return {
      allowed: false,
      refusals,
      why:
        `REFUSING TO WRITE. ${refusals.length} condition(s) not met:\n  - ${refusals.join('\n  - ')}\n` +
        'Every condition must hold. This is an allowlist, not a checklist to argue with.',
    };
  }

  return {
    allowed: true,
    refusals: [],
    why: input.rehearsal
      ? `REHEARSAL permitted: ${ECOM_WRITE_APPLICATION} on ${ECOM_WRITE_HOST}, create intercepted`
      : `write permitted: ${ECOM_WRITE_APPLICATION} on ${ECOM_WRITE_HOST}, opted in and asked for`,
  };
}
