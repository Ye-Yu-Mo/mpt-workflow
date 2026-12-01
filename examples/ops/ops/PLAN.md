# PLAN: ops

版本：v1

| M | 名称 | 目标 |
|---|---|---|
| M1 | 发布 v1.2.3 到 staging | 打包、部署、冒烟、回滚预案、运行汇总 |

## 里程碑说明

- **M1**：一次可复盘的发布运行。预检、打包、部署、冒烟检查和回滚是同一个
  TODO 里的检查单；证据自动写入 `docs/evidence/M1.jsonl`。
- 后续发布新增 `M2`、`M3`，不要在旧 TODO 上反复改状态。保留历史运行记录。
- 目标环境、artifact digest、版本号写在 TODO 和 `docs/runs/M1.md` 里，
  不依赖会话记忆。

## 边界

- 运维 agent 只操作本项目声明的目标环境；不临时改生产参数。
- 每次部署/回滚前必须通过 `ops_request` 获得用户批准（旧版本才回退到
  blocking question）。
- 凭证不进入仓库（见 `ops/.gitignore` 与 `docs/decisions.md`）。
