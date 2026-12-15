# TODO-Mn.md template

The pretool hook validates this file before it lands. Use the exact markers.
With `doc_layout: docs` the file lives at `<repo>/docs/TODO-Mn.md`; the heading
and markers are unchanged.

```markdown
# TODO-M1: <title>

> 对应 PLAN：PLAN.md §...　状态：待实现
> 程序阶段：P1　事实基准：YYYY-MM-DD
> 决策引用：D-...　前置：M0
> 执行者：todo/ops　验收：plan/main

## 0. 边界

- 做什么：
- 不做什么：
- 禁止改动：

### 0.1 影响文件

- **影响文件**：
  - `src/a.ts`
  - `tests/a.test.ts`

## 1. 任务

- T1：改什么 / 为什么 / 测试 / DoD
- T2：...

## 2. 测试计划

- **测试命令**：`npm test`
- **回归命令**：`npm test`（`lane_merge` 在合并后、提交前运行；失败会 abort）

## 3. 验收标准

- [ ] `npm test` 通过
- [ ] 新增场景覆盖
- [ ] 无越界文件

## 4. 证据要求

```text
evidence_run(command="npm test", ...)
```

## 5. 兼容性与回滚

## 6. 提交与交付
```

## Hard requirements

- H1 must be `# TODO-Mn: title` and match the filename.
- Status line `> 状态：...` or frontmatter `status:` must use a valid label.
- `- **影响文件**：` must exist and be non-empty; paths are repo-relative.
- `## 验收标准` needs at least one `- [ ]`.
- Do not use `## 影响文件` as a heading only; the parser expects the bold marker.
- Do not hand-edit status or acceptance records; use milestone tools.
