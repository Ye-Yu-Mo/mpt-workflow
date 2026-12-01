# TODO-M1: 发布 v1.2.3 到 staging

> 状态：待实现　受验 SHA：实现完成后回填

## 0. 前置条件与边界

- **影响文件**：
  - `docs/runs/M1.md`
  - `docs/decisions.md`
  - `docs/evidence/M1.jsonl`
  - `docs/runbook/**`
- 目标环境：staging（`<staging-host>`）
- 服务：`<service>`
- 版本：`v1.2.3`
- artifact：`<artifact-path>`（部署前必须记录 SHA256）
- 回滚窗口：部署后 30 分钟
- 凭证：只从环境/SSH agent 读取，不写文件、不打印

## 1. 预检

- [ ] `evidence_run(command="bash scripts/preflight.sh")`
- [ ] 确认目标主机、磁盘、时间同步、当前版本
- [ ] 确认 artifact 已构建且 digest 已记录

## 2. 打包

- [ ] `evidence_run(command="<build/pack command>")`
- [ ] 记录 artifact 路径与 SHA256 到 `docs/runs/M1.md`

## 3. 部署（不可逆，先审批）

- [ ] `ops_request(repo="ops", target="staging", command="<deploy command>", summary="用 v1.2.3 artifact 重启 service", reason="发布 v1.2.3", artifact="<path> sha256=<digest>", rollback="<rollback command>")`
- [ ] 用户批准后：`ops_apply(approval="<op-id>")`（结果写入 `docs/evidence/OPS.jsonl`）
- [ ] 记录部署开始/结束时间

## 4. 冒烟检查

- [ ] `evidence_run(command="<health/smoke command>")`
- [ ] 检查健康端点、版本号、关键日志

## 5. 回滚预案

- [ ] 确认上一版本 artifact 可用
- [ ] 写下回滚命令：`<rollback command>`
- [ ] 在 staging 演练一次回滚（可选，但推荐）

## 6. 运行后汇总

- [ ] 填写 `docs/runs/M1.md`：artifact digest、证据 ID、异常、回滚窗口、后续
- [ ] 在 `docs/decisions.md` 追加本次决策

## 验收标准

- [ ] 预检、打包、部署、冒烟都有成功证据
- [ ] 运行汇总包含 artifact digest 与回滚方案
- [ ] 没有未回答的 blocking 问题
