import { expect, test } from 'claude-code/testing'
import { readTaskReportQueue, taskOwnerReports, taskReportPage, taskTreeWithReports } from '../hooks/task-report'
import type { TaskTree } from '../types'

const owner = (id: string, agent: string, machine = 'local') => ({ id, links: { owner: { agent, machine } } })
const tree = (agent: string, machine = 'local'): TaskTree => [owner('task', agent, machine)] as never
const queue = (...records: object[]) => records.map(record => JSON.stringify(record)).join('\n')

test('reads the configured queue through the host adapter and treats a missing file as empty', async () => {
  const paths: string[] = []
  const result = await readTaskReportQueue({ HERDR_META_PATROL_STATE_DIR: '/fixture/state/' }, async path => {
    paths.push(path)
    throw new Error('missing fixture')
  })
  expect(result).toBe('')
  expect(paths).toEqual(['/fixture/state/queue.jsonl'])
  expect(await readTaskReportQueue({}, async () => 'unexpected')).toBe('')
})

test('selects the newest report for each exact owner and machine', () => {
  const owners = ['worker', 'worker', 'closer', 'nobody'].map((agent, i) => ({
    id: ['local', 'gpu', 'done', 'absent'][i],
    links: { owner: { agent, machine: i === 1 ? 'gpu-a' : 'local' } },
  })) as TaskTree
  const events = queue(
    { seq: 1, t: 120, from: 'worker', text: 'STATUS first' },
    { seq: 4, t: 150, from: 'worker', machine: 'gpu-a', text: 'DONE gpu' },
    { seq: 1, t: 120, from: 'closer', text: 'STATUS started' },
    { seq: 2, t: 130, from: 'closer', kind: 'DONE', text: 'finished' },
    { seq: 5, t: 160, from: 'outsider', text: 'BLOCKED unrelated' },
  )
  const reports = taskOwnerReports(owners, events)
  expect([reports.local?.line, reports.gpu?.line]).toEqual(['STATUS first', 'DONE gpu'])
  expect([reports.done?.kind, reports.absent]).toEqual(['DONE', undefined])
  owners[0]!.status = 'queued'
  expect(taskTreeWithReports(owners, events)[0]?.status).toBe('working')
})

test('an open linked PR shows its CI in the Timeline row and detail', () => {
  const pr = 'https://github.com/example/project/pull/13'
  const row = { task: { id: 'task', links: { pr } }, statusLabel: 'Not started', isCompletedFold: false }
  const ownerRow = { task: owner('unreported', 'worker'), isCompletedFold: false }
  const result = taskReportPage(
    { rows: [row, ownerRow], selected: { row, details: [] } } as never,
    tree('worker'),
    '',
    { taskPrStates: { [pr]: 'OPEN' }, taskPrCiStates: { [pr]: 'passing' } } as never,
    1_000,
  )
  expect(result.rows[0]?.reportLine).toBe('No report yet · PR open · CI passing')
  expect(result.rows[1]?.reportLine).toBe('No report yet')
  expect(result.selected?.details[0]).toEqual({ label: 'Latest report', text: 'No report yet · PR open · CI passing' })
})

test('an older report stays visible with its age while keeping saved status unchanged', () => {
  const task = {
    ...owner('task', 'worker'),
    status: 'queued',
    history: [{ at: 20_000, source: 'agent', kind: 'updated' }],
  }
  const events = queue({ seq: 1, t: 19, from: 'worker', text: 'STATUS stale report' })
  const row = { task, isCompletedFold: false }
  const result = taskReportPage(
    { rows: [row], selected: { row, details: [] } } as never,
    [task] as never,
    events,
    { taskPrStates: {}, taskPrCiStates: {} } as never,
    30_000,
  )
  expect(result.rows[0]?.reportLine).toBe('STATUS stale report · now')
  expect(result.selected?.details[0]).toEqual({ label: 'Latest report', text: 'STATUS stale report · now' })
  expect(taskTreeWithReports([task] as never, events)[0]?.status).toBe('queued')
})

test('picks up plain root messages, ignores patrol system lines, and only auto-completes targeted DONE', () => {
  const tasks = [
    { ...owner('umbrella', 'root-a'), status: 'working', history: [{ at: 1_000, source: 'agent', kind: 'created' }] },
    { ...owner('sub-item', 'root-b'), status: 'working', history: [{ at: 1_000, source: 'agent', kind: 'created' }] },
    { ...owner('remote-item', 'korch', 'gpu-box'), status: 'working', history: [] },
  ] as TaskTree
  const events = queue(
    { seq: 1, t: 10, kind: 'findings', from: 'patrol', text: 'system notice' },
    { seq: 2, t: 11, kind: 'message', from: 'root-a', text: 'DONE unrelated cleanup finished' },
    { seq: 3, t: 12, kind: 'message', from: 'root-b', text: 'DONE sub-item: shipped cleanly' },
    { seq: 4, t: 13, kind: 'message', from: 'root-a', text: 'root-a: waiting on CI rerun' },
  )
  const patrolOwners = [
    {
      machine: 'gpu-box',
      agent: 'korch',
      state: 'done' as const,
      detail: '2 · Waiting on user choice',
      at: 20_000,
      feedSource: '/feeds/herdr-gpu-box.json',
    },
  ]
  const reports = taskOwnerReports(tasks, events, patrolOwners)
  expect(reports.umbrella?.line).toBe('root-a: waiting on CI rerun')
  expect(reports['sub-item']?.targetsTask).toBe(true)
  expect(reports['remote-item']?.line).toBe('2 · Waiting on user choice')

  const derived = taskTreeWithReports(tasks, events, patrolOwners)
  expect(derived.map(t => [t.id, t.status])).toEqual([
    ['umbrella', 'working'],
    ['sub-item', 'done'],
    ['remote-item', 'working'],
  ])

  const untargetedDone = queue({ seq: 5, t: 15, kind: 'message', from: 'root-a', text: 'DONE small subtask' })
  expect(taskTreeWithReports(tasks, untargetedDone)[0]?.status).toBe('working')

  // Newer patrol snapshot must not shadow an existing queue report or revert derived status.
  const newerPatrol = [
    {
      machine: 'local',
      agent: 'root-b',
      state: 'idle' as const,
      detail: 'Stale patrol summary',
      at: 99_000,
      feedSource: '/feeds/herdr-local.json',
    },
  ]
  expect(taskOwnerReports(tasks, events, newerPatrol)['sub-item']?.line).toBe('DONE sub-item: shipped cleanly')
  expect(taskTreeWithReports(tasks, events, newerPatrol).find(t => t.id === 'sub-item')?.status).toBe('done')

  // Explicit same-status task update supersedes an older BLOCKED report.
  const blockedQueue = queue({ seq: 6, t: 10, kind: 'message', from: 'root-a', text: 'BLOCKED waiting on input' })
  const reconfirmed = {
    ...tasks[0]!,
    history: [
      { at: 1_000, source: 'agent' as const, kind: 'created' as const },
      { at: 20_000, source: 'agent' as const, kind: 'updated' as const },
    ],
  }
  expect(taskTreeWithReports([tasks[0]!], blockedQueue)[0]?.status).toBe('waits-on-other')
  expect(taskTreeWithReports([reconfirmed], blockedQueue)[0]?.status).toBe('working')

  // Queue rotation (lower seq with newer timestamp) and unsequenced (seq === 0) records still win.
  const rotated = queue(
    { seq: 50, t: 100, kind: 'message', from: 'root-a', text: 'STATUS old before rotation' },
    { seq: 1, t: 200, kind: 'message', from: 'root-a', text: 'STATUS after rotation' },
    { t: 250, kind: 'message', from: 'root-a', text: 'STATUS unsequenced newest' },
  )
  expect(taskOwnerReports([tasks[0]!], rotated).umbrella?.line).toBe('STATUS unsequenced newest')

  // Hyphenated task-ID prefix does not falsely match a shorter prefix task ID.
  const prefixTasks = [
    { ...owner('sub', 'root-b'), status: 'working', history: [{ at: 1_000, source: 'agent', kind: 'created' }] },
    { ...owner('sub-item', 'root-b'), status: 'working', history: [{ at: 1_000, source: 'agent', kind: 'created' }] },
  ] as TaskTree
  const prefixDone = queue({ seq: 1, t: 20, kind: 'message', from: 'root-b', text: 'DONE sub-item: shipped' })
  expect(taskTreeWithReports(prefixTasks, prefixDone).map(t => [t.id, t.status])).toEqual([
    ['sub', 'working'],
    ['sub-item', 'done'],
  ])

  // Queue records with from === "meta" (case-insensitive) never attach to or promote meta-owned tasks.
  const metaTasks = [
    { ...owner('meta-task', 'meta'), status: 'queued', history: [{ at: 1_000, source: 'agent', kind: 'created' }] },
  ] as TaskTree
  const spoofedMeta = queue(
    { seq: 1, t: 20, kind: 'message', from: 'meta', text: 'STATUS: misrouted worker update' },
    { seq: 2, t: 30, kind: 'message', from: 'META', text: 'BLOCKED: misrouted uppercase' },
  )
  expect(taskOwnerReports(metaTasks, spoofedMeta)).toEqual({})
  expect(taskTreeWithReports(metaTasks, spoofedMeta)[0]?.status).toBe('queued')
})
