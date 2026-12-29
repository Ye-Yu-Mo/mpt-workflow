import {
  atom,
  Badge,
  Button,
  Callout,
  EmptyState,
  Heading,
  IconButton,
  Input,
  KeyValue,
  List,
  ListItem,
  plugin,
  read,
  RelativeTime,
  Row,
  set,
  Spinner,
  Stack,
  Tab,
  Table,
  Tabs,
  Text,
  Textarea,
  type PanelContext,
} from 'orca';
import type {
  ActionResult,
  DashboardData,
  DashboardSnapshot,
  SnapshotMessage,
  SnapshotQuestion,
  SnapshotRepo,
  SnapshotTimebox,
} from './protocol';

type Tone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger';

const snapshot = atom<DashboardSnapshot | null>(null);
const loading = atom(false);
const loadError = atom<string | null>(null);
const activeTab = atom('tab', 'status');
const actionBusy = atom<string | null>(null);
const actionMessage = atom<{ tone: Tone; title: string; text: string } | null>(null);
const confirmKey = atom<string | null>(null);
const answerDrafts = atom<Record<string, string>>({});
const resolutionDrafts = atom<Record<string, string>>({});

async function load(): Promise<void> {
  if (read(loading)) return;
  set(loading, true);
  set(loadError, null);
  set(actionMessage, null);
  try {
    const result = await plugin.request('dashboard.get');
    set(snapshot, result);
  } catch (e) {
    set(loadError, (e as Error).message || String(e));
  } finally {
    set(loading, false);
  }
}

async function runAction(key: string, call: () => Promise<ActionResult>): Promise<void> {
  if (read(actionBusy)) return;
  set(actionBusy, key);
  set(actionMessage, null);
  set(confirmKey, null);
  try {
    const res = await call();
    set(actionMessage, {
      tone: res.ok ? 'success' : 'danger',
      title: res.ok ? '操作成功' : '操作失败',
      text: res.message,
    });
    if (res.snapshot) set(snapshot, res.snapshot);
  } catch (e) {
    set(actionMessage, {
      tone: 'danger',
      title: '操作失败',
      text: (e as Error).message || String(e),
    });
  } finally {
    set(actionBusy, null);
  }
}

function ConfirmAction(props: {
  id: string;
  label: string;
  confirmLabel: string;
  busyKey: string;
  tone?: Tone;
  onConfirm: () => void;
}) {
  const pending = read(confirmKey) === props.id;
  const busy = read(actionBusy) === props.busyKey;
  const anyBusy = read(actionBusy) !== null;
  if (!pending) {
    return (
      <Button
        size="sm"
        variant="outline"
        disabled={anyBusy}
        onPress={() => set(confirmKey, props.id)}
      >
        {props.label}
      </Button>
    );
  }
  return (
    <Row gap="xs" align="center" wrap>
      <Button
        size="sm"
        tone={props.tone ?? 'danger'}
        disabled={busy}
        onPress={props.onConfirm}
      >
        {props.confirmLabel}
      </Button>
      <Button size="sm" variant="ghost" disabled={busy} onPress={() => set(confirmKey, null)}>
        取消
      </Button>
    </Row>
  );
}

export function setup(ctx: PanelContext): void {
  void load();
  const id = setInterval(() => {
    if (!read(loading)) void load();
  }, 15000);
  ctx.subscriptions.push({
    dispose: () => clearInterval(id),
  });
}

function snippet(value: string, max: number): string {
  const flat = value.replace(/\s+/g, ' ').trim();
  return flat.length > max ? flat.slice(0, max - 1) + '…' : flat;
}

function firstLine(value: string): string {
  return snippet((value || '').split('\n')[0] ?? '', 120);
}

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms)) return '?';
  const abs = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(abs / 3600);
  const m = Math.floor((abs % 3600) / 60);
  const s = abs % 60;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m`;
  return `${s}s`;
}

function messageTone(m: SnapshotMessage): Tone {
  if (m.blocking) return 'danger';
  if (m.status === 'failed') return 'danger';
  if (m.status === 'unread' || m.status === 'queued') return 'warning';
  if (m.status === 'acked') return 'success';
  return 'neutral';
}

function timeboxTone(state: string): Tone {
  if (state === 'overdue') return 'danger';
  if (state === 'at_risk') return 'warning';
  if (state === 'active') return 'accent';
  if (state === 'done') return 'success';
  return 'neutral';
}

function repoSummary(repo: SnapshotRepo): string {
  if (repo.current) return `${repo.current.id} ${repo.current.status}`;
  if (repo.total > 0 && repo.done === repo.total) return '全部完成';
  return '无活跃 M';
}

function StatusTab({ data }: { data: DashboardData }) {
  return (
    <Stack gap="md">
      {data.phases.length > 0 ? (
        <KeyValue
          label="阶段"
          items={data.phases.map((p) => ({
            label: p.id,
            value: `${p.title} · ${p.status}`,
          }))}
        />
      ) : null}
      {data.repos.length === 0 ? (
        <EmptyState title="没有仓库" icon="folder">
          <Text muted size="sm">
            .workflow/program.yaml 里还没有仓库。
          </Text>
        </EmptyState>
      ) : (
        <Table
          label="仓库状态"
          columns={[
            { key: 'repo', label: '仓库' },
            { key: 'current', label: '当前' },
            { key: 'progress', label: '进度', align: 'end' },
            { key: 'git', label: 'Git', hideBelow: 'md' },
          ]}
          rows={data.repos.map((repo) => ({
            key: repo.id,
            cells: {
              repo: repo.id,
              current: repoSummary(repo),
              progress: `${repo.done}/${repo.total}`,
              git: repo.branch
                ? `${repo.branch}@${repo.shortHead ?? ''}${repo.dirty ? ' dirty' : ''}`
                : '-',
            },
          }))}
          emptyText="没有仓库"
        />
      )}
    </Stack>
  );
}

function NextTab({ data }: { data: DashboardData }) {
  if (data.next.length === 0) {
    return (
      <EmptyState title="没有下一步" icon="check">
        <Text muted size="sm">
          当前没有待处理的 next 动作。
        </Text>
      </EmptyState>
    );
  }
  return (
    <List label="下一步">
      {data.next.map((n, i) => (
        <ListItem
          key={`${n.repo ?? ''}-${n.milestone ?? ''}-${i}`}
          title={`[${n.actor}] ${n.action}`}
          description={n.detail}
          icon={n.blocking ? 'warning' : 'next'}
        >
          <Row gap="xs" wrap>
            {n.repo ? <Badge tone="neutral">{n.repo}</Badge> : null}
            {n.milestone ? <Badge tone="accent">{n.milestone}</Badge> : null}
            {n.lane ? <Badge tone="neutral">{`lane ${n.lane}`}</Badge> : null}
            {n.blocking ? <Badge tone="danger">阻塞</Badge> : null}
          </Row>
        </ListItem>
      ))}
    </List>
  );
}

function InboxTab({ data }: { data: DashboardData }) {
  const anyBusy = read(actionBusy) !== null;
  return (
    <Stack gap="sm">
      <Text muted size="xs">
        用户收件箱 · {data.unread} 未读 · 共 {data.inboxTotal} 条
      </Text>
      {data.messages.length === 0 ? (
        <EmptyState title="没有消息" icon="bell">
          <Text muted size="sm">
            当前没有发往 user 的消息。
          </Text>
        </EmptyState>
      ) : (
        <List label="收件箱">
          {data.messages.map((m) => (
            <ListItem
              key={m.id}
              title={m.subject || m.id}
              description={`${m.from} → ${m.to} · ${m.kind || 'message'}`}
              icon="bell"
            >
              <Stack gap="xs">
                <Row gap="xs" wrap align="center">
                  <Badge tone={messageTone(m)}>{m.status || 'unknown'}</Badge>
                  {m.blocking ? <Badge tone="danger">blocking</Badge> : null}
                  {m.createdAt && Number.isFinite(Date.parse(m.createdAt)) ? (
                    <Text muted size="xs">
                      <RelativeTime at={Date.parse(m.createdAt)} format="short" />
                    </Text>
                  ) : null}
                </Row>
                {m.body ? (
                  <Text muted size="xs">
                    {snippet(m.body, 240)}
                  </Text>
                ) : null}
                {m.status !== 'canceled' ? (
                  <Row gap="xs" wrap align="center">
                    {m.status !== 'read' && m.status !== 'acked' ? (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={anyBusy}
                        onPress={() =>
                          void runAction(`read:${m.id}`, () =>
                            plugin.request('message.read', { id: m.id }),
                          )
                        }
                      >
                        标记已读
                      </Button>
                    ) : null}
                    {m.status !== 'acked' ? (
                      <ConfirmAction
                        id={`ack:${m.id}`}
                        label="确认收到"
                        confirmLabel="确认"
                        busyKey={`ack:${m.id}`}
                        tone="accent"
                        onConfirm={() =>
                          void runAction(`ack:${m.id}`, () =>
                            plugin.request('message.ack', { id: m.id }),
                          )
                        }
                      />
                    ) : null}
                  </Row>
                ) : null}
              </Stack>
            </ListItem>
          ))}
        </List>
      )}
    </Stack>
  );
}

function QuestionItem({ q }: { q: SnapshotQuestion }) {
  const where = `${q.repo ?? 'root'}${q.lane ? `/${q.lane}` : ''}`;
  const drafts = read(answerDrafts);
  const resolutions = read(resolutionDrafts);
  const answer = drafts[q.id] ?? '';
  const resolution = resolutions[q.id] ?? '';
  const busyKey = `answer:${q.id}`;
  const busy = read(actionBusy) === busyKey;
  const anyBusy = read(actionBusy) !== null;
  const canSubmit = q.status === 'open' && answer.trim().length > 0 && !anyBusy;
  return (
    <ListItem
      title={`${q.id} ${firstLine(q.context)}`}
      description={`${q.from} → ${q.to} · ${where}`}
      icon="info"
    >
      <Stack gap="xs">
        <Row gap="xs" wrap align="center">
          <Badge tone={q.status === 'open' ? 'warning' : 'accent'}>{q.status}</Badge>
          {q.blocking ? <Badge tone="danger">blocking</Badge> : null}
          {q.date ? (
            <Text muted size="xs">
              {q.date}
            </Text>
          ) : null}
        </Row>
        <Text size="xs">{snippet(q.context, 400)}</Text>
        {q.recommendation ? (
          <Text muted size="xs">
            建议: {snippet(q.recommendation, 240)}
          </Text>
        ) : null}
        {q.answer ? <Text size="xs">回答: {snippet(q.answer, 300)}</Text> : null}
        {q.resolution ? (
          <Text muted size="xs">
            结论: {snippet(q.resolution, 240)}
          </Text>
        ) : null}
        {q.status === 'open' ? (
          <Stack gap="xs">
            <Textarea
              label={`回答 ${q.id}`}
              value={answer}
              rows={3}
              placeholder="写下回答…"
              disabled={busy}
              onChange={(value) => set(answerDrafts, { ...read(answerDrafts), [q.id]: value })}
            />
            <Input
              label={`结论 ${q.id}（可选）`}
              value={resolution}
              placeholder="回写说明"
              disabled={busy}
              onChange={(value) =>
                set(resolutionDrafts, { ...read(resolutionDrafts), [q.id]: value })
              }
            />
            <Row gap="xs" align="center">
              <Button
                size="sm"
                disabled={!canSubmit}
                onPress={() =>
                  void runAction(busyKey, async () => {
                    const res = await plugin.request('question.answer', {
                      id: q.id,
                      answer: answer.trim(),
                      ...(resolution.trim() ? { resolution: resolution.trim() } : {}),
                    });
                    if (res.ok) {
                      const nextAnswers = { ...read(answerDrafts) };
                      delete nextAnswers[q.id];
                      set(answerDrafts, nextAnswers);
                      const nextResolutions = { ...read(resolutionDrafts) };
                      delete nextResolutions[q.id];
                      set(resolutionDrafts, nextResolutions);
                    }
                    return res;
                  })
                }
              >
                提交回答
              </Button>
            </Row>
          </Stack>
        ) : null}
      </Stack>
    </ListItem>
  );
}

function QuestionsTab({ data }: { data: DashboardData }) {
  if (data.questions.length === 0) {
    return (
      <EmptyState title="没有未闭合的问题" icon="check">
        <Text muted size="sm">
          问题板当前为空。
        </Text>
      </EmptyState>
    );
  }
  return (
    <Stack gap="sm">
      <Text muted size="xs">
        {data.questions.length} 个未闭合问题 · {data.blockingQuestions} 个阻塞
      </Text>
      <List label="问题">
        {data.questions.map((q) => (
          <QuestionItem key={q.id} q={q} />
        ))}
      </List>
    </Stack>
  );
}

function ApprovalsTab({ data }: { data: DashboardData }) {
  return (
    <Stack gap="sm">
      {data.staleApprovals > 0 ? (
        <Callout tone="warning" title="有过期审批" icon="warning">
          <Text size="xs">{data.staleApprovals} 个审批已过期，需要重新提交或清理。</Text>
        </Callout>
      ) : null}
      {data.approvals.length === 0 ? (
        <EmptyState title="没有待处理审批" icon="check">
          <Text muted size="sm">
            没有待审批的 commit 请求。
          </Text>
        </EmptyState>
      ) : (
        <List label="待处理审批">
          {data.approvals.map((a) => (
            <ListItem
              key={a.id}
              title={`${a.id} · ${a.message || '(无提交信息)'}`}
              description={`${[a.repo, a.milestone].filter(Boolean).join('/')} · ${a.requestedBy ?? '-'} · ${a.files} 个文件`}
              icon={a.stale ? 'warning' : 'check'}
            >
              <Stack gap="xs">
                <Row gap="xs" wrap align="center">
                  <Badge tone={a.stale ? 'warning' : a.approved ? 'success' : 'accent'}>
                    {a.stale ? 'stale' : a.approved ? '已批准' : '待批准'}
                  </Badge>
                  {a.createdAt && Number.isFinite(Date.parse(a.createdAt)) ? (
                    <Text muted size="xs">
                      <RelativeTime at={Date.parse(a.createdAt)} format="short" />
                    </Text>
                  ) : null}
                </Row>
                {a.stale && a.problem ? (
                  <Text muted size="xs">
                    {snippet(a.problem, 160)}
                  </Text>
                ) : null}
                {!a.stale ? (
                  <Row gap="xs" wrap align="center">
                    {!a.approved ? (
                      <ConfirmAction
                        id={`approve:${a.id}`}
                        label="批准提交"
                        confirmLabel="确认批准"
                        busyKey={`approve:${a.id}`}
                        tone="success"
                        onConfirm={() =>
                          void runAction(`approve:${a.id}`, () =>
                            plugin.request('approval.approve', { id: a.id }),
                          )
                        }
                      />
                    ) : null}
                    <ConfirmAction
                      id={`cancel:${a.id}`}
                      label="取消审批"
                      confirmLabel="确认取消"
                      busyKey={`cancel:${a.id}`}
                      tone="danger"
                      onConfirm={() =>
                        void runAction(`cancel:${a.id}`, () =>
                          plugin.request('approval.cancel', {
                            id: a.id,
                            reason: 'Orca 面板取消',
                          }),
                        )
                      }
                    />
                  </Row>
                ) : null}
              </Stack>
            </ListItem>
          ))}
        </List>
      )}
    </Stack>
  );
}

function TimeboxItem({ tb }: { tb: SnapshotTimebox }) {
  const dueMs = Date.parse(tb.dueAt);
  const active = tb.status === 'active';
  return (
    <ListItem title={tb.title || tb.id} description={`${tb.assigner} → ${tb.owner}`} icon="calendar">
      <Stack gap="xs">
        <Row gap="xs" wrap align="center">
          <Badge tone={timeboxTone(tb.state)}>{tb.state || tb.status}</Badge>
          {tb.extensionPending ? (
            <Badge tone="warning">{`延期申请 ${tb.extensionMinutes ?? '?'}min`}</Badge>
          ) : null}
          {Number.isFinite(dueMs) ? (
            <Text muted size="xs">
              截止 <RelativeTime at={dueMs} format="short" />
            </Text>
          ) : null}
        </Row>
        <Text muted size="xs">
          剩余 {formatDuration(tb.remainingMs)} · 窗口 {formatDuration(tb.windowSec * 1000)}
        </Text>
        {active ? (
          <Row gap="xs" wrap align="center">
            {tb.extensionPending ? (
              <>
                <ConfirmAction
                  id={`ext-approve:${tb.id}`}
                  label="批准延期"
                  confirmLabel="确认批准"
                  busyKey={`ext-approve:${tb.id}`}
                  tone="success"
                  onConfirm={() =>
                    void runAction(`ext-approve:${tb.id}`, () =>
                      plugin.request('timebox.approve-extension', {
                        id: tb.id,
                        approved: true,
                      }),
                    )
                  }
                />
                <ConfirmAction
                  id={`ext-deny:${tb.id}`}
                  label="拒绝延期"
                  confirmLabel="确认拒绝"
                  busyKey={`ext-deny:${tb.id}`}
                  tone="danger"
                  onConfirm={() =>
                    void runAction(`ext-deny:${tb.id}`, () =>
                      plugin.request('timebox.approve-extension', {
                        id: tb.id,
                        approved: false,
                        note: '延期未批准，请立即回报卡点',
                      }),
                    )
                  }
                />
              </>
            ) : null}
            <ConfirmAction
              id={`extend:${tb.id}`}
              label="延长 5 分钟"
              confirmLabel="确认延长"
              busyKey={`extend:${tb.id}`}
              tone="accent"
              onConfirm={() =>
                void runAction(`extend:${tb.id}`, () =>
                  plugin.request('timebox.extend', {
                    id: tb.id,
                    minutes: 5,
                    reason: 'Orca 面板延长',
                  }),
                )
              }
            />
            <ConfirmAction
              id={`done:${tb.id}`}
              label="标记完成"
              confirmLabel="确认完成"
              busyKey={`done:${tb.id}`}
              tone="success"
              onConfirm={() =>
                void runAction(`done:${tb.id}`, () =>
                  plugin.request('timebox.done', { id: tb.id }),
                )
              }
            />
          </Row>
        ) : null}
      </Stack>
    </ListItem>
  );
}

function TimeboxesTab({ data }: { data: DashboardData }) {
  if (data.timeboxes.length === 0) {
    return (
      <EmptyState title="没有时间盒" icon="calendar">
        <Text muted size="sm">
          当前没有分配过时间盒。
        </Text>
      </EmptyState>
    );
  }
  return (
    <List label="时间盒">
      {data.timeboxes.map((tb) => (
        <TimeboxItem key={tb.id} tb={tb} />
      ))}
    </List>
  );
}

function activeTimeboxes(data: DashboardData): number {
  return data.timeboxes.filter((tb) => tb.status === 'active').length;
}

function DashboardView({ data }: { data: DashboardData }) {
  const tab = read(activeTab);
  const message = read(actionMessage);
  const generatedMs = Date.parse(data.generatedAt);
  return (
    <Stack gap="md">
      <Row gap="xs" wrap align="center">
        <Badge tone={data.unread > 0 ? 'warning' : 'neutral'}>{`${data.unread} 未读`}</Badge>
        <Badge
          tone={
            data.blockingQuestions > 0 ? 'danger' : data.questions.length > 0 ? 'warning' : 'neutral'
          }
        >{`${data.questions.length} 问题`}</Badge>
        <Badge
          tone={
            data.staleApprovals > 0 ? 'warning' : data.approvals.length > 0 ? 'accent' : 'neutral'
          }
        >{`${data.approvals.length} 审批`}</Badge>
        <Badge tone={activeTimeboxes(data) > 0 ? 'accent' : 'neutral'}>{`${activeTimeboxes(data)} 时间盒`}</Badge>
      </Row>
      {message ? (
        <Callout
          tone={message.tone}
          title={message.title}
          icon={message.tone === 'success' ? 'check' : 'warning'}
        >
          <Text size="xs">{message.text}</Text>
        </Callout>
      ) : null}
      <Tabs label="mpt-workflow 视图" value={tab} onChange={(value) => set(activeTab, value)}>
        <Tab value="status" label="状态" icon="layers">
          <StatusTab data={data} />
        </Tab>
        <Tab value="next" label="下一步" icon="next">
          <NextTab data={data} />
        </Tab>
        <Tab value="inbox" label="收件箱" icon="bell">
          <InboxTab data={data} />
        </Tab>
        <Tab value="questions" label="问题" icon="info">
          <QuestionsTab data={data} />
        </Tab>
        <Tab value="approvals" label="审批" icon="check">
          <ApprovalsTab data={data} />
        </Tab>
        <Tab value="timeboxes" label="时间盒" icon="calendar">
          <TimeboxesTab data={data} />
        </Tab>
      </Tabs>
      {data.errors.length > 0 ? (
        <Callout tone="warning" title="部分数据读取失败" icon="warning">
          <Text size="xs">{data.errors.join('\n')}</Text>
        </Callout>
      ) : null}
      <Row justify="between" align="center" gap="sm">
        {Number.isFinite(generatedMs) ? (
          <Text muted size="xs">
            更新于 <RelativeTime at={generatedMs} format="short" />
          </Text>
        ) : (
          <Text muted size="xs">
            更新于 -
          </Text>
        )}
        <Text muted size="xs" truncate>
          {data.root}
        </Text>
      </Row>
    </Stack>
  );
}

export default function Panel() {
  const snap = read(snapshot);
  const busy = read(loading);
  const error = read(loadError);
  const data = snap && snap.ok ? snap : null;
  const failure = error || (snap && !snap.ok ? snap.error : null);
  return (
    <Stack gap="md">
      <Row justify="between" align="center" gap="sm">
        <Stack gap="none">
          <Heading level={2}>mpt-workflow</Heading>
          {data ? (
            <Text muted size="xs" truncate>
              {data.program} · {data.root}
            </Text>
          ) : null}
        </Stack>
        <Row gap="xs" align="center">
          {busy ? <Spinner label="加载中" labelHidden /> : null}
          <IconButton
            icon="refresh"
            label="刷新"
            tooltip="刷新 mpt-workflow 数据"
            disabled={busy}
            onPress={() => void load()}
          />
        </Row>
      </Row>
      {failure ? (
        <Callout tone="danger" title="无法读取" icon="warning">
          <Text size="sm">{failure}</Text>
        </Callout>
      ) : null}
      {data ? (
        <DashboardView data={data} />
      ) : !failure ? (
        <EmptyState title="加载中" icon="layers">
          <Spinner label="加载中" labelHidden />
        </EmptyState>
      ) : null}
    </Stack>
  );
}
