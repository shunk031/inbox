import { expect, test } from 'claude-code/testing'

import { contextDisplayLineOf, replacementLineOf } from '../hooks/rows'
import { EMPTY } from '../hooks/ledger'
import { addAgentItem } from '../hooks/ledger-update'
import { CLAUDE_CODE } from '../hooks/model-text'
import { TOOL_FIELDS } from '../hooks/tool-schemas'
import { recordClose, recordItem } from '../hooks/tools'

const ask = {
  kind: 'question' as const,
  ask: 'Which cache should the API use?',
  options: ['Redis', 'Memcached'],
  rec: null,
  helps: [],
}
const recorded = () => addAgentItem({ ...EMPTY, turn: 1 }, ask, 1000).ledger

test('closing a question saves the exact user reply and time, and its replacement carries the whole exchange', () => {
  const presses = { lastActions: {}, turnStartedAt: 1800, personReply: 'なにこれすぎる' }
  const first = recordClose(
    CLAUDE_CODE,
    recorded(),
    { id: 'i1', reason: 'explained why the file opens this way', reply: 'なにこれすぎる' },
    2000,
    presses,
  )
  expect(first.ledger.closed[0]?.item?.replies).toEqual([{ text: 'なにこれすぎる', at: 1800 }])
  expect(first.result).toContain('pass replaces: i1')

  const wrongQuote = recordClose(
    CLAUDE_CODE,
    recorded(),
    { id: 'i1', reason: 'explained it', reply: 'this is a paraphrase' },
    2000,
    presses,
  )
  expect(wrongQuote.result).toContain("reply must quote the user's latest message exactly")
  expect(wrongQuote.ledger.items).toHaveLength(1)

  const noChangeReason = recordClose(CLAUDE_CODE, recorded(), { id: 'i1', reply: 'なにこれすぎる' }, 2000, presses)
  expect(noChangeReason.result).toContain('short reason for what changed')
  expect(noChangeReason.ledger.items).toHaveLength(1)

  const next = recordItem(
    CLAUDE_CODE,
    first.ledger,
    { kind: 'question', ask: 'Should this file open in the editor?', options: ['Yes', 'No'], replaces: 'i1' },
    2100,
    TOOL_FIELDS,
  )
  const replacement = next.ledger.items.find(item => item.id === 'i2')!
  expect(replacement.replaced).toEqual({
    ask: 'Which cache should the API use?',
    replies: [{ text: 'なにこれすぎる', at: 1800 }],
    change: 'explained why the file opens this way',
    closedAt: 2000,
  })

  const display = replacementLineOf(replacement, 3000)
  expect(display).toContain('前の質問へのあなたの言葉 → 何を変えたか')
  expect(display).toContain('なにこれすぎる')
  expect(display).toContain('explained why the file opens this way')
  expect(contextDisplayLineOf('question', replacement)).toBe('No background given')

  const invalid = recordItem(
    CLAUDE_CODE,
    first.ledger,
    { kind: 'question', ask: 'Another question?', options: ['Yes'], replaces: 'i9' },
    2200,
    TOOL_FIELDS,
  )
  expect(invalid.result).toContain('closed question with a saved reply')
  expect(invalid.ledger).toBe(first.ledger)
})
