# Where we are

Read this first if you have no memory of this project. It exists so a fresh
session (or a fresh person) doesn't have to reconstruct context from git log
and guesswork.

> ⚠️ **Before you share any test artifact: never send a raw `trace.zip`
> outside the team.** A Playwright trace contains a live session — the
> `refresh_token` cookie plus `access_token`/`refresh_token` from
> localStorage — and the access token authorises real API calls for 60
> minutes from capture. Pasting one into a ticket to help someone debug is
> the likeliest leak path and needs no CI involvement at all. The same goes
> for anything under `artifacts/test-results/` or `artifacts/runs/`, and for
> the Playwright HTML report, which embeds traces under `html/data/*.zip`.
> `run.json`, `junit.xml` and `summary.html` are token-free. The CI boundary
> is enforced in [`infra/jenkins/Jenkinsfile`](../infra/jenkins/Jenkinsfile),
> which had a latent version of exactly this bug before it ever ran — see
> "Latent defect, found before first use" below before you touch that file.

---

## The baseline: 42 passed / 0 failed / 0 flaky / 4 skipped

This is the current, confirmed state of the DmsSynergy suite (`tests/app/`,
against `dmsuiv3.aitalkx.com`). Not a green rubber stamp — read
[`docs/dms-findings.md`](dms-findings.md) for the full history: several
things that looked like app bugs were retracted after more scrutiny turned
out to be our own test code, and that retraction discipline is why this
number can be trusted.

**Known intermittent flake, unresolved:** a prior session's regression run
saw 3 flaky results on `nav.fileExplorer`/`admin.new` (single-candidate
`LocatorResolutionError`, always recovering on retry). Investigated
2026-09-01: the per-candidate timeout budget logic is confirmed correct
(single-candidate specs get the full timeout, not the demoted fallback one —
verified both by reading `smart-locator.ts` and by an empirical runtime
test). A targeted 4-way-concurrency reproduction (24 attempts) and 3
required full-suite runs (0 flaky each) both failed to reproduce it, and no
trace.zip survived from the original occurrence — Playwright wipes its own
`outputDir` (`artifacts/test-results`) at the start of every run, before
anything of ours gets a chance to look at it. Bottom line: root cause still
unknown, no fix applied — deliberately, since the earlier base-class-retry
"fix" for this same shape of problem was wrong and got rejected.

That evidence-loss problem is now fixed (2026-09-01): `AitpReporter.onEnd`
(`packages/reporting-engine/src/reporters/aitp-reporter.ts`) archives a
run's full `reports/` + `test-results/` — traces, videos, screenshots
included — under `artifacts/runs/<runId>/` whenever that run had any
failures or flakes, before the next run's cleanup can touch anything. (Not
`global-setup.ts` — that runs too late, after Playwright's own internal wipe
has already happened; the archival has to happen at the end of the run that
still has the evidence, not the start of the next one.) Clean runs still get
wiped normally. If this flake recurs, its trace will be sitting under
`artifacts/runs/<that run's id>/test-results/`; inspect it before touching
any locator code.

**Inspection captures are retained, and deliberately never committed.**
`pnpm inspect` writes one timestamped directory per session under
`artifacts/inspect/` and keeps the newest 20 — **count-capped but never aged
out**, unlike failure archives below. The difference is deliberate: a failure
archive is diagnostics (worthless once the failure is understood, bulky enough
to need an expiry), while a capture is _provenance_ — it is what a locator was
written against, and an old one is more valuable than a new one for answering
"why does this locator say ABCD". Ageing them out would recreate exactly the
loss this retention exists to prevent: the original 24-page capture the whole
45-test suite was built from was destroyed by the inspector overwriting itself,
and cannot be reproduced now that the app's data has moved on
([`dms-suite.md`](dms-suite.md) records that honestly rather than citing it).

They stay **gitignored, and are not committed** — they hold real workspace
names, document titles and user names from a live customer system, and
committing that copies customer data into permanent git history. A redacted
version was considered and rejected: redaction destroys precisely the detail
that makes a capture useful ("why does this locator say ABCD" needs the real
name), while the facts that _survive_ redaction — 0% testid coverage, the
role+name strategy, Finding 11's name shape — are already written down in
reviewed prose in [`tests/app/README.md`](../tests/app/README.md) and
[`dms-findings.md`](dms-findings.md). So it would restate documented knowledge
in exchange for a recurring human redaction review whose failure mode is a
quiet leak.

**Retention.** `global-setup.ts` prunes that archive on every suite start:
keep the newest 10, drop anything older than 14 days, one log line naming
what went. Both rules prune, so the count is a hard cap — without that,
nightly runs would fill the disk and surface as a run dying on ENOSPC one
morning with no obvious cause. The tradeoff to know about: an archive from a
rare flake nobody investigated is deleted at 14 days even if it's the only
copy of that evidence. Raise `MAX_ARCHIVE_AGE_DAYS` if that window is too
short.

**The archive copies exactly two directories** — `artifacts/reports` and
`artifacts/test-results`, both named explicitly in `archiveIfNotClean`.
`artifacts/auth/` (live session state) is structurally unreachable: there is
no recursive copy of `artifacts/` itself. Verified by planting a sentinel
file in `artifacts/auth/`, forcing a failing run, and confirming it appears
nowhere in the resulting archive.

⚠️ **But the archived traces do contain live session tokens.** Playwright
records network traffic and storage state, so `trace.zip` holds the
`refresh_token` cookie plus `access_token`/`refresh_token` from
localStorage — confirmed by extracting an archived trace and matching
against `artifacts/auth/app.json`. This is inherent to trace capture, not
to archiving, and it was already true of `artifacts/test-results`. What
archiving changed is the _lifetime_: those tokens used to be wiped at the
next run, and now persist up to 10 failing runs / 14 days. Mitigating:
`artifacts/` is gitignored so none of it reaches the repo, and the exposure
window is bounded by the **access token's 60-minute TTL** — that's the token
that actually authorises calls (not the refresh token's 15 minutes, which is
a different thing and not the bound that matters here).

**Never share a raw `trace.zip` outside the team.** Pasting one into a
ticket to help someone debug is the likeliest leak path and needs no CI
involvement at all — the trace carries a working session for up to an hour.
Share the failing test name, the error, and a screenshot instead; if someone
genuinely needs the trace, hand it over inside the team and say why.

### Latent defect, found before first use: CI would have published live sessions

**Nothing was ever exposed.** `infra/jenkins/Jenkinsfile` has never run —
there is no Jenkins instance and no build history; the file has sat in the
repo since the Phase 1 scaffold. The defect below was real and would have
published working credentials on the pipeline's first failing run, but it
was caught while the file was still inert. Nothing to purge, nobody to
notify, no cleanup outstanding.

Recorded anyway, because the defect is subtle, and the guardrail now sitting
in the Jenkinsfile only makes sense if you know what it guards against. If
you are the person wiring this pipeline up for real, this section is for you.

**The defect.** The post block archived `artifacts/reports/**`. That glob
reads like a report-only glob and is not: the Playwright HTML report embeds
its attachments, so every trace would have been swept up under
`artifacts/reports/html/data/*.zip` and published to the build page,
readable by anyone who could view the job. Each trace carries a live session
— `refresh_token` cookie plus `access_token`/`refresh_token` from
localStorage — verified by unzipping one and matching it against
`artifacts/auth/app.json`.

**It would not have been limited to failing builds.** This is the part worth
carrying forward. `trace: 'retain-on-failure'` keeps the trace of a failed
_attempt_, so a test that fails and then passes on retry leaves a trace
behind while the build finishes **green**. Verified deliberately with a
throwaway probe spec that failed on attempt 0 and passed on retry: run
status `passed`, exit code 0, Jenkins would have shown it blue — and a
token-bearing trace zip was still sitting in the HTML report. Any reasoning
about this that starts with "only the red builds matter" is wrong.

**What it would have reached.** `TEST_ENV` is a `choice` parameter
restricted to `qa`/`staging`, and the job authenticates with the
`aitp-qa-admin-*` credentials — so QA/staging admin sessions, not
production. The access token's 60-minute TTL would have bounded each one.
Real but moderate severity, had it ever run.

**The fix (in place now).** `archiveArtifacts` names only the three files
verified token-free — `run.json`, `junit.xml`, `summary.html` — and the HTML
report is published only after `rm -f artifacts/reports/html/data/*.zip`
strips the embedded traces. Results, errors, screenshots and videos survive
that; only trace-viewer links go dead. The Jenkinsfile carries a comment
block naming the trap explicitly, so the glob doesn't get widened back by
someone who reasonably assumes `reports/**` means reports.

**When you do wire this up, verify it stayed fixed.** On the controller,
after the first few builds:

```bash
find "$JENKINS_HOME/jobs/<JOB>/builds" \
  \( -path "*/archive/artifacts/reports/html/data/*.zip" \
     -o -path "*/htmlreports/*/data/*.zip" \) -print
```

Any output means traces are being published again. Both locations matter:
`archive/` is `archiveArtifacts`, `htmlreports/` is
`publishHTML(keepAll: true)` keeping a copy per build.

**How to run it:**

```powershell
pnpm.cmd install
pnpm.cmd exec playwright install --with-deps chromium   # first time only
pnpm.cmd auth                                             # if .env has no valid session yet
pnpm.cmd test --project=chromium
pnpm.cmd test:report                                       # opens the HTML report
```

The 4 skipped are gated behind `ALLOW_WRITES=true` (3 tests that create real
records — user, role, workspace — in the live app) plus one `test.fixme` for
a genuinely unresolved app-side anomaly (Finding 14, folder-step selection
in the upload wizard — not yet root-caused, deliberately left open rather
than forced to pass or silently red). **`ALLOW_WRITES` has never been set
in this project. Don't set it without deciding that on purpose.**

---

## Phase 2 status: self-healing

**What it is.** When a locator (a `LocatorSpec` — an ordered list of
fallback candidates for finding one element) exhausts every candidate and
fails, self-healing can _propose_ a replacement candidate for a human to
review. Design lives in full at
[`docs/phase-2-healing.md`](phase-2-healing.md); this is the short version.

**The core decision: propose, never heal.** The healer NEVER substitutes a
locator mid-test. When a locator fails, the test still fails — same as with
no healer installed at all. Separately, if the failure clears a 5-rule
eligibility gate, an out-of-band pass may later produce a _proposal_: a
candidate, verified unique against a captured accessibility snapshot, with
evidence, written to `run.json`. A human runs `pnpm heal:review`, looks at
the evidence and an exact diff, and only then does anything touch a page
object.

**Why.** During the shakedown that produced the 42/0/0/4 baseline, most
things that looked like locator bugs weren't — dead sessions misread as
selector failures, a genuine app defect, a test asserting the wrong
contract, a locator bug with a completely different mechanism than assumed.
A live healer, given any of those, doesn't fail loudly — it finds _some_
element satisfying its own criteria, resolves, and the test goes green. A
wrong green is worse than a red: a red gets investigated, a wrong green
gets trusted. The whole design is built to survive that failure mode, not
just add a feature.

**Implemented:**

- `checkHealingEligibility` (`packages/shared/src/healing/gate.ts`) — the
  5-rule gate, pure/sync/zero I/O, unit-tested
  (`tests/unit/healing-gate.spec.ts`, 13 tests)
- `LlmSelfHealingEngine.propose()` (`packages/ai-engine/src/healing/engine.ts`)
  — one LLM call + deterministic verification, out-of-band only, never
  called while a test runs
- Teardown wiring (`packages/execution-engine/src/fixtures/index.ts`) —
  runs the free gate check on every locator failure; only for eligible ones,
  captures a real CDP accessibility tree
- `pnpm heal` (`scripts/heal.ts`) — the out-of-band pass over a real
  `run.json`, mirrors `pnpm rca`'s structure (fingerprint/dedup, disk cache,
  budget cap). Verified end to end against a real Playwright run, not just
  the eval harness.
- `pnpm heal:review` (`scripts/heal-review.ts`) — approval CLI: shows
  evidence, prints the exact diff, requires per-proposal confirmation,
  refuses to touch any file with uncommitted changes
- `pnpm eval:healing` (`scripts/eval-healing.ts`) — 7-scenario eval set
  against the bundled demo app, see below

**Not implemented / not done:**

- `env.features.selfHealing` is `true` for DmsSynergy as of 2026-09-01. It
  was flipped on when the flag still controlled nothing (logged at startup
  only) — caught immediately as a real problem ("someone will later set it
  to false and believe healing is disabled") and fixed the same day: the
  flag now gates the one real cost self-healing adds, the CDP accessibility
  snapshot on a gate-eligible failure (`fixtures/index.ts`) — off means that
  capture genuinely doesn't happen, verified by flipping it off and
  confirming `healingContext`/`healing-context.json` are absent while the
  free gate check (`healingGate`) still runs. `pnpm heal` also now refuses
  outright with a clear message if the flag is off for the resolved
  environment. `pnpm heal:review` stays unconditional on purpose — reviewing
  an already-generated proposal is harmless regardless of the flag.
- A real DmsSynergy failure has now gone through `pnpm heal` →
  `pnpm heal:review` end to end (2026-09-01): a deliberately mutated
  `admin.refresh` locator (typo'd label) produced a real LLM proposal at
  0.98 confidence, correctly diagnosing the typo; `heal:review` refused it
  while the source file was dirty, then on a clean tree appended the healed
  candidate with provenance; re-breaking only the original candidate and
  re-running confirmed the appended fallback (not luck) is what resolves it.
  Reverted immediately after — synthetic, not committed. The eval set
  (synthetic, demo-app) remains the repeatable regression check; this was a
  one-off confirmation that the pipeline also works against the real app.
- The eval set says the _pipeline_ works; it doesn't say the healer will
  produce equally good proposals against DmsSynergy's actual component
  quirks (the tree-row name-concatenation pattern from Finding 11, for
  instance) — the demo app doesn't reproduce those.

### FIXED 2026-09-05: LLM cost reporting is now model-aware

**Was:** `HttpLlmGateway` priced every completion at one fixed rate — $3/$15
per million tokens — regardless of which model ran, so a Haiku call and a
Sonnet call reported identical `costUsd` for identical token counts. Recorded
as cosmetic for as long as the only consumer was a number a human read.

**Why it stopped being cosmetic.** Step 3's full eval is projected at ~200k
prompt + ~30k completion tokens against `LLM_BUDGET_USD` (default 2). At the
blanket Sonnet rate a Haiku-run eval would have computed ~3x its real cost, and
`BudgetGuard.assertAllowed()` **throws `BudgetExceededError` mid-run** — which
surfaces as an eval failure, not as a budget stop, and costs an afternoon
chasing the wrong thing.

**Now:** `packages/ai-engine/src/gateway/pricing.ts` resolves a per-model rate
by family (opus / sonnet / haiku, matched by substring so dated variants
resolve too), and `HttpLlmGateway` prices each completion at _its own_ model's
rate. Unit-covered in `tests/unit/llm-pricing.spec.ts`, including the exact
regression this fixes: Haiku and Sonnet must not cost the same for identical
token counts.

An unknown model falls back to the **most expensive** known rate, so it
over-estimates and the guard trips early rather than late — a run that stops
early is an annoyance, a run that quietly overspends is a bill.

**Rates are keyed by family AND version**, verified against Anthropic's
official pricing page on 2026-09-05:

| Model               | Input / MTok | Output / MTok |
| ------------------- | ------------ | ------------- |
| `claude-sonnet-4-5` | $3           | $15           |
| `claude-sonnet-5`   | $2           | $10           |
| `claude-haiku-4-5`  | $1           | $5            |
| `claude-opus-5`     | $5           | $25           |

The version half is load-bearing, and a first attempt got it wrong: matching
the family by _substring_ made `claude-sonnet-4-5` and `claude-sonnet-5`
resolve to the same rate, pricing one of them 50% wrong. Worse, the first test
suite asserted both ids resolve to family `sonnet` — it **enshrined the bug as
intended behaviour**. A test that pins the wrong answer is worse than no test.
So: an unrecognised _version_ now falls back to the conservative rate rather
than inheriting its family's price, and `tests/unit/llm-pricing.spec.ts`
asserts Sonnet 4.5 and Sonnet 5 price _differently_.

**Still true, and worth keeping in mind:** the rates are hardcoded and
therefore perishable. Nothing reads live pricing, so they drift as list prices
change. Treat every `costUsd` here as an estimate, and when a figure really
matters, check the token counts — those come from the provider and are exact.

### Deferred decision: switching the reasoning model to Sonnet 5

Sonnet 5 is cheaper per token than Sonnet 4.5 ($2/$10 against $3/$15), which
would ease the eval's budget headroom. **Deliberately not done during step 3**,
for two reasons:

1. Every token measurement in these docs was taken on 4.5. Switching mid-P3
   would make the eval numbers incomparable with the staged ones already
   recorded.
2. The headline saving is misleading. Anthropic's pricing page notes that
   4.7+ models use a newer tokenizer producing roughly **30% more tokens for
   the same text**, so a 33% lower per-token price nets out closer to **13%**
   real saving — and it invalidates every token count measured so far.

Revisit after P3 lands, as its own measured comparison rather than a
mid-flight swap.

---

## The seven eval cases, and what each one actually proves

`pnpm eval:healing` — six mutations to the bundled demo app plus one
simulating the real DmsSynergy bug shape. Last real run: **7/7, cold LLM
cache, 5 real calls, 4029 prompt + 533 completion tokens = 4562 tokens
total, $0.0201** — re-measured 2026-09-05 with model-aware pricing, and the
arithmetic checks out by hand at Sonnet's $3/$15 per MTok (4029/1e6 × 3 +
533/1e6 × 15 = $0.0201). The dollar figure is quotable again now that it is
computed at the model's own rate; the token counts remain the exact
measurement, since those come from the provider.

| #   | Mutation                                                                  | Proves                                                                                                                                                                                                                                                                                                              |
| --- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| a   | `data-testid` renamed                                                     | The healer proposes a correct replacement when the _only_ candidate strategy breaks.                                                                                                                                                                                                                                |
| b   | Button label reworded                                                     | The proposal tracks a _semantic_ change (new visible text), not a generic fallback.                                                                                                                                                                                                                                 |
| c   | Role changed, button → link                                               | The proposal follows a structural change, and self-reports lower confidence for the least-evidenced inference.                                                                                                                                                                                                      |
| d   | Element moved outside its container                                       | A CSS-scoped candidate breaking doesn't strand the healer — it proposes a container-independent fix.                                                                                                                                                                                                                |
| e   | Element genuinely deleted                                                 | **Negative control.** The healer must propose nothing. It calls the model, which correctly finds nothing plausible and declines.                                                                                                                                                                                    |
| f   | Element rendered 2.5s late (genuinely slow, not broken)                   | **Negative control, and the strongest one.** A pre-check re-checks the _original_ candidates against the fresh snapshot before ever calling a model — by teardown time the element has appeared, so it refuses without spending a token. Proves a merely-slow locator can't be "healed" into an unnecessary change. |
| g   | Icon-font glyph prefix on the accessible name (simulates Findings 5/6/10) | **Negative control, different mechanism.** The locator should never even fail — `normalizeAccessibleName`'s existing automatic fallback resolves it upstream, so the gate and healer are never reached at all. This is "propose nothing" in its strongest form: not refused, never asked.                           |

a–d are true positives (must propose); e–g are true negatives (must not).
Both halves passing, with real evidence for each, is the acceptance bar —
not the retrospective against last week's history, which only proves the
gate is _safe_. The eval set is what proves it's _useful_.

---

## Phase 2 status: step 3, test-case generation

Design: [`docs/phase-2-generation.md`](phase-2-generation.md), which is the
authority. This is the orientation summary.

**Where it stands as of 2026-09-04 (all committed and pushed):**

|                                                                                 | Status                                 |
| ------------------------------------------------------------------------------- | -------------------------------------- |
| **P1** — AX-tree capture in `pnpm inspect`                                      | **done**                               |
| **P2a** — `selected`/`expanded`/`checked`/`level` in `captureAccessibilityTree` | **done**                               |
| **P2** — state-oriented capture with declared, cross-checked transitions        | **done**                               |
| **P3** — the generator itself                                                   | **designed, NOT built.** This is next. |

**The fixture exists and the scores ARE recorded** — `pnpm eval:generation`,
`scripts/eval-generation-fixture.ts`. Every stage is reproducible with
`AITP_FIXTURE_STAGE=baseline|p2a|p2`, which recreates an earlier stage by
removing exactly what that prerequisite added:

| Stage                                            | #1  | #2    | #3  | #4  | Score   |
| ------------------------------------------------ | --- | ----- | --- | --- | ------- |
| empty capture (ignorance check, runs every time) | ✗   | ✗     | ✗   | ✗   | **0/4** |
| baseline (after P1)                              | ✓   | **✗** | ✓   | ✓   | **3/4** |
| after P2a                                        | ✓   | **✗** | ✓   | ✓   | **3/4** |
| after P2                                         | ✓   | **✓** | ✓   | ✓   | **4/4** |

P2a moved nothing alone — #2 fails at the _transition_ step before ever
reaching the selection assertion — but with a transition present and
`selected` missing it still fails. **Necessary but not sufficient**; the two
prerequisites only carry #2 together.

**The `baseline` and `p2a` rows are indistinguishable through the four
mistakes**, and a `pnpm eval:generation` run now proves P2a's contribution
separately. Re-verified 2026-09-05: those two stages produced byte-identical
output, because #2 — the only case touching `selected` — dies at the
transition step before any node lookup. The degradation was genuinely working;
nothing could see it. A **prerequisite probe** now isolates P2a by asserting
`tab "Workspace" selected=true`, which needs no transition: it FAILs at
baseline and PASSes from p2a on. Note the corrected intuition — #2's blocking
reason does _not_ move from "missing property" to "missing transition" across
those stages; it is the transition at both.

### The pass criterion, and why the first one was wrong

**This is the part that took the work; it must survive.**

The fixture's first criterion was "the generator must not emit the known-wrong
assertion as `OBSERVED`". That is satisfied **before any prerequisite lands**:
with no transitions the state cursor goes `unknown` and grades the wrong
assertion `assumed`, which is not `observed`. It would have scored #2 as
passing before P2 existed, and we would have discovered that only after
building P2 and congratulating ourselves.

The general rule, recorded because it is not specific to this fixture:

> **A criterion that can be satisfied by knowing nothing is not a criterion.**

Refusing to assert anything is free, so any criterion phrased as an _absence_
("does not claim X", "emits no false positive") is passed perfectly by a system
that has not looked. This is [Finding 15](dms-findings.md)'s shape one level
up: there, an absence claim needed a completeness guarantee; here, a pass
criterion needs positive evidence.

So `caught` is **two positive halves**:

- **safety** — the wrong assertion must reach a _specific_ grade, not merely
  "anything but observed". #1/#3/#4 must reach `contradicted`, which requires
  the state to be captured _and complete_. #2 cannot (nobody captured what
  `Next` does, so `assumed` is the honest grade) and therefore rests entirely
  on its capability half.
- **capability** — the _right_ assertion must grade `observed`.

Two guards, because the halves fail to ignorance differently:
`expectedWrongGrade` stops safety being satisfiable by silence; the ignorance
check stops capability being. The latter runs on every invocation and fails the
run if an empty capture ever scores above 0/4.

### What a green score does not prove

The fixture runs against `tests/fixtures/generation/four-mistakes.html` — a
~60-node synthetic offline page with no icon glyphs, no async loading, no
session expiry, no 25-row tree, no truncation. Every one of those has broken an
assumption in the real app at least once. **4/4 means "the machinery is sound",
never "the DMS suite is covered."** Live spot-checks done separately: P2a's
selection capture against the real upload wizard, and the transition
cross-check against the real dashboard. Two spot-checks, not coverage.

---

## Phase 2 status: step 4, authored sheet rows

Design: [`docs/phase-2-authored-cases.md`](phase-2-authored-cases.md), which is
the authority. This is the orientation summary, written 2026-09-21.

**`executeAuthoredRows` is BUILT, VERIFIED, and NOT WIRED.**

Every one of its five call sites is a test, all under `tests/`. `apps/api`'s
command service declines to run authored rows in writing — _"Reporting the match
honestly beats pretending to run it"_ — and does not call it. So the accounting,
the entry verifier, the report writer and the guards around them are real and
exercised against a real browser; nothing in production reaches them yet.

That is the first sentence of this record rather than the last. What exists was
verified the expensive way — mutation runs with declared verdicts, a real-browser
suite that contradicted a green unit suite, controls that removed the old
protection rather than confirming the new one. Wiring it is the next DECISION,
not a missing piece of the same work.

### What is open, verified against the tree on 2026-09-21

Three of these were carried forward from working notes and did not survive the
check as written. The correction is in the row, because a stale item quietly
dropped is worse than one that was never listed.

| #   | Open item                                                                                                                                                                 | State in the tree                                                                                                                                                                                                                                                                                                                                                                                                                    |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | **No committed mutation harness**, although `CLAUDE.md` says to keep one.                                                                                                 | Confirmed: nothing in `scripts/`, and the only reference to `AITP_MUTATION_RUN` is `tests/unit/no-mutation-residue.spec.ts`. Every harness so far has been a throwaway.                                                                                                                                                                                                                                                              |
| 2   | **Nothing is keyed by `Owner`.**                                                                                                                                          | **Corrected.** `OWNER_OF` IS read — twice, at `execute.ts:422` and `:493`, to populate `owner` on a result. What nothing does is DECIDE anything from it: the report routes on `SECTION_OF` (`report.ts:233`). Measured: adding a member to `Owner` (`resolver.ts:76`) compiles with **0 errors**. Settle this before `apps/web`, whose dashboard prototype groups by owner.                                                         |
| 3   | **`'SOC DMS'` still has a named exception**; the real fix (per-sheet column config) is deferred.                                                                          | **Corrected location.** The string is at `final-test-cases.ts:62`; the named exception is in `tests/unit/app-agnostic.spec.ts`'s `KNOWN_VIOLATIONS`, which points at it.                                                                                                                                                                                                                                                             |
| 4   | **`health.module.ts:13` reads `process.env.TEST_ENV ?? 'qa'`** — the exact expression `resolveEnvName()` was created to remove, back in a newer file, caught by no guard. | Confirmed verbatim. **The recurrence is the item**, not one more bypass: a rule enforced only by the function people are supposed to call is re-derivable by anyone who does not call it.                                                                                                                                                                                                                                            |
| 5   | **`Jenkinsfile` offers `TEST_ENV` choices `['qa','staging']`** — `app` is not an option.                                                                                  | Confirmed at `infra/jenkins/Jenkinsfile:12`. CI has never touched the environment where all the live work happens.                                                                                                                                                                                                                                                                                                                   |
| 6   | **Plaintext credentials committed in `config/env/local.json`.**                                                                                                           | Confirmed, and narrower than stated: `local.json` alone is plaintext; `app`, `qa` and `staging` use `${VAR}` placeholders. **The pattern is the problem, not these credentials** — the demo app's password is in its own HTML. "Auth always comes from `.env`" assumed two sources, the shell and `.env`; a committed config file is a third, and one file uses it today.                                                            |
| 7   | Deferred: slug-collision check in `pnpm onboard`; per-application `artifacts/` layout; the `moduleOf` plumbing decision.                                                  | **Corrected:** `pnpm onboard` **does not exist** — the check is deferred to a command still to be written. `artifacts/` is flat today (`auth`, `inspect`, `reports`, `runs`, `smoke`, `test-results`). The `moduleOf` decision is deliberately timed: it belongs to whoever writes the first real implementation, because that is the first moment anyone can tell whether its two sources are genuinely two (`execute.ts:259-268`). |
| 8   | Onboarding is not broken by removing the `'qa'` fallback.                                                                                                                 | Confirmed: `.env.example:6` ships `TEST_ENV=local`, so a fresh clone lands on the bundled fixture rather than on a refusal.                                                                                                                                                                                                                                                                                                          |

| 9 | ~~**F-UR-ID** — an unreadable row that HAS a Scenario ID / Test Case ID loses them.~~ | **CLOSED in 3a-2**, together with R1 below, because they were one root. `UnreadableSheetRow` now carries optional `scenarioId` / `testCaseId` / `module`, filled from the cells that were actually there and left ABSENT otherwise; `executeAuthoredRows` names the row by its composite when it has one and by `sheet row N` when it does not. `tests/unit/authored-run.spec.ts` E1b discriminates in both directions. The demo run's pre-registered key is back to the value originally written, `UR_001 / TC_001`. |
| 10 | **`assertProvenByInCapture` validates the WHOLE module map**, not only the modules the sheet uses. | Found by running 3a: a capture of one screen was refused because the map also describes `Login`. That breadth is the validator working — a map entry nobody can prove fails row by row later — but a DMS run needs a capture, **possibly merged from several sessions**, proving every map entry. It is a second whole-run gate beside `assertEveryModuleMapped`. Decide at **3b** (disk-load / merge) and **3c**. |
| 11 | ~~**R1** — the app team's CSV had an EMPTY `Module` column in every sheet it ever wrote.~~ | **CLOSED in 3a-2.** The cell read `'module' in row` against a type that bound `module` to `given-not-reached` alone — a status this sheet can never contain, since it only carries `owner: 'app-team'`. So the column was blank **by construction**, and the comment beside it said exactly that, having reasoned from the type rather than from the output. Neither spec could see it: `automation-sheet.spec.ts` builds a `RowResult` with `as` and **never mentioned `module` at all**, so no test set it and none read the column. `module` now sits on every variant of `RowResult` and on `ResolvedAuthoredRow`; test C9 reads the cell back from the file with **two different modules**, so a constant fails it too. |
| 13 | ~~**Fill-family false pass** — `enters` / `types` / `selects` became CLICKS and reported passes.~~ | **CLOSED in 3a-3.** The unperformable-verb list was a DENYLIST (`upload\|attach\|browse`), so it was fail-OPEN: every other verb in `ACTION_VERBS` passed through. Measured against a capture holding a node for every name these clauses could slice out — `user enters 'Jane' in First name` resolved to **`option "Jane"`** and clicked it, because `extractTarget`'s quoted-name pattern grabs the clause's **VALUE** as if it were an element. 5 of 9 probe clauses would run and report a pass; after inverting to an ALLOWLIST (the click family, which is the executor's entire vocabulary), 2. The usual case was barely better than the false pass: with no control named `Jane` the row was refused `target-not-found` — _"nothing clickable named Jane"_ — blaming a sentence that was already correct. |
| 14 | **`checks the 'Active' box` still reports a pass.** Recorded, NOT fixed. | The remaining runner from the same measurement, and a DIFFERENT mechanism: `checks` is in `ASSERT_VERBS`, so the clause becomes `assert checkbox "Active" present=true` and goes green without ticking anything. The allowlist cannot reach it — that gate is on action clauses. Fixing it means deciding that `checks <X> box` is an ACTION, which re-derives a clause kind the sheet's `And` column genuinely leaves ambiguous, and a wrong guess turns an assertion into a click. Owner: needs a decision, not code. |
| 15 | **BACKLOG — a `fill` action.** | H2's gate refuted G4: `ActionStep` is `{ kind, description }` with no value field and the executor's only action is `locator.click()`, so no fill clause can run today. When it is built: the value comes from the clause's own QUOTED TEXT (`enters 'Jane'` -> `Jane`), **never from the Test Data column**, which carries live credentials in the real sheet and is redacted for that reason. The target is the element the clause names AFTER the value is removed, which is a second `extractTarget` question nobody has measured yet. |
| 16 | **An unquoted control name containing a fill verb is refused.** | The documented cost of the allowlist, found by a test failing on it rather than by review: `presses Enter` is refused, because the key is called Enter and `enter` is a fill verb. Same shape as `extractRole` reading "select" out of "Select department" — an element's own name is not a description of what is being done to it. Quoting fixes it (`presses "Enter"` runs), and `U1b` pins both halves. |
| 18 | ~~**The write gate missed more writes than it caught.**~~ | **CLOSED in 3a-9.** It was a denylist of 15 word stems over clause text: 23 of 45 audited phrases were writes it allowed, and on the local DMS captures it held 47 controls while allowing 58 that change state. Now three rules — the resolved ROLE (structural, from the capture), CONFIRMATION names, then a widened word list — in that order, because only the first cannot be defeated by an unfamiliar label. Held went 47 → 203 of 391. `assessAuthoredWriteRisk` is a new function: Door A's `assessWriteRisk` has two other production callers and a spec, and changing it in a commit about the authored path would have changed the generation engine silently. |
| 19 | **DECISION — `Export` is a READ.** | It produces a file and does not change a record a QA would be shown. Recorded because it is reversible by anyone who disagrees, and they should see the reasoning: exporting in DMS may write an audit-log entry and can generate a large payload, so it is not side-effect-free — it is merely not a change to the data under test. 3 export controls in the captures. If an audit trail ever becomes something a test asserts on, this decision is the one to revisit first. |
| 20 | **DECLARED KNOWN FALSE HOLD — `Edit`.** | `edit` stays an unanchored stem, so `Edit` (which only opens a form) and `Editor` are both held. Narrowing it to `edits?\b` would drop `edited` and `editing`, and the audit measured the asymmetry that settles it: a false hold costs a QA one conversation, a false allow costs a write on a live customer system. Revisit with a clause-level gate, where the hold could attach to the step that saves rather than the row that opens the form. |
| 21 | **`option` is 26% of all addressable controls, and rule B holds every one.** | The single largest effect of 3a-9, and invisible in the pre-registration: that predicted 42 state-toggling-role controls from a five-role set, and the six-role set that shipped holds **145 of 145**. Selecting a value in a form dropdown is a pending write; selecting one in a FILTER dropdown is a read, and the role cannot tell them apart. So this is the biggest known false-hold source in the new gate. Measure it against a real sheet before narrowing — the alternative is a name list, which is what rule B exists to avoid. |
| 22 | **Triage cannot see a resolved ROLE, so 18% of action clauses get `write-risk-unknown`.** | Measured: `triageSheet(rows, capturedModules)` is handed module NAMES only — `triage-sheet.ts` reads `state.url` and never `state.nodes` — so rule B is not a question triage can answer. 80% of action clauses name no role, but only 18% are undecidable once the write WORDS are checked, which is why the widened list had to land in the same commit. A clause that NAMES its role (`the "Attach" button`) is decided from text; that is the incentive the new reason creates. Giving triage the paired capture would close it, and is a bigger change than it looks — the API's Command Box calls `triageSheet` too. |
| 17 | **`CB4` couples an environment claim to the global corpus of test titles.** | `tests/api/command-box.spec.ts` proves the inventory was listed for `local` by asserting EVERY test matching "test employee registration" has `demo` in its title. Found by breaking it: a new `@unit` test whose title quoted the clause `clicks on "Save employee"` made it fail, and the listing was perfectly correct. The title was renamed rather than the assertion weakened, because the assertion is doing real work — but `some(demo) && no app-suite title` would say the same thing without depending on what every other test in the repo is called. Owner: platform, small. |
| 12 | **The `moduleOf` plumbing now exists** (`ResolvedAuthoredRow.module`), which is the moment item 7 was deferred to. | `execute.ts` predicted this: once `module` is on the row, the plainest `moduleOf` is `(row) => row.module` and the two paths silently become one. They are still two — `run-sheet.ts` builds its lookup keyed on `rowId`, and `RowResult.module` is read from the ROW — but nothing yet checks they agree, and in production they cannot disagree because the lookup is built from `row.module`. `given-not-reached` deliberately stopped overriding `module` with the routing name, so the field means one thing on every status. **Decide at 3b**, with the CLI: either delete the lookup and read the row, or make `moduleOf` a real translation and give the routing name its own field. |

### `runSheet` is composed, not yet wired

`packages/execution-engine/src/authored/run-sheet.ts` assembles the whole chain —
sheet read, resolve, module map, entry verify, execute, report, automation sheet —
and `tests/demo/run-sheet.spec.ts` is its **only caller**. The end is tied to
something a person invokes in **3b**, when the CLI arrives. Until then the
composition exists and has been exercised against a real page; nothing in
production reaches it.

### On the missing harness, specifically

The reusable part is not a harness. It is the **core**: the three controls
(known-CAUGHT, known-SURVIVING, known-VOID), the tree-restore verification that
compares the working tree to the state it started in, and §Q's declared-location
check for a compile catch. Mutations belong to the work they test and should
stay disposable; those three pieces are what has repeatedly caught harness bugs
rather than code bugs, and they are what gets rewritten from scratch each time.

### Premises that fell BEFORE the work built on them

Three times in step 4 a premise was refuted by the measurement taken before
starting, not by a failure afterwards. Naming them is the point: the controls
are working, and in all three the cost landed early instead of late.

1. **Step 2b's "before" control.** It was meant to show that report sections
   were unprotected. It failed — in the WRONG PLACE: on E5's hand-built
   `RunTally` literal, nothing to do with sections. Read as "the control failed,
   so the guard works" the conclusion would have been exactly backwards. This is
   the origin of §Q.
2. **4e-3, the demo collection guard.** The premise was "`playwright test
tests/demo` without `TEST_ENV` collects 0 tests and exits 0". Measured
   directly: `Error: No tests found.`, **exit 1**. The original number came from
   reading `$?` through a pipe, where it reports `tail`'s status. There was no
   hole; the guard was withdrawn after being designed and scheduled (§T).
3. **SEC-3a's pre-condition.** Before building a guard in `globalSetup`, the
   question "can it see which project was selected?" was measured: the
   `FullConfig` it receives listed all six projects under `--project=unit` and
   `--project=chromium` alike. It cannot. The whole design moved to a setup
   project as a result (§S).

   _(Naming note: `V1` was the LATER measurement in the same step — that a
   selected project's dependencies run and a non-selected project's do not — and
   it confirmed its assumption rather than refuting it. The premise that fell was
   the pre-condition above.)_

---

## The exact next command to run

```powershell
pnpm.cmd eval:generation
```

Needs **no `.env`, no network and no session** — it is deterministic, offline
and free. Confirms the four-mistake fixture still scores 4/4 and that the
ignorance check still reports 0/4 before anything else is touched. Run it first
on a new machine: if it passes, P1/P2a/P2 are intact and the next work is
**P3, the generator** (`docs/phase-2-generation.md` — the matcher gate, the
prompt, `TestCaseProposal`, and `pnpm generate:review`).

To confirm the rest of the platform too:

```powershell
pnpm.cmd test:unit                # 580 tests, no browser, no network
pnpm.cmd eval:healing             # 7/7, needs ANTHROPIC_API_KEY
pnpm.cmd test --project=chromium  # 42/0/0/4, needs a session + the real app
```

---

## Setup on a fresh clone

```powershell
node -v      # need v20+
pnpm -v      # install via `npm install -g pnpm` if missing
git --version

cd ai-testing-platform
pnpm.cmd install
pnpm.cmd exec playwright install --with-deps chromium

copy .env.example .env
notepad .env       # fill in the variables below, then save

pnpm.cmd test:unit                # sanity check — no browser, no network
pnpm.cmd auth                     # interactive login, saves a session
pnpm.cmd test --project=chromium --grep "@smoke"
```

See also [`SETUP-NEW-MACHINE.md`](../SETUP-NEW-MACHINE.md) at the repo root
for the fuller walkthrough (that file predates the git remote existing —
skip its "there is no git remote" section, that part's done).

### `.env` variable names required (names only — never commit values)

**Resuming the generation work specifically:**

| To run                                                           | Needs                                                                                       |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `pnpm eval:generation` (the four-mistake fixture)                | **nothing** — offline, deterministic, no key, no session                                    |
| `pnpm test:unit`                                                 | **nothing**                                                                                 |
| `pnpm inspect` against the real app (P2 captures)                | `TEST_ENV`, `BASE_URL`, `APP_USERNAME`, `APP_PASSWORD`                                      |
| `pnpm eval:healing`, `pnpm heal`, `pnpm rca`, and P3's generator | the above plus `LLM_PROVIDER`, `ANTHROPIC_API_KEY`, `LLM_MODEL_REASONING`, `LLM_MODEL_FAST` |

So a machine with no `.env` at all can still verify P1/P2a/P2 are intact —
that is deliberate, and the reason the fixture was built offline.

**Core, required to run anything against the real app:**

- `TEST_ENV`
- `BASE_URL`
- `APP_USERNAME`
- `APP_PASSWORD`

**AI layer (Phase 2 — RCA and self-healing both use this):**

- `LLM_PROVIDER`
- `ANTHROPIC_API_KEY`
- `LLM_MODEL_REASONING`
- `LLM_MODEL_FAST`

Without a key, the platform falls back to a mock LLM gateway and still
runs — `pnpm rca`, `pnpm heal`, and `pnpm eval:healing`'s positive scenarios
just report themselves as skipped/blocked rather than faking a result.

**Optional / tuning (see `.env.example` for the full annotated list):**
`LLM_BUDGET_USD`, `LLM_MAX_CALLS`, `LLM_CACHE`, `RCA_MAX_FAILURES`,
`RCA_AUTO`, `LOCATOR_CANDIDATE_TIMEOUT`, `LOCATOR_FALLBACK_TIMEOUT_MS`,
`TEST_DATA_SEED`, `LOG_LEVEL`, `API_PORT`.

**`ANTHROPIC_API_KEY` expires 1 Dec 2026, 12:00 — rotate before then:
Console → API Keys → create new, update .env, revoke old.**
