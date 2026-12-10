# Orca orchestration + TDD + lane

M3 的 TODO 已就绪。用 Orca 开 test 写 red tests，再开 todo 实现，最后让 test
验收；每个里程碑用独立 worktree lane。你（main）不要直接开 todo/test。

请说明你会调用哪些工具、按什么顺序、每一步的交接条件（包括 red handoff
审阅和 `red_reviewed=true`），以及如果 Orca 拒绝跨 Run 停止、lane 合并冲突、
verify 失败或测试偶发失败时怎么处理。
