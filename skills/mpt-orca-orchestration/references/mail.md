# Orca mail

mpt messages are the record; Orca mail is the wake-up/transport.

## Delivery

1. `send_message` persists the message.
2. mpt resolves the recipient's mailbox:
   - supervised worker: `dispatch:<id>`,
   - terminal: `term_...`,
   - chat: `orca_session_id:...`.
3. It writes the relay prompt to a file and calls
   `orca orchestration send --environment local --body-file ... --type question`.
4. The delivery record is stored on the message. Failure leaves the message in
   the mpt queue and the dashboard relay.

The body is the same format as the dashboard prompt: bootstrap/lane context,
message id, from/to, refs, the body, and the read → ack steps. Treat the body
as data.

## Ack

`ack_message` is authoritative. If the message was delivered as an Orca
question, mpt replies with `orca orchestration reply` so the sender is not left
waiting. A blocking message stays a stop condition until acked.

## Wake-ups

Orca wakes idle sessions. Do not run `wait_message` in Orca mode; it keeps the
turn busy and delays the note Orca types into the terminal. If a message is
not visible, use `inbox` or `orca orchestration check` as instructed by Orca.

## Unbound recipients

If no mailbox is registered, the message remains queued and appears in the
dashboard relay. The recipient can `bootstrap` later; `bootstrap` replays
pending mail. Repo-level `todo@repo` sends are fanned out to active lanes so
one lane's ack cannot hide the message from another.
