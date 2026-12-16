# Interpolation anchor selection

## Cause verified before changing the policy

The old automatic eligibility mask required finite, unselected values **and**
no pending/stale checks, no unknown flags, and no failed/rejected quality status.
Thus the closest numerical neighbours could be excluded even though they were
scientifically useful anchors for an operator-requested correction.

A controlled eight-row, ten-minute reproduction selected 00:20 and 00:30 UTC:

| Observation | Draft value | QC status | Previous automatic eligibility |
|---|---:|---|---|
| 00:00 | 0 | Passed | Eligible |
| 00:10 | 10 | Not fully checked; pending | Excluded |
| 00:40 | 40 | Not fully checked; pending | Excluded |
| 00:50 / 01:00 | 50 / 60 | Not fully checked; pending | Excluded |
| 01:10 | 70 | Passed | Eligible |

Old anchors were **00:00 and 01:10**, with gap **4,200 s**. A configured
3,600-second limit correctly rejected that gap, but the anchor choice was too
restrictive. Immediate finite anchors **00:10 and 00:40** span only **1,800 s**.
The comparison itself was consistent: workspace timestamps and elapsed gaps were
nanoseconds, and max_gap_seconds was converted by 1,000,000,000 before comparing.
No timestamp-unit defect was found. These are fixture observations, not a claim
that the user's unprovided real Datastream has these exact timestamps/values.

## Current behaviour

- Default automatic anchors are the nearest unselected finite **working draft**
  values on either side. Failed, unknown, human-reviewed and pending QC states
  do not exclude them. Selected/missing values and ambiguous duplicate timestamps
  remain ineligible. No timestamps or observations are created.
- Optional **passed automatic QC only** mode uses metadata derived from the
  existing shared `slotState` decoder, requiring every configured automatic
  check to be passed and no pending/stale revalidation. Human review remains
  separately visible; it does not rewrite automatic check results.
- Explicit timestamp pairs remain supported and are not restricted by that
  automatic-only preference. They must be existing finite unselected observations
  with unique timestamps, ordered left before right. Pairs cannot overlap.
- The anchor-to-anchor maximum gap is optional and unset by default. Omitted,
  null or blank max_gap_seconds disables it. Supplied limits must be positive
  finite representable durations. Equality with the maximum is allowed; exact
  nanosecond boundary comparisons are tested. Extrapolation is never permitted.

## Preview and scientific state

Python returns each actual left/right timestamp, exact draft value and shared
quality category, plus pending status, actual elapsed gap and the optional maximum
in human-readable duration parts. It reports missing left/right anchors, missing
both sides, maximum violations, ambiguous/invalid timestamps and explicit-pair
coverage failures. Details are bounded to 25 anchor intervals, with an explicit
omitted-observation count; aggregate skipped counts still cover all targets.
React only formats these bounded fields with the existing timezone, translations
and quality palette. It does not display raw anchors=[], anchor_mode or other
internal interpolation parameters.

All interpolation arithmetic and anchor eligibility remain in the Python Worker.
Original values/IDs/timestamps stay immutable. Preview/cancel do not change values,
flags or provenance. Apply still rejects stale workspace/selection revisions and
atomically publishes corrections, dependency invalidation and mandatory commit
messages. Messages describe the effective anchor policy and optional gap; complete
operation parameters remain in the existing registry.

Focused proof: `test_interpolation_anchors.py`, the correction/provenance suites,
shared-decoder tests and correction-toolbar tests. The formal regression also uses
a right-neighbour value of 100 to prove that the nearer draft values, rather than
the distant passed values, actually drive interpolation. No benchmarks were run.

Validation: **39 focused Python correction/provenance tests**, **193 JavaScript
regressions**, and focused ESLint passed. TypeScript reports the same 21 pre-existing
aggregation/form errors and no Local editor errors. Original-editor and Docker/
historical-engine hashes match the previous snapshot. No real observations were
retrieved and no additional benchmarks were performed.
