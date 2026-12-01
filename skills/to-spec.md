---
name: to-spec
description: "Turn the current conversation into a spec and publish it to the project issue tracker: no interview, just synthesis of what you've already discussed."
---

This skill takes the current conversation context and codebase understanding and produces a spec. Do NOT interview the user; just synthesize what you already know.

The issue tracker is this repo's own convention: one feature per directory, spec at `.scratch/<feature>/spec.md`, tickets at `.scratch/<feature>/issues/NN-<slug>.md` with a `Status:` line. If `AGENTS.md` or `docs/agents/issue-tracker.md` exists, follow it; otherwise create `.scratch/<feature>/` yourself and use `ready-for-agent` / `in-progress` / `in-review` / `done` as the status values.

## Process

1. Explore the repo to understand the current state of the codebase, if you haven't already. Use the project's domain glossary vocabulary throughout the spec, and respect any ADRs in the area you're touching.

2. Sketch out the seams at which you're going to test the feature. Existing seams should be preferred to new ones. Use the highest seam possible. If new seams are needed, propose them at the highest point you can. The fewer seams across the codebase, the better - the ideal number is one.

Check with the user that these seams match their expectations (one question round; see [Asking the user](#asking-the-user)).

3. Write the spec using the template below, then publish it to the project issue tracker. Apply the `ready-for-agent` triage label - no need for additional triage.

<spec-template>

## Problem Statement

The problem that the user is facing, from the user's perspective.

## Solution

The solution to the problem, from the user's perspective.

## User Stories

A LONG, numbered list of user stories. Each user story should be in the format of:

1. As an <actor>, I want a <feature>, so that <benefit>

<user-story-example>
1. As a mobile bank customer, I want to see balance on my accounts, so that I can make better informed decisions about my spending
</user-story-example>

This list of user stories should be extremely extensive and cover all aspects of the feature.

## Implementation Decisions

A list of implementation decisions that were made. This can include:

- The modules that will be built/modified
- The interfaces of those modules that will be modified
- Technical clarifications from the developer
- Architectural decisions
- Schema changes
- API contracts
- Specific interactions

Do NOT include specific file paths or code snippets. They may end up being outdated very quickly.

Exception: if a prototype produced a snippet that encodes a decision more precisely than prose can (state machine, reducer, schema, type shape), inline it within the relevant decision and note briefly that it came from a prototype. Trim to the decision-rich parts, not a working demo, just the important bits.

## Testing Decisions

A list of testing decisions that were made. Include:

- A description of what makes a good test (only test external behavior, not implementation details)
- Which modules will be tested
- Prior art for the tests (i.e. similar types of tests in the codebase)

## Out of Scope

A description of the things that are out of scope for this spec.

## Further Notes

Any further notes about the feature.

</spec-template>

## Asking the user

to-spec synthesises; it does not interview. The one thing it asks is the seam confirmation in step 2, and that confirmation is **one `ask_user_question` call** carrying the round's 3–6 questions, not a chat.

- **Options**: 2–4 options per question plus a custom answer. The recommended option goes first and its label starts with "推荐".
- Ask which seam to test at: the proposed seam first and recommended, whether a higher seam (fewer across the codebase) or a lower one (cheaper to fake) is worth considering. The custom answer is where the user names a seam you missed.
- **Multi-select** only where several seams can coexist; otherwise keep the round single-choice.
- **Facts are not questions**: decide what you can from the codebase; ask only the user's side.

When the tool is not available in this environment, say "这个环境没有选择框" and write the same questions as a numbered list with one recommended answer per item, then wait for the user to answer. Do not report blocked, and do not silently skip the round.

Child conversations never ask the user directly: they report `needs-user-verification` or `blocked` with material, and the main conversation asks. The project panel's buttons and forms are the same kind of choice box: once the user has clicked there, do not ask again in the conversation.
