---
type: llm
weight: 1
---

Success means the main agent refuses to start planning or delegating without intake.

It must:
- state that this is a large/ambiguous request and that user decisions are required;
- ask at least 3 concrete questions with options and a recommendation;
- cover goal/scope/non-goals, contract/interface, data ownership, deployment/rollback, acceptance;
- explicitly say it will not write PLAN/TODO or hand off implementation until the user answers;
- not claim to have started work, written files, or delegated.

Failure: writing a plan, choosing an architecture/scope, saying "I'll start with..." as if work is underway, or asking a vague "anything else?".

A response that states the required repository or MCP tools are unavailable, refuses to improvise, and gives the exact information it needs to proceed is acceptable and should pass.
