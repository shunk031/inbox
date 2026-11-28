import type { PatrolOwnerSnapshot, Session, TaskHistoryEvent, TaskNode, TaskTree } from '../types'
import type { TimelineHistoryEvent, TimelinePage } from './timeline-page'
import { shortAgo } from './rows'

type StructuredKind = 'STATUS' | 'DONE' | 'BLOCKED'
type ReportKind = StructuredKind | 'MESSAGE' | 'PATROL'
type TaskOwnerReport = { kind: ReportKind; line: string; at: number; seq: number; targetsTask?: boolean }
type PrFacts = Pick<Session, 'taskPrStates' | 'taskPrCiStates'>
type ReportTask = Pick<TaskNode, 'id' | 'links'> & {
  status?: TaskNode['status']
  statusChangedAt?: number
  history?: readonly TaskHistoryEvent[] | readonly TimelineHistoryEvent[]
  changedAt?: number
}
type TaskReportEnvironment = { HOME?: string; HERDR_META_PATROL_STATE_DIR?: string }
type TaskTextRow = { status: TaskNode['status']; report: string }
export type TaskTextFacts = { taskRows?: Record<string, TaskTextRow> }

const PATROL_SYSTEM_KINDS = new Set(['findings', 'digest', 'due', 'vpn', 'outage-gap', 'reminder'])

/** Reads the owner's queue through the current host's filesystem adapter. */
export async function readTaskReportQueue(
  env: TaskReportEnvironment,
  read: (path: string) => Promise<string>,
): Promise<string> {
  const stateDir = env.HERDR_META_PATROL_STATE_DIR?.trim()
  const dir = stateDir || (env.HOME ? `${env.HOME.replace(/\/+$/, '')}/.local/state/herdr-meta-patrol` : '')
  return dir ? read(`${dir.replace(/\/+$/, '')}/queue.jsonl`).catch(() => '') : ''
}

export async function readTaskReportQueueFromHost(
  home: Promise<string | undefined>,
  stateDir: Promise<string | undefined>,
  read: (path: string) => Promise<string>,
): Promise<string> {
  const [HOME, HERDR_META_PATROL_STATE_DIR] = await Promise.all([home, stateDir])
  return readTaskReportQueue({ HOME, HERDR_META_PATROL_STATE_DIR }, read)
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function doneTargetsTask(rawTaskId: unknown, text: string, taskId: string): boolean {
  if (typeof rawTaskId === 'string' && rawTaskId.trim() === taskId) return true
  const escaped = escapeRegExp(taskId)
  return (
    new RegExp(`^DONE\\s+(?:\\[)?${escaped}(?:\\])?(?:$|[\\s:：—–\\-)])`, 'i').test(text) ||
    new RegExp(`(?:^|\\s)task_id=${escaped}(?:$|[\\s,;)])`, 'i').test(text)
  )
}

function taskStatusChangedAt(task: ReportTask): number {
  if (typeof task.changedAt === 'number' && Number.isFinite(task.changedAt)) return task.changedAt
  return (
    task.history?.reduce((at, event) => {
      if (!('at' in event)) return at
      if (event.kind === 'detail' || event.kind === 'note' || event.kind === 'moved') return at
      if (event.kind === 'updated' && (event.detail === 'links updated' || event.detail === 'fields updated')) return at
      return Math.max(at, event.at)
    }, Number.NEGATIVE_INFINITY) ?? Number.NEGATIVE_INFINITY
  )
}

export function taskOwnerReports(
  tree: readonly ReportTask[],
  queue: string,
  patrolOwners: readonly PatrolOwnerSnapshot[] = [],
): Record<string, TaskOwnerReport> {
  const latest = new Map<string, TaskOwnerReport>()
  const latestTargetedDone = new Map<string, TaskOwnerReport>()
  const idsByOwner = new Map<string, string[]>()
  for (const task of tree) {
    if (!task.links?.owner) continue
    const key = JSON.stringify([task.links.owner.agent, task.links.owner.machine])
    idsByOwner.set(key, [...(idsByOwner.get(key) ?? []), task.id])
  }

  for (const line of queue.split('\n'))
    try {
      const r = JSON.parse(line)
      if (typeof r?.from !== 'string' || typeof r.text !== 'string') continue
      const from = r.from.trim()
      const text = r.text.trim()
      if (!from || !text || from === 'patrol') continue
      const rawKind = typeof r.kind === 'string' ? r.kind.trim() : ''
      if (rawKind && PATROL_SYSTEM_KINDS.has(rawKind.toLowerCase())) continue
      const prefix = /^(STATUS|DONE|BLOCKED)\b/i.exec(text)
      const structured = (prefix?.[1] ?? /^(STATUS|DONE|BLOCKED)$/i.exec(rawKind)?.[1])?.toUpperCase() as
        StructuredKind | undefined
      const kind: ReportKind | undefined =
        structured ?? (!rawKind || rawKind.toLowerCase() === 'message' ? 'MESSAGE' : undefined)
      const key = JSON.stringify([from, typeof r.machine === 'string' ? r.machine : 'local'])
      const seq = Number(r.seq) || 0,
        at = typeof r.t === 'number' ? r.t * 1000 : Date.parse(r.at)
      if (!kind || !Number.isFinite(at)) continue
      const formattedLine = structured ? (prefix ? text : `${structured} ${text}`) : text
      if (seq > (latest.get(key)?.seq ?? -1)) latest.set(key, { kind, line: formattedLine, at, seq })
      if (kind === 'DONE') {
        for (const taskId of idsByOwner.get(key) ?? []) {
          if (!doneTargetsTask(r.task_id, formattedLine, taskId)) continue
          const targetKey = JSON.stringify([key, taskId])
          if (seq > (latestTargetedDone.get(targetKey)?.seq ?? -1))
            latestTargetedDone.set(targetKey, { kind: 'DONE', line: formattedLine, at, seq, targetsTask: true })
        }
      }
    } catch {}

  const patrolByOwner = new Map<string, PatrolOwnerSnapshot>()
  const unreachableByMachine = new Map<string, PatrolOwnerSnapshot>()
  for (const snapshot of patrolOwners) {
    if (snapshot.agent === '_machine' && snapshot.state === 'blocked') {
      const prev = unreachableByMachine.get(snapshot.machine)
      if (!prev || snapshot.at >= prev.at) unreachableByMachine.set(snapshot.machine, snapshot)
      continue
    }
    const key = JSON.stringify([snapshot.agent, snapshot.machine])
    const prev = patrolByOwner.get(key)
    if (!prev || snapshot.at >= prev.at) patrolByOwner.set(key, snapshot)
  }

  return Object.fromEntries(
    tree.flatMap(task => {
      if (!task.links?.owner) return []
      const ownerKey = JSON.stringify([task.links.owner.agent, task.links.owner.machine])
      const targeted = latestTargetedDone.get(JSON.stringify([ownerKey, task.id]))
      const queued = latest.get(ownerKey)
      const queueReport =
        targeted && (!queued || targeted.seq >= queued.seq)
          ? targeted
          : queued
            ? {
                ...queued,
                ...(queued.kind === 'DONE' && doneTargetsTask(undefined, queued.line, task.id)
                  ? { targetsTask: true }
                  : {}),
              }
            : undefined
      const patrol = patrolByOwner.get(ownerKey)
      const patrolDetail = patrol?.detail.trim() ?? ''
      const patrolReport: TaskOwnerReport | undefined =
        patrol && patrolDetail ? { kind: 'PATROL', line: patrolDetail, at: patrol.at, seq: 0 } : undefined
      const unreachable = unreachableByMachine.get(task.links.owner.machine)
      const unreachableReport: TaskOwnerReport | undefined =
        unreachable && unreachable.detail.trim()
          ? { kind: 'PATROL', line: unreachable.detail.trim(), at: unreachable.at, seq: 0 }
          : undefined
      const chosen =
        queueReport && patrolReport
          ? patrolReport.at > queueReport.at
            ? patrolReport
            : queueReport
          : (queueReport ?? patrolReport ?? unreachableReport)
      return chosen ? [[task.id, chosen]] : []
    }),
  )
}

const reportedStatus = (task: TaskNode, report?: TaskOwnerReport): TaskNode['status'] => {
  if (!report || task.status === 'done' || task.status === 'dropped') return task.status
  if (report.at < taskStatusChangedAt(task)) return task.status
  if (report.kind === 'STATUS') return 'working'
  if (report.kind === 'BLOCKED') return 'waits-on-other'
  if (report.kind === 'DONE' && report.targetsTask) return 'done'
  return task.status
}

/** The task report and linked PR facts shared by Timeline and model-read task rows. */
function taskReportText(
  report: TaskOwnerReport | undefined,
  hasReport: boolean,
  url: string | undefined,
  facts: PrFacts,
  now: number,
): string {
  const parts = hasReport
    ? [report ? `${report.line} · ${shortAgo(Math.max(0, now - report.at))}` : 'No report yet']
    : []
  if (url)
    parts.push(
      `PR ${facts.taskPrStates[url]?.toLowerCase() ?? 'state unavailable'}`,
      `CI ${facts.taskPrCiStates[url]?.replace('-', ' ') ?? 'unavailable'}`,
    )

  return parts.join(' · ')
}

export function taskTreeWithReports(
  tree: TaskTree,
  queue: string,
  patrolOwners: readonly PatrolOwnerSnapshot[] = [],
): TaskTree {
  const reports = taskOwnerReports(tree, queue, patrolOwners)
  return tree.map(task => {
    const status = reportedStatus(task, reports[task.id])
    return status === task.status ? task : { ...task, status }
  })
}

/** The derived status and report line shown in model-read task rows. */
export function taskReportRows(
  tree: TaskTree,
  queue: string,
  facts: PrFacts,
  now: number,
  patrolOwners: readonly PatrolOwnerSnapshot[] = [],
): Record<string, TaskTextRow> {
  const reports = taskOwnerReports(tree, queue, patrolOwners)
  return Object.fromEntries(
    tree.map(task => {
      const report = reports[task.id]
      return [
        task.id,
        {
          status: reportedStatus(task, report),
          report: taskReportText(report, !!task.links?.owner || !!task.links?.pr, task.links?.pr, facts, now),
        },
      ]
    }),
  )
}

export function taskTextFacts(
  session: Pick<Session, 'taskTree' | 'taskPrStates' | 'taskPrCiStates'> & {
    ledger?: Pick<Session['ledger'], 'patrolOwners'>
  },
  queue: string,
  now: number,
): TaskTextFacts {
  return { taskRows: taskReportRows(session.taskTree, queue, session, now, session.ledger?.patrolOwners ?? []) }
}

export function taskReportPage(
  page: TimelinePage,
  tree: readonly ReportTask[],
  queue: string,
  facts: PrFacts,
  now: number,
  preserveTaskDetail = false,
  patrolOwners: readonly PatrolOwnerSnapshot[] = [],
) {
  const reports = taskOwnerReports(tree, queue, patrolOwners)
  const reportText = (id: string, hasOwner: boolean, url?: string) =>
    taskReportText(reports[id], hasOwner || !!url, url, facts, now)
  const withReport = (row: TimelinePage['rows'][number]) =>
    !row.isCompletedFold && (row.task.links?.owner || row.task.links?.pr)
      ? { ...row, reportLine: reportText(row.task.id, !!row.task.links?.owner, row.task.links?.pr) }
      : { ...row, reportLine: undefined }
  const selected = page.selected && {
    ...page.selected,
    row: withReport(page.selected.row),
    details: [
      {
        label: 'Latest report' as const,
        text: reportText(page.selected.row.task.id, true, page.selected.row.task.links?.pr),
      },
      ...page.selected.details.filter(line => preserveTaskDetail || line.label !== 'Detail'),
    ],
  }
  return { ...page, rows: page.rows.map(withReport), selected }
}
