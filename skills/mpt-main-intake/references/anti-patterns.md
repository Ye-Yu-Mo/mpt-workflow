# Anti-patterns and rewrites

## 1. Doing first, asking later

Bad:

```text
先实现 M2，遇到问题再问用户。
```

Why: implementation becomes an argument; every assumption turns into code and
then into rework.

Rewrite:

```text
M2 开始前先确认：共享 framework 是否允许最小增量、字段命名是否用 D46、
验收是否包含 CB 回归。未答前不写 TODO/代码。
```

## 2. One giant question

Bad: a 10-question message to the user.

Why: the user answers 2, the rest are silently treated as defaults.

Rewrite: write all 10 to `docs/agent-questions.md`, then ask one decision at a
time with `ask(to="user", blocking=true)`.

## 3. False non-blocking

Bad:

```text
blocking: no（不阻塞 M1；阻塞 M2 开工）
```

Why: the tool sees `no`; M2 work proceeds on a guess.

Rewrite: either set `blocking: yes` if M2 cannot start, or split the question
and mark the M2 question blocking.

## 4. Main answers a user-owned question

Bad:

```text
Q: 接口是否兼容旧值？
answer: 采用 A（main）
```

Why: no user authority; later someone asks why the contract changed.

Rewrite: main lists options and asks the user; only then records D-... with
`owner: user`.

## 5. Handoff without a decision

Bad:

```text
把期货接入做一下，具体你看着办。
```

Why: plan/todo must either guess or ask again; the loop restarts.

Rewrite: the brief states scope, non-goals, contract/version, acceptance,
evidence, dependencies and decided question IDs.

## 6. Using evidence_run as deploy

Bad:

```text
evidence_run(command="ssh leaf 'systemctl restart console'")
```

Why: evidence is not an approval; 1.10+ refuses this for agents.

Rewrite: `ops_request` -> main/user approves -> `ops_apply`; incident uses
`incident_open`.
