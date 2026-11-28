import { expect, test } from 'claude-code/testing'

import { CLAUDE_CODE } from '../hooks/model-text'
import { recorded } from '../hooks/session-presses'
import { recordPrompt } from '../hooks/session-turns'
import { sessionView } from '../hooks/session-view'
import { press, wakeAfterSettle } from '../hooks/host-press'
import { ANSWER_HOLD_MS, NO_HOLDS, SETTLED_MS } from '../hooks/timing'
import { fakeHost } from './session-fake-host'
import { TOOL_FIELDS } from '../hooks/tool-schemas'
import { applyHerdrFileAndWake } from '../hooks/herdr-app'
import { HERDR_FORMAT } from '../hooks/herdr'
import type { PressFile } from '../hooks/herdr-press-file'

test('Done still waits for the full settle window before it reaches the agent', async () => {
  let clock = 1_000_000
  const sent: string[] = []
  const scripted = fakeHost(async () => null).host
  const host = {
    ...scripted,
    now: () => clock,
    settleWindowMs: SETTLED_MS,
    deliver: async (_s: unknown, text: string) => {
      sent.push(text)
      return { state: 'accepted' as const, queuedId: null }
    },
  }
  const holds = { ...NO_HOLDS, shownSince: clock }
  await host.update(
    s => recorded(CLAUDE_CODE, s, 'record', { kind: 'task', ask: 'Sign in to npm' }, clock, TOOL_FIELDS).state,
  )
  const id = (await host.read()).ledger.items[0]!.id
  await press(host, { action: 'done', id }, false, holds)
  const doneAt = (await host.read()).ledger.closed.findLast(c => c.id === id)!.at
  const doneUntil = doneAt + SETTLED_MS

  clock = doneAt + ANSWER_HOLD_MS
  await wakeAfterSettle(host)
  expect(sent).toEqual([])

  clock = doneUntil
  await wakeAfterSettle(host)
  expect(sent).toHaveLength(1)
})

test('an Answer from a Herdr press file is sent at its two-second deadline', async () => {
  let clock = 1_000_000
  const sent: string[] = []
  const scripted = fakeHost(async () => null).host
  const host = {
    ...scripted,
    now: () => clock,
    settleWindowMs: SETTLED_MS,
    deliver: async (_s: unknown, text: string) => {
      sent.push(text)
      return { state: 'accepted' as const, queuedId: null }
    },
  }
  await host.update(
    s =>
      recorded(
        CLAUDE_CODE,
        s,
        'record',
        { kind: 'question', ask: 'Which cache should the API use?', options: ['Redis'] },
        clock,
        TOOL_FIELDS,
      ).state,
  )
  const id = (await host.read()).ledger.items[0]!.id
  const scheduled: { ms: number; run: () => unknown }[] = []
  const file: PressFile = {
    format: HERDR_FORMAT,
    id: 'herdr-answer-1',
    pressedAt: clock,
    press: { action: 'answer' as const, id, option: 'Redis' },
    holds: NO_HOLDS,
  }

  await applyHerdrFileAndWake(
    host,
    file,
    SETTLED_MS,
    (ms, run) => scheduled.push({ ms, run }),
    () => wakeAfterSettle(host),
  )

  expect(scheduled[0]?.ms).toBe(ANSWER_HOLD_MS)
  clock += ANSWER_HOLD_MS - 1
  await wakeAfterSettle(host)
  expect(sent).toEqual([])

  clock++
  await scheduled[0]!.run()
  expect(sent).toEqual(['Re "Which cache should the API use?": Redis'])
})

for (const isDeliveryHeldUntilRun of [false, true])
  test(`a refused Done message folds its row and leaves its Closed line reading Not sent, with Undo, when delivery is held until run: ${isDeliveryHeldUntilRun}`, async () => {
    let clock = 1_000_000
    const scripted = fakeHost(async () => null).host
    const host = {
      ...scripted,
      now: () => clock,
      isDeliveryHeldUntilRun,
      deliver: async () => ({ state: 'rejected' as const, reason: 'queue refused' }),
    }
    const holds = { ...NO_HOLDS, shownSince: clock }
    await host.update(
      s => recorded(CLAUDE_CODE, s, 'record', { kind: 'task', ask: 'Sign in to npm' }, clock, TOOL_FIELDS).state,
    )
    const id = (await host.read()).ledger.items[0]!.id
    await press(host, { action: 'done', id }, false, holds)
    clock += host.settleWindowMs
    await wakeAfterSettle(host)
    const view = sessionView(await host.read(), clock, host.settleWindowMs, holds)

    expect(view.needsYou.tasks.map(r => r.id)).toEqual([])
    expect(view.needsYou.closed.tasks.map(c => c.delivery)).toEqual([{ error: 'queue refused', canUndo: true }])
  })

for (const isDeliveryHeldUntilRun of [false, true])
  test(`a Done message whose send throws folds its row, and its Closed line and sent record read not confirmed, when delivery is held until run: ${isDeliveryHeldUntilRun}`, async () => {
    let clock = 1_000_000
    const scripted = fakeHost(async () => null).host
    const host = {
      ...scripted,
      now: () => clock,
      isDeliveryHeldUntilRun,
      deliver: async () => {
        throw new Error('the session went away')
      },
    }
    const holds = { ...NO_HOLDS, shownSince: clock }
    await host.update(
      s => recorded(CLAUDE_CODE, s, 'record', { kind: 'task', ask: 'Sign in to npm' }, clock, TOOL_FIELDS).state,
    )
    const id = (await host.read()).ledger.items[0]!.id
    await press(host, { action: 'done', id }, false, holds)
    clock += host.settleWindowMs
    await wakeAfterSettle(host)
    const s = await host.read()
    const view = sessionView(s, clock, host.settleWindowMs, holds)

    expect(view.needsYou.tasks.map(r => r.id)).toEqual([])
    expect(view.needsYou.closed.tasks.map(c => c.delivery)).toEqual(['unconfirmed'])
    expect(s.sent.map(x => x.phase)).toEqual(['uncertain'])
  })

test('a typed reply to a question while its answer is held for Undo sends the answer first, then the reply', async () => {
  const clock = 1_000_000
  const sent: string[] = []
  const scripted = fakeHost(async () => null).host
  const host = {
    ...scripted,
    now: () => clock,
    deliver: async (_s: unknown, text: string) => {
      sent.push(text)
      return { state: 'accepted' as const, queuedId: null }
    },
  }
  const question = { kind: 'question', ask: 'Which cache should the API use?', options: ['Redis', 'In-memory'] }
  await host.update(s => recorded(CLAUDE_CODE, s, 'record', question, clock, TOOL_FIELDS).state)
  const id = (await host.read()).ledger.items[0]!.id
  await press(host, { action: 'answer', id, option: 'Redis' }, false, NO_HOLDS)
  expect(sent).toEqual([])
  await press(host, { action: 'type', id, text: 'and keep it warm' }, false, NO_HOLDS)

  expect(sent).toHaveLength(2)
  expect(sent[0]).toContain('Redis')
  expect(sent[1]).toContain('and keep it warm')
})

test('a typed question back goes to the agent as a question about the ask, and the question stays open', async () => {
  const clock = 1_000_000
  const sent: string[] = []
  const scripted = fakeHost(async () => null).host
  const host = {
    ...scripted,
    now: () => clock,
    deliver: async (_s: unknown, text: string) => {
      sent.push(text)
      return { state: 'accepted' as const, queuedId: null }
    },
  }
  const question = { kind: 'question', ask: 'Which cache should the API use?', options: ['Redis', 'In-memory'] }
  await host.update(s => recorded(CLAUDE_CODE, s, 'record', question, clock, TOOL_FIELDS).state)
  const id = (await host.read()).ledger.items[0]!.id
  await press(host, { action: 'type', id, text: 'Why not Redis?' }, false, NO_HOLDS)
  await press(host, { action: 'type', id, text: 'Redis?' }, false, NO_HOLDS)

  expect(sent).toEqual([
    'About this question you asked me: Why not Redis?\n"Which cache should the API use?"\nOptions: Redis / In-memory',
    'Re "Which cache should the API use?": Redis?',
  ])
  expect((await host.read()).ledger.items.map(i => i.id)).toEqual([id])
})

test('a full-width Japanese question back stays open and unfolds after the agent replies, while a non-question reply stays folded and warns the agent', async () => {
  let clock = 1_000_000
  const sent: string[] = []
  const scripted = fakeHost(async () => null).host
  const host = {
    ...scripted,
    now: () => clock,
    deliver: async (_s: unknown, text: string) => {
      sent.push(text)
      return { state: 'accepted' as const, queuedId: null }
    },
  }
  const q1 = { kind: 'question', ask: 'Should we keep the check?', options: ['a: Remove', 'b: Keep'] }
  const q2 = { kind: 'question', ask: 'Which model should run?', options: ['a: Fast', 'b: Deep'] }
  await host.update(s => recorded(CLAUDE_CODE, s, 'record', q1, clock, TOOL_FIELDS).state)
  await host.update(s => recorded(CLAUDE_CODE, s, 'record', q2, clock, TOOL_FIELDS).state)
  const [id1, id2] = (await host.read()).ledger.items.map(i => i.id)

  // Full-width Japanese question back on q1, and non-question redirect on q2.
  clock += 100
  await press(host, { action: 'type', id: id1!, text: 'なぜこの検査があるのですか？' }, false, NO_HOLDS)
  await press(host, { action: 'type', id: id2!, text: 'Consult the reviewer first' }, false, NO_HOLDS)

  expect(sent[0]).toContain('About this question you asked me: なぜこの検査があるのですか？')
  expect(sent[1]).toBe('Re "Which model should run?": Consult the reviewer first')

  // Simulate the agent receiving both replies and finishing a turn without closing either question.
  clock += 10_000
  await host.update(s => ({
    ...s,
    lastActions: Object.fromEntries(
      Object.entries(s.lastActions).map(([k, v]) => [k, { ...v, delivery: { state: 'arrived' as const } }]),
    ),
    presence: {
      ...s.presence,
      turnsStarted: s.presence.turnsStarted + 1,
      turnsApplied: s.presence.turnsStarted + 1,
    },
  }))

  const afterTurn = await host.read()
  const view = sessionView(afterTurn, clock, host.settleWindowMs, NO_HOLDS)
  const row1 = view.needsYou.questions.find(r => r.id === id1)
  const row2 = view.needsYou.questions.find(r => r.id === id2)

  // Clarifying question back unfolds back to open so the user can pick an option.
  expect(row1?.state).toEqual({ is: 'open' })
  // Non-question typed reply stays folded as handedOff with its reply label so options cannot be misclicked.
  expect(row2?.state).toEqual({ is: 'handedOff' })
  expect(row2?.feedback).toMatchObject({ is: 'done', label: 'Replied: Consult the reviewer first' })

  // Next prompt reminds the agent about the unreconciled typed reply on q2 (not q1).
  const { notes } = recordPrompt(CLAUDE_CODE, afterTurn, 'next turn', true, null)
  const inboxNote = notes.join('\n')
  expect(inboxNote).toContain('user replied "Consult the reviewer first" — still open; close with close tool')
  expect(inboxNote).not.toContain('user replied "なぜこの検査があるのですか？"')

  // Explicitly updating q2 via record after the reply re-opens it.
  clock += 1_000
  await host.update(
    s => recorded(CLAUDE_CODE, s, 'record', { ...q2, context: 'Reviewer answered' }, clock, TOOL_FIELDS).state,
  )
  const reopened = sessionView(await host.read(), clock, host.settleWindowMs, NO_HOLDS).needsYou.questions.find(
    r => r.id === id2,
  )
  expect(reopened?.state).toEqual({ is: 'open' })
})
