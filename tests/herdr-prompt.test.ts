import { expect, test } from 'claude-code/testing'

import { HERDR_PROMPT_TIMEOUT_MS, runHerdrPromptIfEmpty } from '../hooks/herdr-prompt'

test('the configured guarded sender gets the pane and complete prompt as arguments with a timeout', async () => {
  let called: { args: string[]; timeoutMs: number } | null = null
  const accepted = await runHerdrPromptIfEmpty(
    async (args, options) => {
      called = { args, timeoutMs: options.timeoutMs }
      return { code: 0, stdout: '', stderr: '' }
    },
    '/configured/guarded-sender',
    'w1:p2',
    '【自動・Inbox】\nreview',
  )

  expect(accepted).toBe(true)
  expect(called).toEqual({
    args: ['/configured/guarded-sender', 'w1:p2', '【自動・Inbox】\nreview'],
    timeoutMs: HERDR_PROMPT_TIMEOUT_MS,
  })
})

test('the default-off or occupied sender does not claim delivery', async () => {
  let runs = 0
  const run = async () => {
    runs += 1
    return { code: 1, stdout: '', stderr: 'input is occupied' }
  }

  expect(await runHerdrPromptIfEmpty(run, null, 'w1:p2', 'prompt')).toBe(false)
  expect(await runHerdrPromptIfEmpty(run, '/configured/guarded-sender', 'w1:p2', 'prompt')).toBe(false)
  expect(runs).toBe(1)
})
