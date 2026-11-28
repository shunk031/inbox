import type { SessionMessage } from 'claude-code'
import type { Stop } from '../types'
import { dialogActivity, dialogQuestions, toolActivity } from './catch-up-text'
import type { DialogOutcome } from './catch-up-text'
import { flattenConversation, latestPersonText } from './conversation'
import type { Turn } from './conversation'
import { clip } from './text'

const NL = '\n'

/** Claude Code's AskUserQuestion result, from 2.1.318 to 2.1.323, when it holds no answer and no reply. */
const UNANSWERED_DIALOG = 'The user did not answer the questions.'

export const RECORD_TOOL = 'mcp__inbox__record'
export const CLOSE_TOOL = 'mcp__inbox__close'
export const ORDER_TOOL = 'mcp__inbox__order_prs'
export const TASKS_TOOL = 'mcp__inbox__tasks'

export function inboxToolOf(tool: string) {
  if (tool === RECORD_TOOL) return 'record'
  if (tool === CLOSE_TOOL) return 'close'
  if (tool === ORDER_TOOL) return 'order_prs'
  if (tool === TASKS_TOOL) return 'tasks'
  return null
}

function hasUnfencedQuestionLine(text: string): boolean {
  let fence: { marker: string; length: number } | null = null
  for (const line of text.split(/\r\n|\r|\n/)) {
    if (fence) {
      const close = /^ {0,3}(`+|~+)[ \t]*$/.exec(line)
      const closeMarker = close?.[1] ?? ''
      if (closeMarker && closeMarker.slice(0, 1) === fence.marker && closeMarker.length >= fence.length) fence = null
      continue
    }
    if (line.startsWith('❓')) return true
    const open = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    const openMarker = open?.[1] ?? ''
    const info = open?.[2] ?? ''
    if (!openMarker || (openMarker.slice(0, 1) === '`' && info.includes('`'))) continue
    fence = { marker: openMarker.slice(0, 1), length: openMarker.length }
  }
  return false
}

export function questionStopResult<T>(
  result: T,
  input: { last_assistant_message?: string; stop_hook_active?: boolean },
  isOn: boolean,
  inboxRecordOrCloseCalled: boolean,
): T | (T & { block: string }) {
  if (
    !isOn ||
    input.stop_hook_active ||
    inboxRecordOrCloseCalled ||
    !hasUnfencedQuestionLine(input.last_assistant_message ?? '')
  )
    return result

  return {
    ...result,
    block: 'Record this question with the inbox record tool and close the superseded item.',
  }
}

export function dialogOutcome(ran: { text?: string; isError?: true; deny?: string; result?: unknown }): DialogOutcome {
  if (ran.isError || typeof ran.deny === 'string' || ran.text?.trim() === UNANSWERED_DIALOG)
    return { kind: 'dismissed' }
  const answer = ran.text ?? ''
  const fields = ran.result && typeof ran.result === 'object' ? (ran.result as { afkTimeoutMs?: unknown }) : {}

  return typeof fields.afkTimeoutMs === 'number' ? { kind: 'timed-out', answer } : { kind: 'answered', answer }
}

/**
 * The tool the Claude desktop app gives the agent to end a turn. With a question, the app draws a box under the
 * reply: the recap, the question, and up to two buttons. The agent writes nothing after it, so the question is
 * often in the box alone.
 */
export const TURN_BOX_TOOL = 'mcp__ccd_turn__wrap_up'

const BOX_BUTTONS = 2

/**
 * What the app's box shows the person, as text that ends the reply, or null when it shows no question. It reads the
 * fields the app reads: `recap`, `ask` and `actions`, or their `next_` forms. An action names an app button, such as
 * `create_pr`, or has its own `label`.
 */
export function turnBoxText(input: Record<string, unknown>): string | null {
  const field = (...keys: string[]) =>
    keys
      .map(k => input[k])
      .find((v): v is string => typeof v === 'string' && v.trim() !== '')
      ?.trim()
  const ask = field('ask', 'next_ask', 'next_brief')
  if (!ask) return null
  const actions = input.actions ?? input.next_actions
  const buttons = (Array.isArray(actions) ? actions : [])
    .map(a => {
      const action = (a ?? {}) as Record<string, unknown>
      if (typeof action.action === 'string') return action.action.replaceAll('_', ' ')

      return typeof action.label === 'string' ? action.label.trim() : ''
    })
    .filter(Boolean)
    .slice(0, BOX_BUTTONS)
  const recap = field('recap', 'next_recap', 'outcome')

  return [recap, buttons.length > 0 ? `${ask}${NL}Options: ${buttons.join(' / ')}` : ask].filter(Boolean).join(NL + NL)
}

/** The mod's conversation as turns. A shell or slash command row is already its line, so it is not cut. */
function transcriptTurns(messages: SessionMessage[]): Turn[] {
  return messages.map((m): Turn => {
    const text = m.role === 'user' ? m.text : m.text.trim()
    if (m.role === 'user') {
      const row = readCommandRow(text.trim())
      if (!row) return { role: 'person', text, activity: [] }

      return { role: 'person', text: commandRowLine(row) ?? '', activity: [], isVerbatim: true }
    }
    const activity = m.toolUses.flatMap(use => {
      const line =
        use.tool === 'AskUserQuestion'
          ? dialogActivity(dialogQuestions(use.input.questions), dialogOutcome(use))
          : toolActivity(use.tool, use.input)

      return line ? [line] : []
    })

    return { role: 'agent', text, activity }
  })
}

export function transcriptAndLatestPerson(messages: SessionMessage[]) {
  const turns = transcriptTurns(messages)
  return {
    transcript: flattenConversation(turns),
    latestPerson: latestPersonText(turns),
  }
}

type CommandRow =
  | { kind: 'shell'; command: string }
  | { kind: 'output'; stdout: string; stderr: string }
  | { kind: 'slash'; name: string; args: string }

export function readCommandRow(text: string): CommandRow | null {
  const input = text.match(/^<bash-input>([\s\S]*)<\/bash-input>$/)
  if (input) return { kind: 'shell', command: (input[1] ?? '').trim() }
  const output = text.match(/<bash-stdout>([\s\S]*?)<\/bash-stdout><bash-stderr>([\s\S]*?)<\/bash-stderr>/)
  if (output) return { kind: 'output', stdout: (output[1] ?? '').trim(), stderr: (output[2] ?? '').trim() }
  const name = text.match(/<command-name>\/?([^<\s]+)<\/command-name>/)
  if (name)
    return {
      kind: 'slash',
      name: name[1] ?? '',
      args: (text.match(/<command-args>([\s\S]*?)<\/command-args>/)?.[1] ?? '').trim(),
    }

  return null
}

const QUIET_COMMANDS = new Set(['inbox', 'clear'])

export function commandRowLine(row: CommandRow): string | null {
  if (row.kind === 'shell') return `$ ${row.command}`
  if (row.kind === 'slash') return QUIET_COMMANDS.has(row.name) ? null : `/${row.name} ${row.args}`.trim()
  const output = [row.stdout, row.stderr].filter(Boolean).join(NL)

  return output ? `output: ${clip(output, 600)}` : null
}

export function stopKindOf(error: string, message: string): Stop['kind'] {
  if (error === 'rate_limit') return /\bhit your\b.*\blimit\b/i.test(message) ? 'usage-limit' : 'api-error'
  switch (error) {
    case 'authentication_failed':
    case 'oauth_org_not_allowed':
    case 'verification_required':
    case 'cloud_credential_error':
      return 'sign-in'
    case 'billing_error':
    case 'account_on_hold':
      return 'billing'
    default:
      return 'api-error'
  }
}

const SIGN_IN_MESSAGE =
  /\/login\b|invalid api key|invalid auth token|not logged in|authentication (?:required|failed)|login expired|sign in again/i
const BILLING_MESSAGE = /credit balance (?:is )?too low|account is on hold|out of (?:usage )?credits|billing/i

/** The stop an API error's text describes, for an error Claude Code gave no code for. */
export function stopOfMessage(message: string): Pick<Stop, 'kind' | 'detail' | 'resets'> {
  if (/\bhit your\b.*\blimit\b/i.test(message))
    return { kind: 'usage-limit', detail: 'rate_limit', resets: resetTime(message) }
  if (BILLING_MESSAGE.test(message)) return { kind: 'billing', detail: 'billing_error', resets: null }
  if (SIGN_IN_MESSAGE.test(message)) return { kind: 'sign-in', detail: 'authentication_failed', resets: null }
  if (/overloaded/i.test(message)) return { kind: 'api-error', detail: 'overloaded', resets: null }
  if (/rate.?limit|temporarily limiting requests|request rejected \(429\)/i.test(message))
    return { kind: 'api-error', detail: 'rate_limit', resets: null }

  return { kind: 'api-error', detail: 'unknown', resets: null }
}

export function resetTime(message: string): string | null {
  return message.match(/\bresets\s+(?:at\s+)?([^·(\n]+?)\s*(?:\(|·|$)/i)?.[1]?.trim() ?? null
}
