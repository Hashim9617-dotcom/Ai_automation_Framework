# Working conventions for this repo

Start with [`docs/WHERE-WE-ARE.md`](docs/WHERE-WE-ARE.md) — it exists so a
session with no memory of this project can resume without reconstructing
context from git log.

---

## `AGENTS.md` is for KIT USERS, not for this repo

The QA kit ships `AGENTS.md` and `.cursor/rules/qa-kit-lock.mdc` — identical text —
telling any AI assistant that the kit is read-only: help with the user's own config
and with reading `docs/`, never edit framework code, never read `.env`, never try to
make a "KIT MODIFIED" refusal go away.

**Those rules do not apply here, and they say so on their first line:** they are
addressed to a copy that does NOT contain `.aitp-maintainer`. This repo does contain
it (gitignored), which is also what makes the integrity check skip with a visible
banner so ordinary development is possible at all.

Measured rather than assumed: Claude Code reads `CLAUDE.md` as its memory file and
does not read `AGENTS.md`, so nothing in that file reaches this session anyway. It is
noted here because a maintainer who found it and read it as binding would stop being
able to work.

---

## A script must assert its own effect before reporting success

**This rule was earned twice in two sessions, both times by a script that
printed a success message while doing nothing:**

- A string-replacement script reported `wired in` while matching nothing. The
  function it was supposed to call was defined and never called, and all three
  stages of a staged measurement returned an identical score. Caught only
  because identical numbers across stages looked wrong.
- A scan script reported `scan clean` while reading zero files — a `slice(3)`
  that `trim()` had shifted by one character, so every path was mangled.
  Caught only because the mangled path happened to throw `ENOENT`. A path that
  merely _missed_ would have printed `clean` forever.

Both would have been caught by one rule:

> **Any script that edits or scans must assert its own effect before reporting
> success.** A replacement asserts its match count is what it expected. A scan
> asserts it found a non-zero number of files. A splice asserts the anchors it
> found are the ones it meant.

Failing loudly beats a comfortable message. `throw new Error('replaced 0 of an
expected 1')` is worth more than any amount of care taken while writing it.

**This applies to throwaway scripts too — especially those.** A one-off script
in the scratchpad is the one nobody reviews, run once, its output believed
because there is no reason to doubt it. Both near-misses above were throwaways.

### Never write source through a shell — and never type an invisible character's escape

> **Source files — `.ts`, `.mjs`, `.json`, specs — are written with the Edit or
> Write tool, never through a heredoc, `echo`, `sed -i` or `node -e`.** A shell
> is a layer that rewrites text on the way past, silently, and what lands looks
> like ordinary code.

Three times in one session, each caught by something other than review:

| what was written     | what landed                                                 | caught by                                                |
| -------------------- | ----------------------------------------------------------- | -------------------------------------------------------- |
| a `\b` word boundary | **U+0008**, a literal backspace — the regex matched nothing | the failing control, then `invisible-characters.spec.ts` |
| a BOM escape         | an actual **BOM**, in a production file AND its spec        | `invisible-characters.spec.ts`, and lint                 |
| `` `${run.runId}` `` | the substitution vanished, leaving `Run ID: `               | reading the written line back                            |

None was a typo. The text being sent was correct every time and the file that
arrived was wrong, which is what makes this a rule rather than something to be
careful about: **the mistake is invisible at the moment it is made**, and the
author has moved on by the time anything says so.

#### The shell is not the only layer, which this section learned about itself

The paragraph above was first written blaming the shell alone. Writing it put a
**fourth** instance into this very file: the BOM row was typed as an escape, went
through the **Edit tool with no shell anywhere**, and landed as a real BOM on
line 49. `invisible-characters.spec.ts` failed on `CLAUDE.md` itself.

So the narrower rule is the true one, and it is not about shells:

> **Never put a raw escape for an invisible character into text you are writing.
> Name it — `U+FEFF`, `U+0008` — and build it from char codes if code needs the
> value.** Any writing path may resolve the escape, and every such character is
> by definition impossible to see in the result.

The shell rule still stands on its own three instances. This one sits above it,
because it is the rule that would have prevented all four.

### One-shot scripts live in `scratch/`

Mutation harnesses, probes and measurement throwaways belong in `/scratch/`,
which is gitignored. They accumulated at the repo root with leading dots instead
— five in one session — and every one was removed by remembering to, which works
until the once it does not.

---

## A test suite that passes first time has not yet been checked

Rule 4 in [`docs/phase-2-generation.md`](docs/phase-2-generation.md) says a
test's expectations must come from an external source of truth, never from
reading the implementation — because the process that wrote the bug writes the
test and asserts what the code _does_ rather than what is _correct_.

Stating that rule does not make you obey it. **The verification is mutation
testing:** break each rule in the implementation deliberately, and confirm a
test fails for each break. A suite that passes both the correct implementation
and a broken one is not testing what it claims to test — it is rule 3
("a stage that measures nothing") wearing a different hat.

Done for `checkGrounding()` on 2026-09-05: six mutations, one per design rule,
all caught (state isolation by 4 tests, unrecorded-property silence by 2). The
throwaway mutation script asserted its own effect at three points — the anchor
matched exactly once, the file actually changed, and the original was restored
byte-for-byte afterwards.

### The hardest mutation is usually the most important one

State isolation — the most important safety property in the generation design —
was nearly skipped in that pass, because breaking it needed a structural
rewrite of the lookup rather than a one-line flip like the others. That is not
a coincidence and it will recur:

> **A property that is hard to break is one that is deeply woven into the
> implementation — which is exactly the property you most need to confirm is
> load-bearing rather than incidental.**

The ease of writing a mutation is a measure of how superficial the property is,
so ranking mutations by convenience tests the design in precisely the wrong
order. When one mutation is awkward and the rest are easy, do the awkward one
first. It caught four tests where the easy ones caught one apiece.

### The mutation harness is subject to its own rule

**A mutation run needs two controls before its number means anything.** Learned
on 2026-09-07: three mutations were reported SURVIVED because the harness's
`tsc` parser filtered on lines containing `error TS`, and TypeScript puts the
missing property name on the _continuation_ line. The mutations had been caught;
the instrument was broken.

That direction is the lucky one. A false survivor is loud — it demands
investigation, which is how it was found. **The inverse is silent:** a matcher
that fails to match, a renamed test, a dropped parse can just as easily report
CAUGHT when nothing caught anything, and

> **a harness that reports everything CAUGHT looks perfect.**

That is rule 2 again — a criterion satisfied by knowing nothing — pointed at the
tool doing the measuring. So every run proves itself first, both ways, the way
the invisible-character scan proves 2/2 planted hits before reporting clean:

- a **known-CAUGHT** control (a mutation that must be detected); if it is not,
  detection is broken and every CAUGHT in the run is meaningless;
- a **known-SURVIVING** control (a comment, or another genuinely cosmetic
  change); if it is reported caught, the harness is flagging noise, so every
  CAUGHT could be noise rather than the mutation.

If either control comes out wrong the run is **void and reports nothing**. A
number from an unverified instrument is worse than no number, because it gets
believed.

#### Three outcomes, not two: "did not compile" is not "was caught"

The controls run once at the start. They prove the harness _can_ detect and
does not _always_ claim detection — they say nothing about a per-mutation
verdict reached for the wrong reason, and a mutation that never compiled is
exactly that. So each mutation declares what should catch it:

| Verdict                       | Meaning                                                                                                                 |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| **caught by a test**          | it compiled, and a named test failed. Report which.                                                                     |
| **caught by the type system** | declared per mutation, for one whose whole point is that it CANNOT BE EXPRESSED.                                        |
| **void**                      | it did not compile and was not declared structural. Not a pass — the mutation needs rewriting before it means anything. |

> **A compile control declares, in advance, the file and symbol it must fail on.
> A type error anywhere else is VOID, not caught** (`docs/phase-2-generation.md`
> §Q).

> **A check must assert that it received INPUT — not that it succeeded, that it
> had a subject.** A check that ran on nothing reports success, and that is a
> different rule from asserting your own effect: the effect rule asks whether
> what you did landed, this one asks whether there was anything to do it to
> (§T).

> **A claim that safety moved from A to B is tested by DELETING A.** Confirming
> that B works is a fact about B; B working is compatible with A still carrying
> the weight (§V).

> **A detector needs a case it CATCHES and a case it stays silent about**, and
> the silent one is the case the assertion is written against (§W).

> **Before acting on a red result, state WHY it is red** and check the reason is
> the property under test. A test that goes green because its expectation moved
> has been silenced, not satisfied (§X).

> **When gates are ordered, a test of the LATER one must show the earlier one was
> passed rather than skipped** — otherwise two causes share the verdict (§Y).

> **Ask a mechanism for its verdict.** Counting, indexing or substring-matching
> its output asks a question the output cannot always express, and the case it
> cannot express is the one the check exists for (§Z).

> **A search that reports "nothing else uses this" must include an input it is
> KNOWN to find** — otherwise "no matches" and "no matches in the subset my
> pattern covers" are the same output (§AA).

> **Re-take a measurement before quoting it**, especially one something outside
> this session can change: a working tree, a remote, an environment variable
> (§AB).

> **A capability list is an ALLOWLIST of what the mechanism can do, never a
> denylist of what it cannot** — a denylist is fail-open. And **ambiguity
> resolves toward REFUSAL, never toward the reading that can pass** (§AC).

> **A test fixture is TYPED, not cast.** The instrument must be required to
> supply every field the code under test reads; the field a cast lets you forget
> is the one no test will ever mention (§AD).

> **A hand-written list beside a derived set is acceptable only when the worst a
> missing entry can do is degrade a MESSAGE.** If it can change a verdict, open a
> gate or drop a row, it must be derived (§AE).

> **A pre-registered `EXPECTED` entry changes only by stop, report, approval and
> a visible record — never because a run said something else** (§AF).

> **Whatever you tell a human to write, WRITE IT AND RUN IT FIRST.** A remedy in
> a refusal message is a claim about behaviour; the one that was wrong here was
> the one nobody ran, and it looked more correct than the clause it replaced
> (§AG).

> **A metric whose GROUND TRUTH shares the rule's intuition is circular** — it
> scores their agreement, not the rule, and it is highest for whichever candidate
> its author wrote last. Report the named cases closed, never "0 missed". The
> circularity hides in a role set as easily as in a word list (§AH).

> **Blast radius has TWO directions: INBOUND (who reads this) and OUTBOUND (what
> this itself depends on). Write both lists before changing anything.** Three turns
> running, the inbound list was complete and correct and the break came from
> outbound — a message's wording, a fixture's chosen name, a moved file's own
> imports. A log line, an error string and a printed path are interfaces nobody
> declared (§AI).

> **A guard that READS the environment is testing the machine it runs on, until it
> SUPPLIES that environment itself.** Four in two days, each green here and red on a
> clean checkout; two were written an hour after the first two were fixed. Ask it at
> authoring time: _with every `.env` on this machine deleted, what would this
> assertion be comparing?_ An exception or `undefined` is the answer that means the
> machine was the subject (§AJ).

> **A reader verified only against your own WRITER inherits the writer's
> assumptions.** 600 tests passed over an xlsx parser that mis-read the real
> workbook for three weeks: the writer emitted nothing for an empty cell, so no
> fixture ever held the self-closing `<c/>` the reader mis-parsed — and ten of 22
> columns were attributed to the wrong header. Verify against an INDEPENDENT parser
> on a REAL artifact, place every value by its own identifier rather than by order,
> and remember that a headline number assumes the reader that produced it (§AK).

**Measured here, because the failure mode is not the obvious guess:** Playwright
transpiles without typechecking, so a _type_ error in a mutation is invisible
and 203 tests still pass; a _syntax_ error aborts Babel before any test runs,
leaving an empty failure list. Both read as SURVIVED, which sends someone
hunting for a missing test that is not missing. The false-CAUGHT direction shows
up on the structural side, where any `tsc` error merely _containing_ the expected
string counts.

**This found a live one on 2026-09-07.** The `writeRisk: always hold` mutation —
reported CAUGHT, and cited as the verification that the classifier was tested —
inserted an early `return` that made the loop below unreachable, so TypeScript
stopped narrowing the discriminated union and the file did not compile. It ran
anyway under transpile-only and the right test did fail, so the _conclusion_ was
correct; but it was reached from code `tsc` rejects, and nothing could tell that
apart from a genuine catch. Rewritten to widen the word list instead, which is
the same mutation expressed so it compiles.

Add a **third control** alongside the other two: a deliberately non-compiling
behavioural mutation that must be reported VOID. Otherwise the void path itself
can be silently broken, and malformed patches go back to being counted.

Two harness bugs were caught by these controls rather than by inspection, which
is the argument for having them: the `tsc` parser dropped continuation lines, and
`expect.every()` over an empty array is vacuously true, so a mutation declared
_expected to survive_ read as caught.

#### A fourth control, because the subject's own output can contain the verdict

On 2026-12-02 a harness read its verdict with `/(\d+) failed/` over the runner's
whole output, and reported a CAUGHT mutation as SURVIVED. The code under test was
an email renderer, so the failure diff printed a **rendered email body** —
`PASSED — 1/1 passed, 0 failed, 0 flaky` — and the regex found that `0 failed`
before any real count.

**None of the three controls could have caught it.** C-CAUGHT's diff happened to
put a genuine count first; C-SURVIVE's output contains no body at all; the void
path was fine. The bug was found only because one mutation's output happened to
embed the words in the unlucky order, and the direction was the silent one: a
parse that cannot see a failure hands back a number that gets believed.

> **When the code under test PRODUCES text, its output can appear inside the
> runner's output, so the runner's verdict must be asked for rather than
> matched** (§Z): take the EXIT CODE as the verdict, and read counts only from
> summary lines anchored at the start of a line.

The fourth control is a mutation whose failure output is KNOWN to embed counts of
its own. If it ever reads as SURVIVED, the run is void — which is the only form
of this check that does not depend on somebody being lucky again.

**And keep one harness, current and correctly named.** A stale second copy left
beside it will eventually be run by someone, against source it no longer
matches, and hand them a verdict that means nothing.

### Behavioural mutations change behaviour, not control flow

**Three mutations in one week came back VOID for the same authoring mistake:**
an early `return` inserted at the top of a function makes the code below
unreachable, TypeScript stops narrowing there, the file does not compile, and
the verdict is void. Every one was wasted effort on a known pattern.

- `writeRisk: always hold` — `return 'creates-data';` before a loop over a
  discriminated union; `step.description` and `step.role` both stopped
  narrowing.
- `resolve an ambiguous step to the first match` — `if (false) {` around a
  block ending in `continue`.
- `treat an action on nothing as an app finding` — the same.

> **A behavioural mutation must change BEHAVIOUR without changing CONTROL
> FLOW.** Widen a list, flip a boolean, alter a constant, swap a comparison
> (`> 1` becomes `> 999`, `=== 0` becomes `< 0`). Never insert an early return,
> and never wrap a block in `if (false)`.

Two corollaries:

- **Never delete a field to test coverage.** That tests the serialiser's
  tolerance of a missing field, not the property you meant — the K4 pass hit
  this and had to be rewritten to MUTATE each field instead.
- **A control is a mutation too**, and gets the same rule. A known-CAUGHT
  control written as `[].push(...)` infers `never[]` and does not compile; the
  void gate duly reported it, which is the harness catching a bad control.

#### An OVER-refusing mutation can abort the suite, and that reads as CAUGHT

A guard mutated to refuse too much is not symmetric with one mutated to permit
too much, because `pruneDirectories` runs in `globalSetup`. Inverting its
sequence comparison made it throw on `artifacts/runs`, so Playwright aborted
before a single test executed: non-zero exit, no test names, verdict CAUGHT —
with nothing caught.

> **Prefer the OVER-PERMISSIVE direction when mutating a guard that runs during
> setup.** A guard that lets something through leaves the suite running, so the
> tests get a chance to disagree with it. One that refuses everything takes the
> instrument down with it.

Caught only by the per-mutation declaration (`expectFailing`), which is the check
that separates "a named test failed" from "the exit code was non-zero" — the
distinction the three-outcome table exists for, arriving here as a fourth way to
reach a verdict for the wrong reason.

### A discriminating property needs a discriminating fixture

> **A test of a DISCRIMINATING property is only real if its fixture would
> produce a different result under the wrong behaviour.**

**State the counterfactual AT AUTHORING TIME, in the test.** Discovering it when
a mutation survives is discovering it too late — the test has already been read,
reviewed and trusted by then.

> **Every test that proves a property carries a one-line `// wrong:` comment
> saying what THIS fixture would produce under the WRONG behaviour** — written
> when the test is written, not when a mutation survives.
>
> **If you cannot write that sentence, the fixture is wrong.** That is what
> makes the rule cheap: the sentence is not documentation, it is the check.
> Being unable to finish it is the finding.

Enforced by `tests/unit/counterfactual.spec.ts`, whose file list is the honest
record of which suites have been through this — extending that list is a
visible act, not a silent assumption.

#### Two species, and they need different fixes

The distinction matters because reaching for the wrong fix wastes the
discovery:

| Species                                         | Symptom                                                                      | Fix                                                                                         |
| ----------------------------------------------- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| **The fixture cannot discriminate**             | the test runs the right code with data that gives the same answer either way | **the input is too weak — change the input**                                                |
| **The guard sits where nothing can trigger it** | no input can reach the failing case at all                                   | **the input cannot help — extract the guard somewhere a test can hand it the failing case** |

The second is the nastier one because it looks identical from outside: the guard
is there, it is correct, it runs on every call, and **it would read as working
forever.**

Both species, found on 2026-09-08 in one mutation pass over the report writer:

- _First species_ — E1 built its fixture from only PASSING rows, but the passed
  list prints `rowId` directly while every other section goes through a shared
  heading. The fixture never reached the code under test. Fixed by adding a
  failing row.
- _Second species_ — E6's missing-row check and its read-from-disk both lived
  inside `writeAuthoredReport`, and **no input can make the renderer omit a
  row**, so nothing could ever make either fire. No fixture would have helped.
  Fixed by extracting `verifyReportOnDisk()`, which a test can hand a file with
  a row deleted.

The four, because the mechanism differs each time and only the shape repeats:

| #   | Property                                         | Why the fixture could not tell                                                                                             | Fix                                                                                                         |
| --- | ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| 1   | gate ranks matches best-first                    | every score was tied, and a reversed list of ties equals its own sort                                                      | give the candidates different scores                                                                        |
| 2   | a transition's `verdict` is in the digest        | compared a capture with NO transitions against one with a `suspect` transition, so they still differed on `from>to:action` | compare `consistent` against `suspect`, alike in all else                                                   |
| 3   | a collapsed group's `examples` are in the digest | same shape, against a capture with no collapsed groups                                                                     | vary only `examples`                                                                                        |
| 4   | `parseCsv` strips the BOM                        | asserted through `readSheet`, which trims every header — and `String.trim()` already removes U+FEFF                        | assert on `parseCsv` directly, at the observation point where the strip is the only thing that could matter |

#3 and #4 differ in an instructive way. In #2 and #3 the **baseline** was wrong.
In #4 the fixture and baseline were both fine and a **downstream transformation
masked the difference** — so the counterfactual has to be stated about the
OBSERVATION POINT, not only about the input. _"What would this expression
evaluate to if the code were wrong?"_ is the question, and it must be asked
where the assertion actually looks.

This is _not_ rule 4, and the difference matters. Rule 4 is asserting the wrong
thing. This is asserting exactly the right thing about data that cannot tell
the difference — so no implementation, correct or broken, could ever fail it.

Found on 2026-09-05 in the generation gate. The assertion was right:

```ts
expect(scores).toEqual([...scores].sort((a, b) => b - a)); // best-first
```

The fixture was not. Every match scored the same, and a reversed list of tied
scores still equals its own sort. Reversing the ordering in the implementation
broke nothing. The test passed, read sensibly, and proved nothing — invisible
to review, caught only by the mutation surviving.

**Ordering, precedence, selection, tie-breaking and ranking are all this
shape**, and so is anything that bounds, filters or prioritises. For each,
ask the fixture question directly: _would this data give a different answer if
the behaviour were wrong?_ If every element is identical, every score tied, or
every candidate equally eligible, the answer is no and the test is decorative.

The same idea runs through the design docs, where it was learned three separate
times (see "Three rules this project keeps re-deriving the expensive way" in
[`docs/phase-2-generation.md`](docs/phase-2-generation.md)): you cannot
conclude anything from a system that hasn't looked, a test that cannot fail, or
a stage that measures nothing. A script reporting success without checking its
own effect is the same error in miniature.

---

## Other standing conventions

- **`ALLOW_WRITES` is never set.** Three `@write` tests create real records in
  a live customer system and stay skipped. Don't set it without deciding that
  on purpose.
- **Prove a push landed** with `git log origin/master -1 --oneline` and
  `git status -sb`. A `git push` exit code is not proof.
- **Invisible characters are guarded by a test, not by remembering to scan.**
  `tests/unit/invisible-characters.spec.ts` runs on every unit run over every
  tracked source file. Deliberate instances live in its allow-list with the
  reason they must stay; anything else fails.

  It replaced a hand-run script on 2026-09-08, after a literal **U+FEFF** got
  into `packages/shared/src/authored/sheet.ts` — written by the very code that
  strips a BOM. **The file was in scope and the scan did run afterwards**, so
  neither scope nor ordering was at fault: the detector's set was NUL plus the
  PUA range, and U+FEFF is in neither. Its planted-hit control reported a
  confident 2/2, because _a control can only validate the classes someone
  thought to plant_.

  > **A detector built from a list of bad characters is bounded by the
  > imagination of whoever wrote the list.** Use the structural definition
  > instead: Unicode categories `Cf`, `Co`, `Cs` and `Cc` (less tab, newline,
  > carriage return) are what "invisible character" means, and they cover the
  > BOM, the soft hyphen, the bidi overrides and the zero-width joiners without
  > anyone naming them.

  Same lesson as the app-agnostic audit, where a keyword list was answered by
  deleting `tests/app/` and rebuilding: when a check depends on a list you
  wrote, find the structural version of the question.

  **But that experiment answered a narrower question than it was read as
  answering**, which is worth carrying: deleting a directory and rebuilding
  looks at what code DEPENDS ON, never at what it CONTAINS. Two instances have
  survived it — `dataFactory.employee()` and `'SOC DMS'` in
  `final-test-cases.ts` — both for the same reason, that nothing references
  them. The slug guard added on 2026-09-19 reads content, but only for declared
  application slugs; domain vocabulary is still a hand-written list.
  See `docs/phase-2-generation.md`, "Is the platform actually app-agnostic?".

- **Captures and traces are gitignored and stay that way.** They contain live
  session tokens and real customer data. See `docs/WHERE-WE-ARE.md`.

### A scan over `git ls-files` cannot see the work being reviewed

> **A guard whose subject is the INDEX passes at exactly the moment it is needed.**
> Use `--cached --others --exclude-standard`, so a file being written right now is
> in scope.

Three reds in one session, 2026-12-02, each looking like a different bug:
`artifact-deletion-sites.spec.ts` was green over six doc comments it would have
flagged — because the package holding them was still untracked — and then called
its own new deletion site a stale allowlist entry. The review happens before the
commit, so the one tree a guard must see is the dirty one.

`invisible-characters.spec.ts` already had a test named "the ENUMERATION reaches
untracked files"; the lesson was learned once and not written down where the next
scan would find it.

### Fail-closed for a SEARCH is fail-open for a PROHIBITION

`stripComments` drops text it cannot classify, and its doc reasons — correctly —
that losing text "can only lose a match, never invent one", so a scan may miss a
finding but cannot manufacture a false one. True for both its callers, which hunt
FOR something.

Reused in a scan that asserts something is ABSENT, that same property inverts. On
`flaky-evidence-e2e.spec.ts` a `/*` sequence inside a string swallowed a region
and both real `rmSync` calls vanished — a deletion site silently permitted.

> **Ask which direction a helper's imprecision runs IN YOUR CALLER.** A dropped
> match is a missing finding when you are searching and a granted exception when
> you are prohibiting. The helper did not change; the question did.

Caught by the inverse test — "every allowlist entry still matches a real site" —
and only by that, because **a prohibition cannot notice what it stopped seeing.**
Every freeze-the-set guard needs that second test, and the fix was the structural
version of the question: a TypeScript parse, where a comment is not a
`CallExpression` and neither is a string literal.

### A rule that refuses everything is as empty as one that accepts everything

Rule 2 says a criterion satisfied by knowing nothing is not a criterion. It is
usually met as a rule that accepts too much. **On 2026-09-09 it arrived
reversed**, and the reversed form is harder to see:

> **A rule that refuses everything can also be satisfied without knowing
> anything about the page.** It just fails safe while doing it, so nothing ever
> draws attention to it.

The resolver refused a target matching more than one node — a good rule. But a
flattened accessibility tree lists every visible label TWICE, the control and
the text on its face, so the count was almost always two and almost everything
was refused. On the bundled demo app that was **every addressable control
without exception: 0 of 28 names could produce a runnable row.**

A refusing rule looks safe in review precisely because nothing wrong gets
through. Ask of any refusal the same question rule 2 asks of any acceptance:
**what input would come out the other way?** If the honest answer is "almost
none", the rule is measuring nothing.

The fix was not to relax the refusal — that puts guessing back. It was to stop
miscounting: use the role the human already wrote, collapse a control and its
own text into one control, and only then count.

### A rule is not known to be correct until a SECOND target has seen it

The collision above was in the DMS numbers all along — 11 ambiguous clauses,
small enough to read as noise. It became undeniable only when the demo app was
substituted for DMS during an outage, where it accounted for 43% of all names.

> **A single application cannot distinguish "this rule is right" from "this rule
> happens to fit this app."** Same shape as a stub that cannot falsify itself,
> and a fixture that cannot discriminate.

This is the standing argument for capturing a **second real application** before
any evaluation whose conclusions depend on the rules being right. Here it paid
out by accident, at the cost of one forced substitution. After an eval it would
have cost every conclusion that eval produced.

**And measure the change on both targets, before and after.** The same pass
found a bug review had missed — `extractRole` reading a role word out of the
target's own NAME — only because one name regressed from resolving to matching
nothing. It also showed the fix barely moves the DMS number, because ambiguity
was never DMS's binding constraint. Both halves get reported: _the fix is right
AND this application's problem is elsewhere._ Saying only the first would be the
more comfortable half of a true statement.

### Check the denominator before concluding from a ratio

"96.5% of clauses match nothing in the capture" was reported on 2026-09-09 as
evidence that the resolver could not resolve. It was measuring something else:
every clause had been matched against the DASHBOARD capture, while the sheet
spans seventeen modules and its first column says which one each row belongs to.
A File Explorer row cannot match a dashboard capture however good the resolver
is.

Re-paired per module the figure fell to 86% and unique resolutions doubled —
and, far more usefully, it exposed the thing the bad denominator had hidden:
**nine modules, 45% of the sheet, have no capture at all.** That is the largest
actionable item on the path and it was invisible while everything was being
compared against one page.

> **A ratio is a claim about its denominator as much as its numerator.** Before
> reporting one, ask what population it is over and whether every member of that
> population could in principle have come out the other way. If some could not,
> the ratio is measuring the pairing, not the thing.

The failure direction is the dangerous one: **the broken denominator made the
result look WORSE, and an alarming number gets repeated.** A flattering one
invites scrutiny; a damning one gets believed and acted on.

Related, same pass: **succeeding is not the same as being right.** `extractTarget`
"parsed" 83% of Then clauses, which read as health until the extractions were
looked at — 22% were sentences longer than four words, and others were `"system"`
and `"ui"`. A permissive parser inflates its own success rate, so measure what it
PRODUCED, not how often it returned something.

### An element's own name is not a description of it

`extractRole` read the word "select" out of `"Select department"` — an option's
own name — and concluded the QA had named a combobox. The clause said nothing
about a role; the target did.

> **When reading an attribute out of a sentence, exclude the quoted name from
> the scan.** The moment a real application has a button called "Link", a field
> called "Field" or a menu item called "Select", a name and a description of a
> kind become indistinguishable.

Found by measuring the change, not by reviewing it: one name regressed from
resolving to matching nothing. No amount of reading the diff would have shown it.

### A permissive parser inflates its own success rate

`extractTarget` "parsed" 83% of Then clauses, which read as health until the
extractions were looked at: 22% were sentences longer than four words, and
others were `"system"` and `"ui"`. Gating it on what an accessible name actually
looks like — thresholds measured from real captures, not chosen — moved that
column from 17% failing to 31%.

> **Measure what a parser PRODUCED, not how often it returned something.** A
> lenient parser is indistinguishable from a good one by success rate alone.

And the failure is worse than a missed extraction: a confident wrong result
travels downstream and fails somewhere it cannot be classified, so the honest
diagnosis never happens at the point where it was still cheap.

### Decide MEANING before checking resolvability

A sheet-triage pass first asked "does this clause resolve to an element?" and
then "what is it saying?". That order put the automation ceiling at 46.4%. The
right order put it at **29.8%**.

The cause: `extractTarget` slices `"record"` out of _"the record should be
created successfully"_ and `"ui"` out of _"the ui should show a colour change"_.
Both look like element names. Neither is one.

> **When a cheap syntactic test and an expensive semantic one disagree, run the
> semantic one first.** Otherwise the syntactic test silently decides the
> classification, and it decides it in the flattering direction.

### Some rows are not automatable, and saying which IS the deliverable

A QA sheet written for humans legitimately contains things only a human can
check. _"the ui should show a colour change proper response and animations"_ is
not automatable by anyone and never will be. Measured on the real sheet: **29.8%
of rows have nothing structural in the way.**

> **The report's value is not only the rows it runs. It is telling the QA, row by
> row and with a reason, which rows can never be automated and why.**

Three reasons, three different actions, three different people — no capture for
the module (someone captures the screen), describes an outcome not an element
(buildable, our work), too vague to verify (the row needs rewriting, QA work).
Kept apart for the same reason `failed` and `refused` are: merged, the list is
useless to all three because nobody can act on it.

**And a headline number belongs where it stays current.** The ceiling is
recomputed from the sheet on every run and rendered into the report. A number
that lives in a summary someone wrote once goes stale in silence.

### A downstream mechanism must not decide what an upstream one already knows

**Seen twice now, in different clothes**, which is why it is written as a rule
rather than a note on either instance:

|                    | what was asked                         | why it could not answer                                                                                                                                      |
| ------------------ | -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Clause kind**    | should the MODEL classify this clause? | the QA already wrote `Given`/`When`/`Then` in a column. Any tie-break makes the model the authority over the person who wrote the sheet.                     |
| **Clause meaning** | does `extractTarget` find a name here? | it slices `"record"` out of _"the record should be created successfully"_. It is a string matcher; it cannot know that "record" is the object of an outcome. |

> **When an upstream source already knows something, or a downstream mechanism
> is not qualified to judge it, the downstream mechanism does not get a vote.**

The two failure modes are worth naming separately because they feel different in
the moment:

- **The upstream source already knows.** Deciding again downstream creates a
  disagreement, and _every rule for settling it takes authority away from the
  source_. The answer is not a better tie-break; it is not holding the election.
- **The downstream mechanism cannot know.** It will still ANSWER — that is the
  trap. `extractTarget` returns a plausible-looking string with no way to signal
  "I have no idea", and its confidence is read as information. The answer is to
  ask the question that IS answerable first, and only then let the mechanism run.

Both are cheap to get right and expensive to find later: the second one put the
automation ceiling at 46.4% when it is 29.8%, in the flattering direction, and it
was invisible until the outputs were read one by one.

**The tell:** ask what a mechanism would return for input it has no business
judging. If the answer is "something that looks fine", it is being asked the
wrong question — and asking it earlier in the pipeline will not help.

### Weld a headline number to the assumption it was measured under

`29.8%` is the automation ceiling of one QA sheet — measured with **8 of 17
modules captured**, where "no capture for this module" is itself one of the
exclusion reasons. It is not the ceiling of the approach; it is the ceiling of
today's capture coverage. With every module captured the same rules give
**48.5%**.

> **Both of those numbers were measured on the MISALIGNED READER (pre-4d), and
> neither was ever a fact about the sheet.** `readSheetGrid` mis-placed values
> whenever a row held a self-closing empty cell, so the clause columns were read
> out of the wrong headers. Re-measured on 2026-10-05 with the parser fixed and
> 10 of 17 modules captured: **5.7% today, 7.4% with every module**. The clause
> count is identical (1922) either way, which is exactly why it went unnoticed —
> a shift between four similarly-filled columns moves the text and no total.
>
> The rule this section states is unaffected and the example is kept, because the
> way the number was qualified is the point. What the episode adds is a second
> qualifier nobody had thought to attach: **a headline number also assumes the
> READER that produced it** (§AK in `docs/phase-2-generation.md`).

An alarming number is the dangerous kind to leave unqualified: it gets repeated,
where a flattering one would have invited scrutiny. So both are computed, both
are rendered, and each carries the coverage it assumed.

> **If a number will be quoted, the qualifier belongs AT THE POINT OF
> MEASUREMENT — in the same struct, the same row of the same table — not in the
> prose around it.** Prose does not survive being copied into a slide.

And a pair of numbers is a prediction: today's figure should move towards the
second as the assumption is removed. **Re-measuring after it is removed is the
falsifier.** If it moves as predicted the diagnosis holds; if it barely moves,
the real constraint is somewhere nobody has looked — which is worth more than
being right.

### A mock is a claim about a system you have never called

The generation engine ran for weeks on mock and counting gateways written by the
same author as the code. The first real API call, on 2026-09-09, found **five
differences**, four of them places tests had been asserting fiction:

- `completeJson` appends a schema message the mock never records — so every
  prompt-content assertion was measuring a string the provider never saw;
- the real model fences its JSON and the real gateway strips it; the mock throws
  on the same payload, so the strip was never exercised;
- `provider`/`model`/`costUsd` are placeholders in the mock, and one of them is
  written into a proposal's provenance;
- the mock has **no cache**, so a cache test written against it passes with the
  cache removed;
- the model returns a top-level field the engine never reads.

> **Until it has been called for real, a mock encodes what you BELIEVE the
> system does.** Both can be wrong together, and the suite cannot tell you —
> for the same reason a stub cannot falsify itself and a single application
> cannot validate a rule.

**The fix is not to distrust mocks. It is to pin the differences.** A local HTTP
server exercises the real client class — request body, retries, parsing, error
paths — at zero cost and no provider, and fails when the two drift apart. That
suite is worth more than the smoke that found the divergences, because it runs
every time.

**And a smoke must assert its own premise.** The first run bounded its capture
to zero states, so the model was asked about an empty page and answered "I have
no data". Reported as-is that is a finding about the engine; it was a fact about
the command. Any script that sets up an input before measuring must check the
input arrived — the same rule as asserting a script's own effect, applied to
what goes IN rather than what comes out.

**A cost estimate is a measurement too.** The smoke was estimated at $0.08 and
cost $0.027 — 3x high. An unchecked over-estimate buys budget nobody needed; the
same arithmetic in the other direction trips the budget guard mid-run and
presents as a failure of the thing being measured.

### Two concepts must not share an identifier

`TestCaseProposal.openQuestions` held questions the platform DERIVED from
grades. The model also returns questions, and the prompt asks for them under the
same name. The engine never read the model's, so every reader who saw
`openQuestions` populated assumed they were there — for weeks.

> **A shared name does not merely confuse; it HIDES.** A field that is present
> and populated cannot be noticed as the wrong one, so the missing thing is
> invisible for exactly as long as the name is plausible.

Renamed to `ungroundedAssertions` (we asked; the evidence does not settle it)
and `modelQuestions` (the model declined to assert and asked instead). Name a
thing for what it is, not for what a reader might want it to be.

**And the substance, worth keeping separately:** a question the model asked is
worth more than the low-confidence guess it declined to make. A guess must be
checked before it can be trusted; a question is already the check. Discarding
them and reporting "0 proposals" told a reader the model had said nothing when
it had explained precisely what it could not determine.

### When a test's instrument implements the behaviour under test, the test measures the instrument

`L1: two generate calls at the same key invoke the gateway exactly once` reads as
proof that the platform's cache works. `CountingGateway` — defined in the test
file — carries its own cache, so L1 stays green with the platform cache deleted
entirely.

Settled by mutation rather than argument: making `HttpLlmGateway`'s cache always
miss failed two tests (`L4`, which primes a real gateway, and `G5`, which counts
HTTP bodies) and left L1 green.

> **Before trusting a test, ask what would fail if the production path were
> deleted.** If the answer is "nothing, because the stand-in does it too", the
> test is describing the stand-in.

The fix was not to delete L1 — it proves something real, that the engine emits a
stable cache key — but to say in the file which half of the claim it covers and
where the other half lives. **Two tests that compose to a property are fine; one
test that appears to state the whole property alone is not.**

### A path exercised only by the test named after it is barely tested

The gateway's markdown-fence strip had exactly one test: the one about fences.
Every other fidelity test replied with bare JSON, which the real model never
sends. So the strip was one refactor away from untested, and deleting it failed
a single test whose name made the failure look narrow.

Now every server in that suite replies fenced, because that is what the real
model does. Deleting the strip fails **five** tests, four about something else.

> **Make the realistic case the DEFAULT in fixtures, not a special case.** A
> fixture that is tidier than production quietly narrows every test built on it.

### The void gate catches conclusions, not just mutations

On 2026-09-10 a mutation proving "the platform's cache suppresses the second
dispatch" was written as `const cached = undefined;`. It ran under Playwright's
transpile-only pipeline, two tests failed, and the finding was written up.

`tsc` rejects that line. The verdict was **VOID**, and the write-up had therefore
been derived from code that does not compile — a conclusion reached the way the
`writeRisk: always hold` mutation reached its conclusion in 2026-09-07, correct
by luck. Re-expressed so it compiles (`this.cache.get(key + '-never')` — same
type, a key that can never match) the result was identical, so the finding
stood. It might not have.

> **A void mutation does not merely need rewriting — anything already concluded
> from it needs re-deriving.** The verdict is about the evidence, not the patch,
> and a report written from void evidence reads exactly like one written from
> sound evidence.

The lesson is the ORDER: run the harness before writing the finding up, not
after. A mutation run is cheap; a paragraph that has to be retracted is not.

### A multi-line prompt rule needs a mutation that removes the load-bearing line

`A3a` — "mark the node without saying what it means" — SURVIVED, because the
prompt rule spans three array entries and the mutation replaced the first while
the test asserts on the prohibition in the second.

> **When a rule is assembled from several lines, a mutation on any one of them
> tests only that line.** Target the clause the test actually reads, or the
> mutation is a claim about formatting.

Same shape as a fixture that cannot discriminate, arriving in the mutation rather
than the fixture: the patch was real, the property was real, and the two did not
meet.

### A hash cannot explain itself

An approval attaches to `assertionId`, which is a hash of the whole basis — that
is what makes a lapse automatic when anything a human read changes. But it also
means a lapse cannot be EXPLAINED: "you approved something that no longer exists"
is useless to a reviewer who cannot see what.

The first draft matched a stale decision to its successor with a function that
returned `true` whenever both ids were non-empty — so every genuinely new
assertion would have been reported as a lapse. It typechecked, read plausibly,
and was nonsense.

> **When identity is a digest, record alongside it whatever a human will need to
> be told about a change.** The digest decides; the recorded copy explains. Keep
> the two roles apart in writing, or the explanatory copy quietly becomes a
> second identity and starts transferring approvals.

### Refuse, do not emit a placeholder

An assertion the emitter cannot express is refused and named. The tempting
alternative — emit it with a `// TODO` — is worse in a specific way: **a spec that
compiles and asserts nothing reads as coverage.** The file exists, the test
passes, the row is green, and nothing is being checked.

> **Prefer a loud gap to a quiet one.** A missing test is visible in a refusal
> list; a test that asserts nothing is invisible forever.

### Verify a generated artifact in BOTH directions

The obvious check on a writer is "everything I meant to write is there". The
inverse matters as much and is easier to forget: **nothing I refused to write is
there.**

For the emitter those two are: every approved assertion's id appears, and no
refused assertion's id appears. The second catches the worse failure — a refused
assertion in an emitted file is a claim nobody approved being run as a test —
and no amount of checking the first would find it.

### A `finally` that can throw is not a guarantee

The mutation harness restores each file in a `finally`, with a read-back check
afterwards. On 2026-09-10 it crashed anyway and **left a mutation in the working
tree**: Windows returned `UNKNOWN: unknown error, open` on the restore WRITE
itself — a file lock, most likely the just-finished Playwright run or a scanner —
so the `finally` threw and the process died mid-cleanup. The read-back check
never ran, because it sits after the write it was meant to verify.

The residue was the known-CAUGHT control, `passed: results.length` — a tally that
counts every row as passed. **A commit in that window would have shipped it**, and
the only reason it did not is that the crash was noticed and `git diff` was read.

> **Cleanup needs the same durability as the work it cleans up after.** A bare
> write in a `finally` is a cleanup that runs most of the time. Retry it, verify
> it, and when it truly fails say so loudly with the exact command to fix it —
> the process is dying either way; the question is whether the next person knows
> the tree is dirty.

Two corollaries, both now in the harness:

- **After any crashed run that mutates source, `git diff` before anything else.**
  A green suite afterwards proves nothing: a survivor-shaped leftover passes every
  test by construction.
- **Check the tree before starting**, not only the baseline. The baseline catches
  a leftover that breaks a test; it cannot catch one that does not, and that is
  precisely the kind a mutation harness leaves behind.

### Isolation beats vigilance — but check that the isolation is real

After the harness left a mutation in the working tree, the first fixes were a
retry and a startup tree-check. Both correct, both **vigilance**: they make the
failure louder, not impossible. The design flaw was that the working tree IS the
mutation target, and everything else follows from it — a crash leaves residue, a
survivor-shaped residue breaks no test, and nothing notices.

> **Prefer the fix that makes a class impossible to the one that makes it loud.**
> Same shape as deriving the digest from the prompt input rather than assembling
> it alongside.

**But a structural fix has its own silent-failure mode, and it is worse.** A
sandbox whose module resolution leaks back to the real tree applies every
mutation to code the tests never load, and reports **everything SURVIVED** —
which reads as "the suite is weak" and sends someone writing tests that already
exist. Measured here: `@aitp/*` resolves through tsconfig `paths` (relative, so
the sandbox wins) even though pnpm's `node_modules` symlinks are absolute and
point at the main tree. That could easily have gone the other way.

> **A sandbox needs a planted mutation that must be detected INSIDE it, before
> any verdict from it is believed.** The controls that prove a harness can detect
> do not prove the sandbox is the thing being detected in.

And when a fix cannot be structural today, say which vigilance you added and what
it does not cover. Here: a sentinel file that outlives a crash, plus a test that
fails while it exists — the second needs nobody to be looking, which is the only
version that closes the window between a crash and the next run.

### Do not swap the instrument while it is measuring

Moving the harness into a sandbox changes what every verdict was measured
against. Doing that in the same commit as the work it verifies is the `G5a`
mistake at a larger scale: a conclusion drawn from an instrument whose own
soundness had not been established.

> **Land the work against the instrument that produced its numbers, then change
> the instrument and re-run to confirm the numbers are unchanged.** If they are
> not, that discrepancy is worth more than the migration.

### The environment is part of the test, and an inherited one can hide the bug

`pnpm api:dev` failed with `Cannot find module 'nodemailer'` while 435 unit tests
were green. A boot test was added — and **passed while the API was demonstrably
broken.**

The cause: Playwright sets `NODE_PATH` to pnpm's hidden hoist store
(`node_modules/.pnpm/node_modules`), which contains every transitive package
flat. The test spawned the API with `env: { ...process.env }`, inherited that,
and every unhoisted dependency resolved. The test ran in a world where the bug
cannot exist.

> **When a test spawns the thing under test, the environment it passes is part of
> the fixture.** Inheriting the test runner's environment is not neutral — it is
> a decision to test a configuration nobody ships.

Two rules that fall out:

- **Scrub, do not override.** `delete env.NODE_PATH` — setting it to something
  else is still a value the real process does not have.
- **A check that must not run under the harness cannot be written inside it.**
  The dependency scan is a script (`scripts/check-api-deps.mjs`) run in a clean
  child process, and it REFUSES with a distinct exit code if `NODE_PATH` is set
  rather than producing a result that would be wrong.

### Compiling another package's sources inherits its dependencies, silently

`apps/api` compiles every workspace package's `src` into its own `dist`, so a
package's `import 'dotenv'` becomes a bare `require('dotenv')` resolved from
`apps/api/dist/...`. pnpm installs that under the package's own `node_modules`
and does not hoist it, so it is invisible from the API.

**Every runtime dependency of every compiled package is in this class**, and each
surfaces only when a code path first touches it. `nodemailer` was on the boot
path; `dotenv` and `@faker-js/faker` were behind it and would have surfaced one
at a time, later, further from the change that caused them.

> **Fixing the instance you found is the smaller half.** Enumerate the class:
> here, resolve every bare specifier in every compiled file from that file's own
> directory. That check is now `pnpm check:api-deps`, and it is in `pnpm verify`.

**It was not, for a while.** Measured 2026-09-21: `verify` did not include it,
while this paragraph said it did. The script was correct and ran for nobody. A
doc asserting that a check is wired is not evidence that it is — the gate's own
definition is, and the two drifted without anything noticing. It is in `verify`
now (SEC-3c), and the reason it belongs there rather than anywhere else was
measured too: it imports `fs`, `path`, `url` and `module`, spawns nothing and
opens no socket, so it costs a local run nothing.

The duplication remains a drift risk — the right fix is for the API to consume
BUILT packages so pnpm resolves each package's dependencies from its own tree.
That is a build migration, and the check above turns the drift from silent into
red in the meantime.

### A test that starts a process is only as honest as the environment it starts it in

> **The runner's environment is not the production environment, and the
> difference is invisible until something that resolves in one fails in the
> other.**

**This is the THIRD variant of one family** — a verification that never meets the
conditions it claims to verify:

| variant                      | the verification                          | what it never met           |
| ---------------------------- | ----------------------------------------- | --------------------------- |
| the mock gateway             | "the engine handles the model's response" | a real response             |
| the stub executor            | "the executor works"                      | a real page                 |
| **an inherited environment** | "the API boots"                           | the environment it boots in |

Playwright sets `NODE_PATH` to pnpm's hidden hoist store
(`node_modules/.pnpm/node_modules`), which holds every transitively-installed
package FLAT. A child spawned with `env: { ...process.env }` inherits it, so every
dependency pnpm declined to hoist resolves anyway. The boot test written
specifically to catch a missing module **passed while `pnpm api:dev` could not
start.**

#### The trap: DELETE the variable, never set it

```ts
env.NODE_PATH = ''; // WRONG — empty string is still a value
env.NODE_PATH = undefined; // WRONG — some spawns stringify this
delete env.NODE_PATH; // RIGHT
```

Any value is a value the real process does not have, and "set it to empty" is a
THIRD environment, different from both. Note that only `'NODE_PATH' in env` can
tell the two apart — reading the value cannot, because `''` and absent both read
as falsy. The guard asserts with `in` for exactly that reason.

#### One helper, one guard, because remembering already failed

`tests/support/spawn-clean.ts` is the ONLY place the scrub list lives
(`NODE_PATH`, `NODE_OPTIONS`). Per-call-site scrubbing drifts, and a drifted
scrub reads identically to a correct one.
`tests/unit/no-unscrubbed-spawn.spec.ts` fails if any test spawns a JavaScript
process without it.

**`git` is deliberately exempt**, and the exemption is reasoned rather than
convenient: git consults neither variable, so its verdict cannot differ between
the two environments. A guard that flags what cannot break gets an allow-list,
and an allow-list eventually swallows a real case.

### A stub removes the ORDER from the test, and sometimes the order is the feature

**The middle row of that table stopped being hypothetical on 2026-09-19.** The
entry verifier's unit suite was 7/7 green behind a stub page whose `goto` did
nothing. The first real browser run contradicted it: the app kept no session, so
`goto` erased the sign-in and no route reached the authenticated screen.

Each thing the stub checked was correct — auth before navigation, a reason per
stage, one sign-in per run. What a stub cannot hold is the SEQUENCE, because a
stub's `goto` cannot destroy what the sign-in established.

> **A stub tests the LOGIC. An ORDER — do this, then that, and the second must
> not undo the first — is only testable against the real thing.**

And the damage lands on the control, which is what makes it expensive: the
positive control exists to show the verifier is not vacuous, and against an app
with no session **it would have passed with the sign-in deleted.** The test whose
whole job is to prove the thing is not vacuous was itself vacuous.

**When a change makes something start succeeding, measure the case that must
still FAIL.** "The authenticated view is now reachable" is equally satisfied by a
removed check — an app that shows it to everyone. Both directions were measured
here (a fresh context still lands on the login view), and only both together
tell a fix from a deletion. Full working in `docs/phase-2-generation.md` §R.

#### The audit question to ask at every spawn site

Two questions, and only the pair is diagnostic:

1. does it inherit `process.env` unscrubbed?
2. **would the thing it checks still be checkable if the child ran in
   production?**

Yes to (1) alone is harmless — every git call site here is a yes. Yes to (1) with
"no, it would fail" to (2) is a test measuring a friendlier world than the one
that matters.

### NOT CONFIGURED, EMPTY, and FAILED TO LOAD are three different answers

Built deliberately for the workbook (`sheetRows: null` vs `0`) and the capture,
then found missing on 2026-09-16 for the test inventory — the corpus nobody had
thought to ask about.

`playwright test --list --reporter=json` had its stdout corrupted by this repo's
own logger, `JSON.parse` failed, the service caught it and returned `[]`, and
every command fell through to generation reporting _"no existing test matched"_
while 471 tests sat unsearched. A reader would have gone off to write a test that
already existed.

> **A failed search must never be reported as an empty result.** They differ in
> what the reader should do next, which is the only thing a report is for.

Three states, three values, three sentences:

| state              | value                                                       | what it tells the reader           |
| ------------------ | ----------------------------------------------------------- | ---------------------------------- |
| not configured     | `null` + "no workbook is configured"                        | set one up                         |
| configured, empty  | `0` + "0 row(s)"                                            | the corpus is real and has nothing |
| **could not load** | `null` + "never searched — NOT the same as finding nothing" | fix the loader                     |

**The tell:** a `catch` that returns an empty collection. It converts a failure
into a confident negative answer, and the confidence is indistinguishable from a
real one.

### A corpus is a function of the environment, not of the process

The Command Box listed its test inventory by spawning `playwright test --list`,
which inherited the API's own `TEST_ENV`. But `playwright.config.ts` chooses
which tests EXIST from `TEST_ENV` — `local` ignores `tests/app/**`, anything else
ignores `tests/demo/**`. So a request for `local` was answered from the customer
system's suite, and a match would have run a test written for a customer system
against the demo app.

> **When a child process decides something from an environment variable, the
> parent must pass the value the CALLER asked for — not the one it happens to be
> running under.** And cache the result per environment, because the answer
> differs per environment by construction.

Same family as the `NODE_PATH` finding: the environment a process is given is
part of what it computes, not a neutral backdrop.

### A run that states its own target is only as good as where the target came from

Every run prints its resolved environment and `baseUrl` on the first line of
output, so a wrong environment is obvious immediately rather than forty-five
failures later. That property was already in place on 2026-09-11 when an ambient
`BASE_URL` was found redirecting **every** environment key — `local` included,
whose file pins `http://127.0.0.1:4173` as a literal — to the live customer
system (SEC-2 in [`docs/security-findings.md`](docs/security-findings.md)).

The statement did not fail. It was accurate. It was derived from the value that
had already been redirected, so it printed the wrong target faithfully and read
as normal.

> **A run stating its own target is meaningful only if the target is resolved
> INDEPENDENTLY of whatever could redirect it.** A label read from the same
> source that can corrupt it cannot check that source — it launders the
> corruption into a confident-looking claim.

The archive showed the second half. `aitp-reporter.ts` records
`environment: process.env.TEST_ENV ?? 'qa'` — the label, read from the ambient
environment that did the redirecting — and records **no `baseUrl` at all**. So
the pairing that would have made the mismatch checkable afterwards was never
written down, and the question "did this ever happen?" is now answerable for 2 of
9 labelled records. (Fixed 2026-09-16: `run.json` now records `target` — label and
URL from the one `env` that sets `use.baseURL` — and `null`, never silence, when a
reporter is given none.)

Two corollaries:

- **Record the label and the target TOGETHER, at the point of resolution.**
  Either alone is unfalsifiable: a label nothing can contradict, or a URL with
  nothing to contradict it. Same shape as welding a headline number to the
  assumption it was measured under.
- **A safety property built on a derived value inherits every weakness of what
  it derives from.** Before trusting one, ask what it would print if the thing it
  is watching for had already happened. If the answer is "exactly what it prints
  now", it is decoration.
