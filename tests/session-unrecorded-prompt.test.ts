import { expect, test } from 'claude-code/testing'

import { AUTO_INBOX_PROMPT_MARK, isAutoInboxPrompt } from '../hooks/inbox-text'
import { CLAUDE_CODE, guidanceText } from '../hooks/model-text'
import { askOverConversation, runUpdates } from '../hooks/session-host'
import { finishTurn } from './session-helpers'
import { fakeHost } from './session-fake-host'

const CANDIDATE_REPLY = 'NEW: decide | - | Which cache? | Redis / memory | Redis | - | We should choose Redis.'
const UNRECORDED_CANDIDATES = [{ kind: 'question', ask: 'Which cache?', quote: 'We should choose Redis.' }]

async function candidateTurn(person = 'go') {
  const { host } = fakeHost(async () => CANDIDATE_REPLY)
  await host.update(s => {
    const pending = finishTurn(s, 'We should choose Redis.')

    return {
      ...pending,
      pending: pending.pending.map(entry => ({ ...entry, ex: { ...entry.ex, person } })),
    }
  })

  return host
}

test('an accepted Herdr prompt uses the fixed mark and clears only its sent candidates', async () => {
  const host = await candidateTurn()
  const sent: string[] = []

  await runUpdates({
    ...host,
    recordedItemsOnly: true,
    background: () => {},
    sendUnrecordedPrompt: async (_s, text) => {
      sent.push(text)
      return true
    },
  })

  expect(sent).toHaveLength(1)
  expect(sent[0]?.startsWith(`${AUTO_INBOX_PROMPT_MARK}\n`)).toBe(true)
  expect(sent[0]).toContain('Which cache?')
  expect((await host.read()).ledger.unrecordedDecisions).toEqual([])
})

test('an occupied or unavailable Herdr sender leaves candidates for the next inbox text', async () => {
  const host = await candidateTurn()

  await runUpdates({
    ...host,
    recordedItemsOnly: true,
    background: () => {},
    sendUnrecordedPrompt: async () => false,
  })

  expect((await host.read()).ledger.unrecordedDecisions).toEqual(UNRECORDED_CANDIDATES)
})

test('a turn started by the exact marked prompt never sends candidates back as another prompt', async () => {
  const host = await candidateTurn(`${AUTO_INBOX_PROMPT_MARK} review this`)
  let sends = 0

  await runUpdates({
    ...host,
    recordedItemsOnly: true,
    background: () => {},
    sendUnrecordedPrompt: async () => {
      sends += 1
      return true
    },
  })

  expect(sends).toBe(0)
  expect((await host.read()).ledger.unrecordedDecisions).toEqual(UNRECORDED_CANDIDATES)
})

test('catch-up sends candidates when a person starts a turn after an earlier automated prompt', async () => {
  const host = await candidateTurn(`${AUTO_INBOX_PROMPT_MARK} earlier reminder`)
  await host.update(s => ({ ...s, presence: { ...s.presence, ledgerState: 'behind' } }))
  const conversation = `Person: ${AUTO_INBOX_PROMPT_MARK}\nAgent: Earlier reminder.\nPerson: go\nAgent: We should choose Redis.`
  const reply = await askOverConversation(host, CLAUDE_CODE, await host.read(), '', conversation)
  const sent: string[] = []
  await runUpdates({
    ...host,
    catchUp: async () => reply,
    recordedItemsOnly: true,
    background: () => {},
    sendUnrecordedPrompt: async (_s, text) => (sent.push(text), true),
  })
  expect(sent).toHaveLength(1)
  expect(sent[0]).toContain('Which cache?')
})

test('the loop guard matches only the exact mark at the start of a prompt', () => {
  expect(isAutoInboxPrompt(`${AUTO_INBOX_PROMPT_MARK} review`)).toBe(true)
  expect(isAutoInboxPrompt(` ${AUTO_INBOX_PROMPT_MARK} review`)).toBe(false)
  expect(isAutoInboxPrompt(`Please read ${AUTO_INBOX_PROMPT_MARK}`)).toBe(false)
  expect(guidanceText(CLAUDE_CODE)).toContain(
    `starts exactly with ${AUTO_INBOX_PROMPT_MARK} is an automated Inbox reminder, not the person's answer or approval`,
  )
})
