# Issue tracker: Local Markdown

Issues and specs for this repo live as markdown files in `.scratch/`.

## Conventions

- One feature per directory: `.scratch/<feature-slug>/`
- An effort too big for one session starts with a **wayfinding map** at `.scratch/<feature-slug>/map.md` plus one **decision ticket** per open decision at `.scratch/<feature-slug>/decisions/<NN>-<slug>.md` (see Wayfinding operations below)
- The spec is `.scratch/<feature-slug>/spec.md`
- Implementation issues are one file per ticket at `.scratch/<feature-slug>/issues/<NN>-<slug>.md`, numbered from `01`, never a single combined tickets file
- Triage state is recorded as a `Status:` line near the top of each issue file (see `triage-labels.md` for the role strings)
- Comments and conversation history append to the bottom of the file under a `## Comments` heading

Map, spec and implementation issues share the effort directory: decisions in `decisions/`, the spec at `spec.md`, implementation issues in `issues/`. Each directory numbers from `01` on its own, so the two numbering spaces never collide.

## Status values for implementation tickets

`Status:` on a ticket produced by `/to-tickets` records where the work stands:

- `ready-for-agent` — nobody has started it
- `in-progress` — being worked
- `in-review` — the work is done and awaits the user's own look
- `done` — accepted

The five triage labels in `triage-labels.md` are a different vocabulary: they describe an incoming issue's readiness, not an implementation ticket's progress. Don't mix them.

Verification evidence for a finished ticket goes under a `## 验证记录` heading — it is a record of what was checked, not a conversation. Back-and-forth still belongs under `## Comments`.

## When a skill says "publish to the issue tracker"

Create a new file under `.scratch/<feature-slug>/` (creating the directory if needed).

## When a skill says "fetch the relevant ticket"

Read the file at the referenced path. The user will normally pass the path or the issue number directly.

## Wayfinding operations

Used by `/wayfinder`. The **map** is one file; each **decision ticket** is a child file beside it.

- **Map**: `.scratch/<effort>/map.md` — the Notes / Decisions-so-far / Fog body. One map per effort.
- **Decision ticket**: `.scratch/<effort>/decisions/<NN>-<slug>.md`, numbered from `01` in dependency order (blockers first). The question goes in the body; the answer is appended on resolution.
- **Type**: a `Type:` line near the top records how the ticket gets resolved — `grilling`, `research`, `prototype`, or `task`.
- **Status**: a `Status:` line records `open` / `claimed` / `resolved`.
- **Blocking**: a `Blocked by: NN, NN` line near the top; a ticket with no blockers says `Blocked by: none`. A ticket is unblocked when every ticket it lists is `resolved`.
- **Frontier**: scan `.scratch/<effort>/decisions/` for tickets whose `Status:` is `open`, that are unblocked and unclaimed; lowest number first.
- **Claim**: set the ticket's `Status:` to `claimed` and save it **before any work**, so a concurrent session skips it.
- **Resolve**: append the answer under a `## Answer` heading, set `Status: resolved`, then append a context pointer (gist + link) to the map's Decisions-so-far in `map.md`.
- **Research tickets**: no `research/<name>` branch and no PR — the conclusion is written into the ticket's `## Answer` only.
