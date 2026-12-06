---
name: model-routing
description: >-
  Use when choosing the model and reasoning effort for an orchestrator, slice
  worker, design author, reviewer, or background observer in agy, or when
  updating routing from measured slice outcomes.
---

# Route by model tier and effort

The goal is **more intelligence per dollar / quota unit and more work done per
unit**. Both **model tier** and **reasoning effort** move cost; step up a model
tier before pushing effort past `high` unless measurements show otherwise.

## Effort ladder in `agy`

Available levels (`agy --effort`): `low`, `medium`, `high`, `xhigh`, `max`.

| Level | Use it for | Do not use it for |
|---|---|---|
| `low` | search, boilerplate, summaries, background `observerModel` | hard slices, design RFCs, reviews |
| `medium` | standard simple edits where supported | hard debugging |
| `high` | default for orchestrators, slice workers, design authors | — |
| `xhigh` | independent read-only review, hard bugs, retry after stall | routine work |
| `max` | bounded experiments only | production routing |

## Current role routing

| Role | Model | Effort | Notes |
|---|---|---|---|
| Orchestrator / issue author | `gemini-4-neon-high` | `high` | Owner's choice; strong tier prevents bad slices |
| Routine slice worker | `gemini-4-hydrogen-high` | `high` | Head-bound gate catches mistakes cheaply |
| Read-only reviewer | `gemini-4-hydrogen-xhigh` | `xhigh` | Independent session; verdict bound to head SHA |
| Escalation | `gemini-4-neon-high` | `high` | Stalled worker or 3+ review rounds |
| Side observer (`observerModel`) | `gemini-4-hydrogen-low` | `low` | Stateless `ysk-observer` background call |

## Measurement loop

1. **Measure the whole loop** per merged slice: worker tokens/quota, each
   review round, rebases, findings per round, and wall-clock until merge.
2. **Do not churn the prefix** (system prompt, tool list, or model/effort)
   mid-session without reason; each change cold-starts cache reads.
3. **Do not step up to fix a missing gate.** If a cheap reviewer misses a
   defect, tighten the issue acceptance, test, or gate check first.
4. **Update `AGENTS.md`** only with measured numbers from real slices.
