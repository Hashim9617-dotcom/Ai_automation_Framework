import { z } from 'zod';

/**
 * One environment = one JSON file under config/env/. Anything secret
 * (passwords, tokens) is referenced via ${ENV_VAR} placeholders and resolved
 * from process.env at load time, so no credential is ever committed.
 */
export const environmentSchema = z.object({
  name: z.string(),
  /**
   * WHICH APPLICATION this environment points at — not which environment it is.
   *
   * `qa` and `app` can be two environments of one application, and they share
   * its per-application config (`config/apps/<application>/`), so that config is
   * keyed on this rather than on `name`. Two copies would drift.
   *
   * Required, and a slug rather than free text. Optional would mean a silent
   * fallback, and a fallback here picks a module map on a guess.
   */
  application: z.string().regex(
    /^[a-z0-9][a-z0-9-]*$/,
    // The examples are fictional on purpose: a message in packages/ naming a
    // real application would be the knowledge this layer must not carry.
    'application must be a lower-case slug such as "acme" or "northwind" — it names the ' +
      'directory under config/apps/, so an unresolved ${PLACEHOLDER} or a display name will not do',
  ),
  /**
   * WHAT TO CALL THE APPLICATION IN A REPORT — "Ecom ERP", not "ecom".
   *
   * A display name, never an identifier: nothing resolves a path or a config
   * directory from it, which is why `application` above refuses one.
   *
   * Optional, and optional here is safe where it would not be for `application`
   * — the fallback is the slug itself, which is terse but can never name the
   * wrong system. That is the whole test for whether a field may default: a
   * missing display name costs a reader politeness, a missing slug would cost
   * them the truth about which application a report is from.
   */
  applicationName: z.string().optional(),
  /**
   * WHAT TO CALL THE ENVIRONMENT — "dev", where the key is `ecom`.
   *
   * The key is what a run asks for and what the config file is named; it is not
   * always what the environment IS. `config/env/ecom.json` points at a DEV
   * system shared with QA and development, and a mail headed "ecom · ecom" says
   * that twice and answers it never.
   *
   * It travels in `RunTarget` beside the resolved URL, from this same file, for
   * the SEC-2 reason: a label that can be read from somewhere else than the URL
   * it describes is a label that can disagree with it.
   */
  environmentLabel: z.string().optional(),
  baseUrl: z.string().url(),
  apiBaseUrl: z.string().url().optional(),
  /**
   * Origins the application DECLARES as its own backend, comma-separated.
   *
   * A separate field from `apiBaseUrl` on purpose. `apiBaseUrl` is the base a
   * test's API request context is built on — one URL, used to MAKE requests.
   * This is the set used to CLASSIFY requests the browser made, and the two are
   * different questions with different cardinality. Overloading one identifier
   * with both is the mistake `openQuestions` already cost this repo weeks.
   *
   * Empty by default, and an empty list is the honest default rather than a
   * cautious one: with no declared API origin, every host but the page's own is
   * third-party, which is exactly what the platform knew before anybody said
   * otherwise. It is `parseApiOrigins` that turns the string into origins, and
   * that refuses a malformed entry by name rather than dropping it.
   */
  apiOrigins: z.string().optional(),
  timeouts: z
    .object({
      action: z.number().int().positive().default(15_000),
      navigation: z.number().int().positive().default(30_000),
      expect: z.number().int().positive().default(10_000),
      test: z.number().int().positive().default(90_000),
    })
    .default({}),
  retries: z.number().int().min(0).max(5).default(1),
  workers: z.number().int().min(1).max(32).default(4),
  users: z
    .record(
      z.object({
        username: z.string(),
        password: z.string(),
        role: z.string().default('user'),
      }),
    )
    .default({}),
  database: z
    .object({
      host: z.string(),
      port: z.number().int().default(5432),
      name: z.string(),
      user: z.string(),
      password: z.string(),
    })
    .optional(),
  features: z
    .object({
      selfHealing: z.boolean().default(false),
      aiRootCause: z.boolean().default(false),
      video: z.boolean().default(true),
      trace: z.boolean().default(true),
    })
    .default({}),
});

export type EnvironmentConfig = z.infer<typeof environmentSchema>;
