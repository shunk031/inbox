import { expect, mock, test } from 'claude-code/testing'
import type { Session } from '../types'
import { w, world } from './hooks-world'
import { BAND, PANE, sidebarLines, sidebarTokens, NO_COUNTS } from './hooks-helpers'

test(
  'a stop and an open permission prompt lead the sidebar line until they clear',
  { timeoutMs: 20_000 },
  async ($, on) => {
    const clock = mock.clock(on, { now: 1_000_000 })
    world($, on, [], { HERDR_PANE_ID: 'p1' })

    await $.session.start({ cwd: '/tmp/project', surface: 'terminal', isInteractive: true })
    await $.classic.PermissionRequest({
      tool_name: 'Bash',
      tool_input: { command: 'git push', description: 'Push main to origin' },
    } as never)
    await clock.settle()
    expect(sidebarLines().at(-1)).toBe('Allow push main to origin?')
    await $.tool.call({ tool: 'Bash', command: 'git push', description: 'Push main to origin' } as never)
    await clock.settle()
    expect(sidebarLines().at(-1)).toBe('')

    await $.classic.StopFailure({ error: 'authentication_failed' } as never)
    await clock.settle()
    expect(sidebarLines().at(-1)).toBe('! Signed out: /login')
    expect(sidebarTokens()).toMatchObject({ ...NO_COUNTS, 'inbox-stop': '! Signed out: /login' })
    const band = await $.ui.mount({ plugin: 'inbox', surface: 'terminal', ...BAND })
    expect(await band.find({ text: /Run \/login, then send a message to resume\./ })).toBeDefined()
    expect(await band.find({ key: 'open-inbox' })).toBeDefined()
    expect((await band.findAll({ type: 'Text', text: /^Nothing needed$/ })).some(t => t.props.dimColor)).toBe(true)
    const pane = await $.ui.mount(PANE)
    expect(await pane.find({ key: 'resume' })).toBeUndefined()
    expect(await band.find({ key: 'resume' })).toBeUndefined()
    await $.turn.start({ text: 'logged in, go on', turnId: 't2' })
    await clock.settle()
    expect(await band.find({ text: /Stopped/ })).toBeUndefined()
    expect(sidebarLines().at(-1)).toBe('')
    expect(sidebarTokens()).toMatchObject(NO_COUNTS)

    await $.classic.StopFailure({ error: 'server_error' } as never)
    await clock.settle()
    expect(await pane.find({ text: /API error \(server_error\)\./ })).toBeDefined()
    expect(await band.find({ key: 'resume' })).toBeDefined()
    await pane.press({ key: 'resume' })
    await clock.settle()
    expect(w.sent.at(-1)).toBe('Continue')
    expect((await band.find({ key: 'resume' }))?.props.label).toBe('Resuming…')
    expect((await pane.find({ key: 'resume' }))?.props.label).toBe('Resuming…')
    await band.press({ key: 'resume' })
    await pane.press({ key: 'resume' })
    await clock.settle()
    expect(w.sent.filter(text => text === 'Continue')).toHaveLength(1)
    await $.turn.start({ text: 'Continue', turnId: 't3' })
    await clock.settle()
    expect(await pane.find({ text: /Stopped/ })).toBeUndefined()
  },
)

test('Stop blocks an unfenced question when no record or close ran in the turn', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  world($, on, [])
  await $.session.start({ cwd: '/tmp/project', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'go', turnId: 'question' })
  const blocked = await $.classic.Stop({ last_assistant_message: '❓ Should we ship this release?' } as never)
  expect(blocked).toMatchObject({
    block: 'Record this question with the inbox record tool and close the superseded item.',
  })
})

test('Stop treats CR, LF and CRLF as line endings for the question line', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  world($, on, [])
  await $.session.start({ cwd: '/tmp/project', surface: 'terminal', isInteractive: true })
  for (const [index, message] of [
    'Status: ready\r❓ Should we deploy?',
    'Status: ready\n❓ Should we deploy?',
    'Status: ready\r\n❓ Should we deploy?',
  ].entries()) {
    await $.turn.start({ text: 'go', turnId: `line-ending-${index}` })
    const blocked = await $.classic.Stop({ last_assistant_message: message } as never)
    expect(blocked).toMatchObject({
      block: 'Record this question with the inbox record tool and close the superseded item.',
    })
  }
})

test('Stop allows a question after the inbox record tool runs', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  const prompts: string[] = []
  world($, on, prompts, { INBOX_RECORDED_ITEMS_ONLY: '1' })
  await $.session.start({ cwd: '/tmp/project', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'go', turnId: 'recorded-question' })
  await $.tool.call({ tool: 'mcp__inbox__record', kind: 'question', ask: 'Should we ship this release?' })
  const recorded = await $.classic.Stop({ last_assistant_message: '❓ Should we ship this release?' } as never)
  expect(recorded).not.toHaveProperty('block')
  expect(prompts).toHaveLength(0)
})

test('Stop allows a question after the inbox close tool runs', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  const prompts: string[] = []
  world($, on, prompts, { INBOX_RECORDED_ITEMS_ONLY: '1' })
  await $.session.start({ cwd: '/tmp/project', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'go', turnId: 'closed-question' })
  await $.tool.call({ tool: 'mcp__inbox__close', id: 'i1', answer: 'Done' } as never)
  const closed = await $.classic.Stop({ last_assistant_message: '❓ Should we ship this release?' } as never)
  expect(closed).not.toHaveProperty('block')
  expect(prompts).toHaveLength(0)
})

test('Stop ignores question markers inside fenced code, including a shorter fence line', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  world($, on, [])
  await $.session.start({ cwd: '/tmp/project', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'go', turnId: 'fenced-question' })

  for (const answer of [
    '```\n❓ Is this only an example?\n```',
    '````\n❓ Is this only an example?\n```\nstill inside\n````',
  ]) {
    const result = await $.classic.Stop({ last_assistant_message: answer } as never)
    expect(result).not.toHaveProperty('block')
  }
})

test('Stop always allows a retry', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  const prompts: string[] = []
  world($, on, prompts, { INBOX_RECORDED_ITEMS_ONLY: '1' })
  await $.session.start({ cwd: '/tmp/project', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'go', turnId: 'retry-question' })

  const retry = await $.classic.Stop({ last_assistant_message: '❓ Should we ship?', stop_hook_active: true } as never)
  expect(retry).not.toHaveProperty('block')
  expect(prompts).toHaveLength(0)
})

test('Stop allows a reply with no question marker', async ($, on) => {
  mock.clock(on, { now: 1_000_000 })
  world($, on, [])
  await $.session.start({ cwd: '/tmp/project', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'go', turnId: 'no-question' })
  const ordinary = await $.classic.Stop({ last_assistant_message: 'The release is ready.' } as never)
  expect(ordinary).not.toHaveProperty('block')
})

test('Stop shows the existing unrecorded-decision note once and updates the reply after its block', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const prompts: string[] = []
  world($, on, prompts, { INBOX_RECORDED_ITEMS_ONLY: '1' })
  w.ledgerReply =
    'NEW: decide | - | Which release target should we use? | Canary / All users | Canary | - | Should we target canary or everyone?'
  await $.session.start({ cwd: '/tmp/project', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'Prepare the release', turnId: 'unrecorded-stop' })

  const blocked = await $.classic.Stop({ last_assistant_message: 'Should we target canary or everyone?' } as never)
  expect(blocked).toMatchObject({
    block:
      'Possibly unrecorded decisions in your last reply:\n' +
      '- question: "Which release target should we use?" — reply quote: "Should we target canary or everyone?"\n' +
      'Record each candidate that waits on the user with `record`, and ignore the rest.',
  })
  expect(prompts).toHaveLength(1)

  w.ledgerReply = 'NONE'
  const retry = await $.classic.Stop({
    last_assistant_message: 'Recorded the release question.',
    stop_hook_active: true,
  } as never)
  expect(retry).not.toHaveProperty('block')
  await $.turn.complete({
    answer: 'Recorded the release question.',
    durationMs: 5,
    isAborted: false,
    turnId: 'unrecorded-stop',
    reason: 'answer',
  })
  await clock.settle()
  expect(prompts).toHaveLength(2)

  const next = await $.prompt.submit({ text: 'continue', wait: false, origin: { kind: 'composer' } })
  expect(next.context?.join('\n') ?? '').not.toContain('Possibly unrecorded decisions in your last reply:')
})

test('a failed Stop update leaves its exchange for the normal turn-complete update', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const prompts: string[] = []
  const saved: { value: Session | null } = { value: null }
  world($, on, prompts, { INBOX_RECORDED_ITEMS_ONLY: '1' })
  on('model.fork', () => ({ value: { isAnswered: false as const, reason: 'nothing-to-fork' as const } }))
  on('state.set', { plugin: 'inbox', key: 'session' } as const, (_$, e, next) => {
    saved.value = e.value as never
    return next(e)
  })
  w.ledgerReply = 'not a ledger'
  await $.session.start({ cwd: '/tmp/project', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'Prepare the release', turnId: 'failed-unrecorded-stop' })

  const allowed = await $.classic.Stop({ last_assistant_message: 'Should we target canary or everyone?' } as never)
  expect(allowed).not.toHaveProperty('block')
  w.ledgerReply =
    'NEW: decide | - | Which release target should we use? | Canary / All users | Canary | - | Should we target canary or everyone?'
  await $.turn.complete({
    answer: 'Should we target canary or everyone?',
    durationMs: 5,
    isAborted: false,
    turnId: 'failed-unrecorded-stop',
    reason: 'answer',
  })
  await clock.settle()

  expect(prompts).toHaveLength(2)
  expect(saved.value?.ledger.unrecordedDecisions).toHaveLength(1)
  const next = await $.prompt.submit({ text: 'continue', wait: false, origin: { kind: 'composer' } })
  expect(next.context?.join('\n') ?? '').toContain('Possibly unrecorded decisions in your last reply:')
})

test('a timed-out Stop update allows the reply and keeps next-prompt delivery', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const prompts: string[] = []
  world($, on, prompts, { INBOX_RECORDED_ITEMS_ONLY: '1' })
  let release!: () => void
  let started!: () => void
  const held = new Promise<void>(resolve => (release = resolve))
  const entered = new Promise<void>(resolve => (started = resolve))
  w.ledgerHold = () => {
    started()
    return held
  }
  w.ledgerReply =
    'NEW: decide | - | Which release target should we use? | Canary / All users | Canary | - | Should we target canary or everyone?'
  await $.session.start({ cwd: '/tmp/project', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'Prepare the release', turnId: 'timed-out-unrecorded-stop' })

  const stopping = $.classic.Stop({ last_assistant_message: 'Should we target canary or everyone?' } as never)
  await entered
  await clock.advance(9_000)
  expect(await stopping).not.toHaveProperty('block')
  release()
  await clock.settle()

  expect(prompts).toHaveLength(1)
  const next = await $.prompt.submit({ text: 'continue', wait: false, origin: { kind: 'composer' } })
  expect(next.context?.join('\n') ?? '').toContain('Possibly unrecorded decisions in your last reply:')
})

test('Stop without candidates allows the reply and runs only one ledger update', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const prompts: string[] = []
  world($, on, prompts, { INBOX_RECORDED_ITEMS_ONLY: '1' })
  w.ledgerReply = 'NONE'
  await $.session.start({ cwd: '/tmp/project', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'Prepare the release', turnId: 'empty-unrecorded-stop' })

  const allowed = await $.classic.Stop({ last_assistant_message: 'The release is ready.' } as never)
  expect(allowed).not.toHaveProperty('block')
  await $.turn.complete({
    answer: 'The release is ready.',
    durationMs: 5,
    isAborted: false,
    turnId: 'empty-unrecorded-stop',
    reason: 'answer',
  })
  await clock.settle()
  expect(prompts).toHaveLength(1)
})

test('Stop with a sender returns without the nine-second hold and runs one ledger update', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  const prompts: string[] = []
  world($, on, prompts, {
    INBOX_RECORDED_ITEMS_ONLY: '1',
    HERDR_PANE_ID: 'p1',
    INBOX_HERDR_PROMPT_COMMAND: '/configured/guarded-sender',
  })
  w.ledgerReply =
    'NEW: decide | - | Which release target should we use? | Canary / All users | Canary | - | Should we target canary or everyone?'
  await $.session.start({ cwd: '/tmp/project', surface: 'terminal', isInteractive: true })
  await $.turn.start({ text: 'Prepare the release', turnId: 'sender-unrecorded-stop' })

  const before = await clock.now()
  const allowed = await $.classic.Stop({ last_assistant_message: 'Should we target canary or everyone?' } as never)
  expect(allowed).not.toHaveProperty('block')
  expect(await clock.now()).toBe(before)
  await $.turn.complete({
    answer: 'Should we target canary or everyone?',
    durationMs: 5,
    isAborted: false,
    turnId: 'sender-unrecorded-stop',
    reason: 'answer',
  })
  await clock.settle()

  expect(prompts).toHaveLength(1)
  expect(w.ran.some(argv => argv[0] === '/configured/guarded-sender' && argv[1] === 'p1')).toBe(true)
})

test('a delayed Resume refusal belongs only to the stop and conversation that sent it', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  world($, on, [])
  await $.session.start({ cwd: '/tmp/project', surface: 'terminal', isInteractive: true })
  const band = await $.ui.mount({ plugin: 'inbox', surface: 'terminal', ...BAND })

  const holdResume = async (reason: string) => {
    let entered!: () => void
    let release!: () => void
    const inSubmit = new Promise<void>(resolve => (entered = resolve))
    const held = new Promise<void>(resolve => (release = resolve))
    w.submitAnswer = {
      drop: reason,
      beforeDrop: async () => {
        entered()
        await held
      },
    }
    await band.press({ key: 'resume' })
    await inSubmit
    return release
  }

  await $.classic.StopFailure({ error: 'server_error' } as never)
  const releaseFirst = await holdResume('first refusal')
  await $.classic.StopFailure({ error: 'server_error' } as never)
  releaseFirst()
  await clock.settle()
  expect(await band.find({ text: /first refusal/ })).toBeUndefined()

  const releaseSecond = await holdResume('old session refusal')
  await $.session.end({ reason: 'clear', sessionId: 'session-1', resume: { id: 'session-1' } })
  await $.classic.SessionStart({ source: 'clear', session_id: 'session-2' })
  await $.classic.StopFailure({ error: 'server_error' } as never)
  releaseSecond()
  await clock.settle()
  expect(await band.find({ text: /old session refusal/ })).toBeUndefined()
  expect(await band.find({ key: 'resume' })).toBeDefined()
})

test('a turn an API error ended shows its stop from the error text in the transcript, and a StopFailure hook that ran keeps its own', async ($, on) => {
  const clock = mock.clock(on, { now: 1_000_000 })
  world($, on, [])
  await $.session.start({ cwd: '/tmp/project', surface: 'terminal', isInteractive: true })
  const band = await $.ui.mount({ plugin: 'inbox', surface: 'terminal', ...BAND })
  const said = (text: string) => [{ role: 'assistant' as const, text, toolUses: [] as never[] }]
  const fail = (turnId: string) =>
    $.turn.complete({ answer: '', durationMs: 5, isAborted: false, turnId, reason: 'error' })

  w.transcriptRows = said("You've hit your limit · resets 7:33pm (America/Los_Angeles)")
  await $.turn.start({ text: 'go', turnId: 't1' })
  await fail('t1')
  await clock.settle()
  expect(await band.find({ text: /Resume after 7:33pm\./ })).toBeDefined()

  w.transcriptRows = said('Please run /login · API Error: 401 Invalid API key')
  await $.turn.start({ text: 'go', turnId: 't2' })
  await fail('t2')
  await clock.settle()
  expect(await band.find({ text: /Run \/login, then send a message to resume\./ })).toBeDefined()

  w.transcriptRows = said('There was an issue with the selected model.')
  await $.turn.start({ text: 'go', turnId: 't3' })
  await fail('t3')
  await clock.settle()
  expect(await band.find({ key: 'resume' })).toBeDefined()

  w.transcriptRows = said('API Error: Server is temporarily limiting requests (not your usage limit)')
  await $.turn.start({ text: 'go', turnId: 't3b' })
  await fail('t3b')
  await clock.settle()
  expect(await band.find({ text: /the API is limiting requests/ })).toBeDefined()

  w.transcriptRows = said('Please run /login · API Error: 401 Invalid API key')
  await $.turn.start({ text: 'go', turnId: 't4' })
  await $.classic.StopFailure({ error: 'server_error' } as never)
  await fail('t4')
  await clock.settle()
  expect(await band.find({ text: /API error \(server_error\)/ })).toBeDefined()
})
