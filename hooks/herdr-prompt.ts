import type { Run } from './gh'

export const HERDR_PROMPT_COMMAND = 'INBOX_HERDR_PROMPT_COMMAND'
export const HERDR_PROMPT_TIMEOUT_MS = 5000

type PromptCalls = { run: Run; env: () => Promise<readonly (string | undefined)[]> }

async function p(calls: PromptCalls, update?: () => Promise<void>) {
  const [pane, , , , command] = await calls.env()
  const sender =
    pane?.trim() && command?.trim()
      ? (_session: unknown, text: string) => runHerdrPromptIfEmpty(calls.run, command, pane, text)
      : undefined
  if (update && sender) void update()
  return update && sender ? { s: true } : sender ? { sendUnrecordedPrompt: sender } : {}
}

export async function runHerdrPromptIfEmpty(
  run: Run,
  command: string | null | undefined,
  pane: string | null | undefined,
  text: string,
): Promise<boolean> {
  if (!command?.trim() || !pane?.trim()) return Promise.resolve(false)
  return run([command.trim(), pane.trim(), text], { cwd: '/', timeoutMs: HERDR_PROMPT_TIMEOUT_MS }).then(
    result => result.code === 0,
  )
}

export default p
