import type { Run } from './gh'

export const HERDR_PROMPT_COMMAND = 'INBOX_HERDR_PROMPT_COMMAND'

export const HERDR_PROMPT_TIMEOUT_MS = 5000

export function herdrPromptSender(
  run: Run,
  pane: string | null | undefined,
  command: string | null | undefined,
): ((_session: unknown, text: string) => Promise<boolean>) | undefined {
  if (!pane?.trim() || !command?.trim()) return undefined

  return (_session, text) => runHerdrPromptIfEmpty(run, command, pane, text)
}

export async function runHerdrPromptIfEmpty(
  run: Run,
  command: string | null | undefined,
  pane: string | null | undefined,
  text: string,
): Promise<boolean> {
  if (!command?.trim() || !pane?.trim()) return false
  const result = await run([command.trim(), pane.trim(), text], { cwd: '/', timeoutMs: HERDR_PROMPT_TIMEOUT_MS })

  return result.code === 0
}
