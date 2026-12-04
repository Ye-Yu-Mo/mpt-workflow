# Incident postmortem template

`incident_close` refuses until `docs/incidents/<id>.md` contains all six
sections with content.

```markdown
# <inc-id> — <summary>

> 类型：dev | ops　开始：ISO　结束：ISO　严重级别：sev?
> 执行者：main/ops　窗口：...

## 时间线

- HH:MM detected ...
- HH:MM action ...
- HH:MM verified ...

## 根因

- What failed, why, and which evidence proves it.

## 操作

- target / command / artifact / result.
- Keep secrets out; reference the approved op id.

## 证据

- docs/evidence/OPS.jsonl records, incident id, logs, metrics.

## 回滚

- How to roll back; `none` plus the reason if not applicable.

## 后续

- Follow-up tasks, owners, tests, alerting changes.
```

## Checklist

- [ ] incident id in the title;
- [ ] timeline has real times, not a summary;
- [ ] root cause is evidence-backed, not a guess;
- [ ] every command has an op id or is read-only;
- [ ] rollback is executable or explicitly none;
- [ ] follow-ups have owners;
- [ ] no credentials, tokens or private keys.
