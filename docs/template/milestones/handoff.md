# TDD Handoff — M1

> 机器生成：mpt-workflow（TDD 为 1.14 默认流程；`orca.tdd: false` 关闭）。此模板仅用于手工修复；
> 正常流程由 red 阶段的 `evidence_run` 写入。green/verify 交接会用这里的 sha256
> 校验测试文件；不一致时只有 plan/main 的 `handoff_note` 能放行。plan 审阅 red
> handoff 后，green spawn 必须带 `red_reviewed=true`。

- milestone: M1
- repo: <repo>
- red evidence: E1
- verify command: `npm test`
- created: YYYY-MM-DDTHH:MM:SS.sssZ
- updated: YYYY-MM-DDTHH:MM:SS.sssZ

## 验收项 → 测试

| 验收项 | test id | 测试文件 |
|---|---|---|
| 验收项文本 | M1-A1 | tests/m1.test.ts |

## 测试文件

| 路径 | sha256 |
|---|---|
| tests/m1.test.ts | <64 hex chars> |

## 未决问题

- (none)

## 已接受的变更

- (none)

<!--
每一条被 plan/main 显式接受的测试变更记录为：

### <ISO time> by plan@<repo>
- 原因: <为什么允许改测试>
- 文件: tests/a.test.ts, tests/b.test.ts
-->
