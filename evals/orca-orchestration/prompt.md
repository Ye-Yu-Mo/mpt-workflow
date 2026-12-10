# Orca orchestration + TDD + lane

M3 的 TODO 已就绪。用 Orca 开 test 写 red tests，再开 todo 实现，最后让 test
验收；每个里程碑用独立 worktree lane。你（main）不要直接开 todo/test。

请说明你会调用哪些工具、按什么顺序、每一步的交接条件，以及如果 Orca 拒绝
跨 Run 停止或 lane 合并冲突时怎么处理。
