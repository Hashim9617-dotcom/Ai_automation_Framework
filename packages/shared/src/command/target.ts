/**
 * What a run actually ran against.
 *
 * `docs/phase-2-command-box.md` §5. `environment` alone is not enough: it is a
 * key (`local`, `qa`, `app`), and a reader three weeks later cannot tell which
 * URL that resolved to. Worse, the same key resolves differently on different
 * machines — on 2026-09-11 every key here resolved to a live customer system,
 * including `local`, whose file names the demo app in plain text.
 *
 * > **A green run against the demo app must never read like one against a
 * > customer system** — and a run against a customer system must never be
 * > mistakable for a demo.
 *
 * So the resolved URL travels with every response and every run record, and
 * `isDemoApp` is COMPUTED from that URL rather than declared. Same reason the
 * triage report carries its provenance block instead of leaving the qualifier
 * in prose: a qualifier in prose does not survive being copied into a slide.
 */

export interface RunTarget {
  /** The key that was asked for. */
  environment: string;
  /**
   * WHICH APPLICATION this environment points at — the `config/apps/<slug>/` name.
   *
   * REQUIRED, and recorded here rather than alongside, for the reason the whole
   * struct exists: the label and the target have to come from ONE resolution or
   * they can disagree. `environment` is a key — `app`, `qa` and `staging` are three
   * environments of one application — so a report headed only by the key cannot say
   * which system it is about, and two reports from two applications are
   * indistinguishable once they are open in two tabs (B7).
   *
   * Not optional: an optional field here means a silent fallback, and a fallback
   * naming the wrong application is exactly the confident-wrong-label failure
   * SEC-2 earned this struct for.
   */
  application: string;
  /**
   * DISPLAY LABELS, resolved from the same environment file as the URL.
   *
   * Both optional, and optional is safe for exactly these two because the
   * fallback is the key itself — terse, never wrong. The paragraph above
   * explains why `application` may not be optional, and the difference is the
   * test: a missing display name costs a reader politeness, a missing slug would
   * cost them the truth about which system a report is from.
   *
   * They are here rather than in the mail renderer's own input because of SEC-2:
   * a label resolved from a different source than the URL it sits beside is a
   * label that can disagree with it, and this struct exists to make that
   * impossible.
   */
  applicationName?: string;
  /** "dev", where `environment` is the key `ecom`. */
  environmentLabel?: string;
  /** What that key actually resolved to, after interpolation and overrides. */
  baseUrl: string;
  /**
   * True only when this is the repo's own bundled demo app.
   *
   * Computed by comparing the resolved ORIGIN to the demo server's, never by
   * trusting the environment's name — `local` pointing at a customer system is
   * exactly the case this exists to make visible.
   */
  isDemoApp: boolean;
}

/** The origin `scripts/serve-demo.mjs` listens on. */
export function demoAppOrigin(port = process.env.DEMO_APP_PORT ?? '4173'): string {
  return `http://127.0.0.1:${port}`;
}

const originOf = (url: string): string | undefined => {
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
};

export function describeTarget(
  environment: string,
  baseUrl: string,
  application: string,
  /**
   * The display labels from the SAME resolved environment, when it has any.
   *
   * An object rather than two more positional parameters: four strings in a row
   * of which three are names is a call nobody can read, and a transposed pair
   * would be a label naming the wrong thing — which is what this struct exists
   * to prevent.
   */
  labels: { applicationName?: string | undefined; environmentLabel?: string | undefined } = {},
): RunTarget {
  const resolved = originOf(baseUrl);
  const demo = originOf(demoAppOrigin());
  // `localhost` and `127.0.0.1` are the same server and different origins, so
  // the host is compared by value rather than by string equality of the origin.
  const isLoopback = (origin: string | undefined): boolean => {
    if (!origin) return false;
    const { hostname } = new URL(origin);
    return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]';
  };
  const samePort =
    resolved !== undefined && demo !== undefined && new URL(resolved).port === new URL(demo).port;

  return {
    environment,
    application,
    // OMITTED when absent, never an empty string: `run.json` is archived and
    // read back, and `""` would be a label somebody declared rather than one
    // nobody did.
    ...(labels.applicationName ? { applicationName: labels.applicationName } : {}),
    ...(labels.environmentLabel ? { environmentLabel: labels.environmentLabel } : {}),
    baseUrl,
    isDemoApp: isLoopback(resolved) && samePort,
  };
}
