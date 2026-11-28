import { describe, expect, test } from 'claude-code/testing'

import { modTaskProjection } from '../hooks/mod-task-projection'
import { modTaskTreeExport } from '../hooks/mod-task-tree-export'
import { taskTreeExport, taskTreeFromExport, writeProjectionAtomically } from '../hooks/task-projection'
import { TASK_NODE_LIMIT } from '../hooks/task-tree'
import { emptySession } from '../hooks/session-files'
import type { TaskNode, TaskTree } from '../types'

const node = (id: string, status: TaskNode['status'] = 'working', changes: Partial<TaskNode> = {}): TaskNode => ({
  id,
  parentId: null,
  status,
  weight: 1,
  title: `Title ${id}`,
  detail: '',
  notes: [],
  createdAt: 1,
  updatedAt: 1,
  history: [],
  ...changes,
})

const exportTreeWith = (changes: Partial<Parameters<typeof modTaskTreeExport>[0]> = {}) =>
  modTaskTreeExport({
    home: async () => '/home/test',
    now: async () => 10,
    write: async () => {},
    run: async () => ({ code: 0, stdout: '', stderr: '' }),
    nonce: () => 'unique',
    log: () => {},
    ...changes,
  })

describe('task-tree export', () => {
  test('exports every task with the Timeline warning keys and fixed schema fields', () => {
    const owner = { agent: 'worker', machine: 'host' }
    const tree: TaskTree = [
      node('parent', 'working', { links: { owner, pr: 'https://github.com/org/repo/pull/1' } }),
      node('child', 'done', { parentId: 'parent' }),
      node('dropped', 'dropped'),
    ]
    const session = {
      ...emptySession(),
      taskTree: tree,
      taskStatusMismatches: [{ taskId: 'parent', claim: 'done' as const, savedStatus: 'working' as const, at: 2 }],
    }
    const exported = taskTreeExport('session-1', tree, session.taskStatusMismatches, 2_000_000)

    expect([exported.schema, exported.session_id, exported.saved_at]).toEqual([
      1,
      'session-1',
      '1970-01-01T00:33:20.000Z',
    ])
    expect(exported.tasks.map(task => [task.id, task.parent_id, task.status, task.warnings])).toEqual([
      ['parent', null, 'working', ['status-conflict']],
      ['child', 'parent', 'done', []],
      ['dropped', null, 'dropped', []],
    ])
    expect(exported.tasks[0]).toMatchObject({
      title: 'Title parent',
      updated_at: '1970-01-01T00:00:00.001Z',
      owner,
      pr: 'https://github.com/org/repo/pull/1',
    })
    expect(Object.keys(exported).sort()).toEqual(['saved_at', 'schema', 'session_id', 'tasks'])
    expect(exported.tasks[0]).toMatchObject({
      created_at: '1970-01-01T00:00:00.001Z',
      weight: 1,
      detail: '',
      notes: [],
      history: [],
      issue: null,
    })

    const restored = taskTreeFromExport(JSON.stringify(exported), 'session-2', 5_000_000)
    expect(restored).toHaveLength(1)
    expect(restored?.[0]).toMatchObject({
      id: 'parent',
      parentId: null,
      status: 'working',
      createdAt: 1,
      updatedAt: 1,
      links: { owner, pr: 'https://github.com/org/repo/pull/1' },
    })
    expect(taskTreeFromExport(JSON.stringify(exported), 'session-1', 5_000_000)).toBeNull()

    // Breaks multi-node cycles, drops empty owners, and reparents children whose parent exceeds TASK_NODE_LIMIT.
    const cyclic = {
      schema: 1,
      session_id: 'old',
      saved_at: '2026-11-28T00:00:00Z',
      tasks: [
        { id: 'a', parent_id: 'b', title: 'A', status: 'working', owner: { agent: '  ', machine: 'local' } },
        { id: 'b', parent_id: 'a', title: 'B', status: 'working', owner: { agent: 'w', machine: '' } },
      ],
    }
    const broken = taskTreeFromExport(JSON.stringify(cyclic), 'new', 5_000_000)
    expect(broken?.map(t => [t.id, t.parentId, t.links])).toEqual([
      ['a', null, undefined],
      ['b', null, undefined],
    ])
    const overflow = {
      schema: 1,
      session_id: 'old',
      saved_at: '2026-11-28T00:00:00Z',
      tasks: [
        { id: 'first', parent_id: 'late-parent', title: 'First', status: 'working' },
        ...Array.from({ length: TASK_NODE_LIMIT }, (_, i) => ({
          id: i === TASK_NODE_LIMIT - 1 ? 'late-parent' : `filler-${i}`,
          parent_id: null,
          title: `Filler ${i}`,
          status: 'working',
        })),
      ],
    }
    const capped = taskTreeFromExport(JSON.stringify(overflow), 'new', 5_000_000)
    expect(capped).toHaveLength(TASK_NODE_LIMIT)
    expect(capped?.[0]?.parentId).toBeNull()
  })

  test('applyHandoff imports only when the target session has no tasks and skips when populated', async () => {
    const exported = JSON.stringify(taskTreeExport('old-session', [node('carried', 'working')], [], 1_000))
    const written: TaskTree[] = []
    const projection = await modTaskProjection(
      {
        exists: async p => p === '/tmp/old-session.json',
        read: async () => exported,
        write: async () => {},
        home: async () => '/home/test',
        handoff: async () => '/tmp/old-session.json',
        projection: async () => undefined,
        now: async () => 5_000,
        log: () => {},
      },
      async () => ({ code: 0, stdout: '', stderr: '' }),
    )
    await projection.applyHandoff(
      'new-session',
      async () => false,
      async tree => void written.push(tree),
    )
    expect(written).toHaveLength(1)
    expect(written[0]?.[0]?.id).toBe('carried')

    await projection.applyHandoff(
      'new-session',
      async () => true,
      async tree => void written.push(tree),
    )
    expect(written).toHaveLength(1)
  })

  test('creates the parent directory, writes a temporary file, then renames it', async () => {
    const calls: string[] = []
    await writeProjectionAtomically('/state/task-tree/session.json', '{snapshot}', {
      mkdir: async path => void calls.push(`mkdir:${path}`),
      nonce: () => 'unique',
      write: async path => void calls.push(`write:${path}`),
      rename: async (from, to) => void calls.push(`rename:${from}:${to}`),
      remove: async path => void calls.push(`remove:${path}`),
    })

    expect(calls).toEqual([
      'mkdir:/state/task-tree',
      'write:/state/task-tree/session.json.unique.tmp',
      'rename:/state/task-tree/session.json.unique.tmp:/state/task-tree/session.json',
    ])
  })

  test('writes a separate export file for each session', async () => {
    const commands: string[][] = []
    const exportTree = exportTreeWith({
      run: async args => {
        commands.push(args)
        return { code: 0, stdout: '', stderr: '' }
      },
    })
    const empty = emptySession()

    await exportTree('session-a', empty, { ...empty, taskTree: [node('one')] })
    await exportTree('session-b', empty, { ...empty, taskTree: [node('two')] })

    expect(commands.map(([command]) => command)).toEqual(['mkdir', 'mv', 'mkdir', 'mv'])
    expect(commands.map(args => args.at(-1))).toEqual([
      '/home/test/.local/state/inbox/task-tree',
      '/home/test/.local/state/inbox/task-tree/session-a.json',
      '/home/test/.local/state/inbox/task-tree',
      '/home/test/.local/state/inbox/task-tree/session-b.json',
    ])
  })

  test('the first export for an unchanged restored tree writes, then unchanged saves are skipped', async () => {
    const writes: string[] = []
    const exportTree = exportTreeWith({
      write: async (path, text) => void writes.push(`${path}:${text}`),
    })
    const restored = { ...emptySession(), taskTree: [node('restored')] }

    await exportTree('session-restored', restored, restored)
    await exportTree('session-restored', restored, restored)

    expect(writes).toHaveLength(1)
    expect(writes[0]).toContain('/home/test/.local/state/inbox/task-tree/session-restored.json.unique.tmp:')
    expect(JSON.parse(writes[0]!.slice(writes[0]!.indexOf('{'))).tasks[0].id).toBe('restored')
  })

  test('ignores write failures and logs once per session', async () => {
    const logs: string[] = []
    let writes = 0
    const exportTree = exportTreeWith({
      write: async () => {
        writes++
        throw new Error('disk full')
      },
      nonce: () => String(writes),
      log: text => logs.push(text),
    })
    const empty = emptySession()

    expect(await exportTree('session-a', empty, { ...empty, taskTree: [node('one')] })).toBeNull()
    expect(await exportTree('session-a', empty, { ...empty, taskTree: [node('two')] })).toBeNull()
    expect([writes, logs]).toEqual([
      2,
      ['inbox: task-tree export failed; the saved task tree is available in the inbox.'],
    ])
  })
})
