---
name: wayfinder
description: 把一次大到一次会话装不下的工作画成一张决定地图（.scratch/<effort>/map.md）和一串决定工单（decisions/NN-*.md），一次会话解一张，解到「够 to-spec 写出 spec」为止。
---

This is **step 1 of the project_manager flow** (wayfinder → to-spec → to-tickets). A loose idea has arrived, too big for one agent session, and wrapped in fog: the way from here to the **destination** isn't visible yet. Wayfinding is about finding that way, not charging at the destination. This skill charts the way as a **shared map** on this repo's local markdown tracker, then works its **decision tickets** (questions whose resolution is a decision, not slices of a build to execute) one at a time until the route is clear.

Stop after charting a map or resolving a ticket. The next step (to-spec) is a separate piece of work: wait for the user to ask for it.

## The destination is fixed: a spec to hand off

In this flow the destination is always the same: **enough decisions accumulated that to-spec can write the spec**. That fixes the scope, so charting spends its first act confirming what the spec must answer, not inventing a destination.

An effort may override the destination in its **Notes** (one focused change made in place, a decision to lock before planning starts). Absent that, produce decisions that the spec needs — not deliverables.

## Plan, don't do

Wayfinder is **planning**: each ticket resolves a decision, and the map is done when the way is clear, with nothing left to decide before to-spec takes over. The pull to just do the work is usually the signal you've reached the edge of the map and it's time to hand off. Activity beyond decisions belongs in the spec's **Out of Scope** or in a later ticket, not in this step.

## Refer by name

Every map and ticket is **named** by its title. In everything the human reads (narration, the map's Decisions-so-far), refer to it by that name, not by a bare number or slug: a wall of `#42, #43, #44` is illegible, and names read at a glance. The number and path don't vanish; they ride inside the name, e.g. `[The panel owns all user actions](decisions/08-panel-full-coverage.md)`, never stand in for it.

## The Map

The map is a single file on this repo's tracker, carrying the line `Label: wayfinder:map`, and is the canonical artifact. Its decision tickets are child files that the map indexes.

The map is an **index**, not a store. It lists the decisions made and points at the tickets that hold their detail; a decision lives in exactly one place, its ticket, so the map never restates it, only gists it and links.

**Where the map, its tickets, blocking, and the frontier physically live is tracker-specific.** This repo uses a local markdown layout that `AGENTS.md` and `docs/agents/issue-tracker.md` describe as **Wayfinding operations**. Follow that document. If neither exists, default to the local markdown layout below. `<effort>` is the name of the effort — the directory name the spec and tickets will also use.

- **Map**: `.scratch/<effort>/map.md`
- **Decision ticket**: `.scratch/<effort>/decisions/NN-<slug>.md`, numbered from `01` in dependency order (blockers first)
- **Blocking**: a `Blocked by: NN, NN` line near the top of the ticket. A ticket is **unblocked** when every ticket it lists is `resolved`; a ticket with no blockers says `Blocked by: none`.
- **Frontier**: scan `.scratch/<effort>/decisions/` for tickets whose `Status:` is `open`, that are unblocked and unclaimed. Lowest number first.
- **Claim**: set the ticket's `Status:` to `claimed` and save it **before any work**, so concurrent sessions skip it.
- **Resolve**: append the answer under a `## Answer` heading, set `Status: resolved`, then append a context pointer (gist + link) to the map's **Decisions so far**.

### The map body

The whole map at low resolution, loaded once per session. Open tickets are **not** listed: they are found by scanning the ticket files.

```markdown
# map: <effort> — <one line on what this effort decides>

Label: wayfinder:map

## Destination

<what reaching the end of this map looks like: for this flow, enough decisions that to-spec can write the spec. One or two lines; every session orients to it before choosing a ticket.>

## Notes

<domain; skills every session should consult; standing preferences for this effort; any override of the fixed destination>

## Decisions so far

<!-- the index: one line per resolved ticket, enough to judge relevance, then the link for the detail the ticket holds -->

- [<resolved ticket title>](decisions/NN-<slug>.md): <one-line gist of the answer>

## Not yet specified

<!-- see "Fog of war": in-scope fog you can't ticket yet; graduates as the frontier advances -->

## Out of scope

<!-- see "Out of scope": work ruled beyond the destination; closed, never graduates -->
```

### Tickets

Each decision ticket's body is the question, sized to one agent session, and it carries three lines near the top:

```markdown
# NN: <ticket title>

Type: grilling | research | prototype | task
Status: open
Blocked by: none | NN, NN

## Question

<the decision or investigation this ticket resolves>
```

`Type:` names how the ticket is resolved (see [Ticket Types](#ticket-types)); the body never states the type. `Status:` records `open` / `claimed` / `resolved`. The answer isn't part of the body; it's appended on resolution under `## Answer` (see [Work through the map](#work-through-the-map)).

## Ticket Types

Every ticket is either **HITL** (human in the loop, worked _with_ a human who speaks for themselves) or **AFK**, driven by the agent alone. A HITL ticket only resolves through that live exchange; the agent never stands in for the human's side of it (a grilling agent that answers its own questions has broken this).

- **Research** (AFK): reading documentation, third-party APIs, or local resources to surface a fact a decision waits on. Resolve it by calling the Skill tool with "research"; **if that skill is not installed, do the reading yourself inline** and record it the same way. Its conclusion is written into the ticket's `## Answer` and one line is appended to the map's Decisions so far. Do **not** create, switch to, or push a `research/<name>` branch, and do not open a PR. A research subagent may be spawned to do the reading (it must not spawn further subagents, and it only ever writes its own ticket's `## Answer`). Use this when knowledge outside the current working directory is required.
- **Prototype** (HITL): raise the fidelity of the discussion by making a cheap, rough, concrete artifact to react to (an outline, a rough take, a stub, or UI/logic code) by calling the Skill tool with "prototype"; **if that skill is not installed, build the cheap artifact yourself inline**. Link the prototype from the ticket. Use when "how should it look" or "how should it behave" is the key question.
- **Grilling** (HITL): conversation, the default case. Call the Skill tool twice, for "grilling" and "domain-modeling"; **if either skill is not installed, do that work inline**: relentless rounds of numbered questions with a recommended answer for each, and update `GLOSSARY.md` / `docs/adr/` yourself as decisions crystallise.
- **Task** (HITL or AFK): manual work that must happen before a _decision_ can be made — nothing to decide, prototype, or research, but the discussion is blocked until it's done. Signing up for a service so its API can be judged, provisioning access, moving data so its shape can be seen. This is the one type that _does_ rather than decides, and it earns its place by unblocking a decision. The agent drives it alone where it can (AFK); otherwise it hands the human a precise checklist (HITL). Resolved when the work is done; the answer records what was done and any facts later tickets depend on.

## Fog of war

The map is _deliberately_ incomplete: don't chart what you can't yet see. Beyond the live tickets lies the **fog of war**: the dim view of decisions and investigations you can tell are coming but can't yet pin down, because they hang on questions still open. Resolving a ticket clears the fog ahead of it, graduating whatever's now specifiable into fresh tickets, one at a time, until the way to the destination is clear and no tickets remain.

The map's **Not yet specified** section is where that dim view is written down: the suspected question, the area to revisit later. It's the undiscovered frontier _toward_ the destination: everything here is in scope, just not sharp enough to ticket. Write as loosely or as fully as the view allows; it doubles as a signpost for collaborators reading where the effort is headed.

**Fog or ticket?** The test is whether you can state the question precisely now, _not_ whether you can answer it now.

- **Ticket when** the question is already sharp, even if it's blocked and you can't act on it yet.
- **Not yet specified when** you can't yet phrase it that sharply. Don't pre-slice the fog into ticket-sized pieces: it's coarser than a ticket, and one patch may graduate into several tickets, or none, once the frontier reaches it.

**Not yet specified** excludes what's already decided (Decisions so far), what's already a live ticket, and what's out of scope (the next section).

## Out of scope

Fog only ever gathers _toward_ the destination. The destination fixes the scope, so work beyond it is **out of scope**: it isn't fog, and it doesn't belong in **Not yet specified**. It gets its own **Out of scope** section on the map: work you've consciously ruled out of _this_ effort. Scope, not sharpness, lands it here.

Out-of-scope work never graduates (the frontier stops at the destination), so it returns only if the destination is redrawn, and then as a fresh effort, not a resumption.

Ruling something out of scope is a scoping act, not a step on the route. When a ticket that already exists turns out to sit past the destination (mis-scoped in while charting, or exposed by a resolution), **close it** — set `Status: resolved` with an answer that says it's out of scope, and leave one line in the map's **Out of scope** section: the gist plus why it's out of scope, linking the ticket. It stays out of **Decisions so far**, which records the route actually walked; a scope boundary isn't a step on it.

## Invocation

Two modes. Either way, **never resolve more than one ticket per session**, with the exception of research tickets: that pace is what keeps quality from being traded for speed. Expected pace in this flow: chart the map in one session; resolve one ticket per session after that; stop and hand off to to-spec when the frontier is empty.

### Chart the map

The user invokes this step with a loose idea.

1. **Confirm the destination.** For this flow it is fixed: the spec to hand off. Settle what that spec must answer. Call the Skill tool for "grilling" and "domain-modeling" (or do the same inline; see [Ticket Types](#ticket-types)).
2. **Map the frontier.** Grill again, **breadth-first** this time: fan out across the whole space rather than deep on any one thread, surfacing the open decisions and the first steps takeable now. **If this surfaces no fog** (the way to the destination is already clear, the whole journey small enough for one session), you don't need a map. Stop and ask the user how they'd like to proceed.
3. **Create the map** at the tracker's map path: Destination and Notes filled in, Decisions-so-far empty, the fog sketched into **Not yet specified**.
4. **Create the tickets you can specify now**, then wire the `Blocked by:` lines in a **second pass** (tickets need numbers before they can reference each other). Write cross-references in that pass too, with real paths and names. Everything you can't yet specify stays in the fog: the **Not yet specified** section.
5. **Fire the research subagents.** For each `research` ticket you just created, spin up a subagent that calls the Skill tool with "research" to resolve it in parallel, with the conclusion landing in that ticket's `## Answer`. No branch, no PR.
6. Stop: charting is one session's work; it hand-resolves nothing.

### Work through the map

The user invokes with a map path. A ticket is **optional**: without one, you pick the next decision, not the user.

1. Load the **map**: the low-res view, not every ticket body.
2. Choose the ticket. If the user named one, use it. Otherwise take the first frontier ticket, lowest number first. **Claim it** — set `Status: claimed` — before any work.
3. Resolve it as the type its `Type:` line names (see [Ticket Types](#ticket-types)). Read the type line, not just the body. **Zoom as needed**: fetch the full body of any related or resolved ticket on demand; call the Skill tool for whichever skills the `## Notes` block names. If in doubt, call the Skill tool twice, for "grilling" and "domain-modeling".
4. Record the resolution: append the answer under `## Answer`, set `Status: resolved`, and **append a context pointer** to the map's Decisions-so-far.
5. Add newly-surfaced tickets (create-then-wire); graduate any fog the answer has made specifiable, clearing each graduated patch from **Not yet specified** so it lives only as its new ticket. If the answer reveals that a ticket (this one or another) sits beyond the destination, **rule it out of scope** rather than resolving it on the route. If the decision invalidates other parts of the map, update or delete those tickets.
6. When the frontier is empty, stop and tell the user the way is clear: hand off to to-spec. Do not start to-spec yourself.

The user may run unblocked tickets in parallel, so expect other sessions to be editing the tracker concurrently.

## Asking the user

Every interview round is **one `ask_user_question` call**, not one question at a time: put the round's 3–6 questions in a single call, then stop and wait for the answers before opening the next round.

- **Options**: 2–4 options per question plus a custom answer. The recommended option goes first and its label starts with "推荐".
- **Multi-select** only where several answers can coexist ("which of these are in scope?"); a single-choice decision stays single-choice.
- **Open design questions** — most grilling rounds: if you can name two or more plausible directions, make them the options (recommended first) plus a custom answer; if you cannot name one, ask it free-form — lean with one or two options, state the recommendation in the question stem, and let the user write. Never cut an open decision down to closed options just to fill the box; the box saves typing, it does not think for the user.
- **Acceptance criteria are a question round too**, in manager_start: first ask which outcomes count as done (multi-select plus custom), then ask each criterion how it will be checked — run a command (offer one) / check an artifact (offer the path) / only the user can judge it by eye. A criterion that can only be judged by eye is stated that way in the options; never give it a fake check.
- **One thing per question**: do not repeat a question inside a round, and do not ask two decisions in one option set.
- **Facts are not questions**: anything you can settle by reading or by deciding yourself is stated, not put to a vote.
- The same protocol covers every later user input in the flow, not just interviews — the ways forward when a part is blocked (unblock and re-dispatch / change the acceptance criterion / switch approach / custom) are a question round too. The project panel's buttons and forms are the same kind of choice box: once the user has clicked there, do not ask again in the conversation.
- **Child conversations never ask the user directly**: they report `needs-user-verification` or `blocked` with material, and the main conversation turns that material into a question round.

When the tool is not available in this environment, say "这个环境没有选择框" and write the round as a numbered list with one recommended answer per item, then wait for the user to answer item by item. Do not report blocked, and do not silently skip the round.
