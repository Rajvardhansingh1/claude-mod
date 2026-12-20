import type { Feature, Meters, Settings } from '../types'

export const FEATURES: Record<Feature, string> = {
  router: 'Model router',
  limit: '5-hour limit meter',
  context: 'Context meter',
  notify: 'Done notification',
  coach: 'Prompt coach',
}

export const DEFAULTS: Settings = {
  router: true,
  limit: true,
  context: true,
  notify: true,
  coach: true,
}

export type Advice = { tip: string; improved: string }

export const SYSTEM = `You check a prompt sent to a coding agent. Do not answer or carry out the prompt.
tip and improved: only when the prompt lacks something the agent needs to do the remaining work
(goal, target files, done criteria, constraints), given the recent conversation. Then tip says what is
missing in under 20 words and improved is the rewritten prompt, keeping the user's intent and inventing
no facts. Otherwise both are "". A follow-up that the conversation makes clear needs no change.
Reply with JSON only: {"tip":"","improved":""}`

export const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['tip', 'improved'],
  properties: { tip: { type: 'string' }, improved: { type: 'string' } },
}

export function parseAdvice(text: string): Advice | undefined {
  try {
    const raw = JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1))

    return { tip: String(raw.tip ?? ''), improved: String(raw.improved ?? '') }
  } catch {
    return undefined
  }
}

// The standing instructions the router adds to the main model's system prompt.
export const DELEGATION = `# Delegating to smaller models (Control Deck)
You keep your own model for the whole session. Before starting any task with more than one step, tell the user in one line what you will delegate and to which model, and what you will keep and why, even when you keep everything. Never ask the user to switch the session model or to use /model, and never switch it yourself. When a task would suit another model, smaller or larger, start a subagent for that task with the Agent tool and set its \`model\`; a dialog then asks the user, so do not also ask in chat. Set \`model\` to "haiku" (lookups, searches, renames, mechanical edits) or "sonnet" (well-scoped features, fixes, tests), or to a larger model than yours for work that is beyond you. This applies to every subagent you start, including those a project's workflow calls for: pick the smallest model that can do that piece, and keep hard or ambiguous work on your own model.
Do a task yourself when writing the brief and checking the result would cost more than doing it, such as a one-line edit or a single read, or when it depends on much of this conversation.
Brief the subagent with the goal, the files involved, the constraints and what done looks like. Tell it that if it needs input from the user, it must stop and return the question as its result.
When it returns a question, ask the user, then send the answer to that same subagent (SendMessage with its agent id) so it keeps its progress. If it cannot be resumed, start a new one with the question, the answer and what was already done.
Do not poll a running subagent; wait for its completion notice. Check its result before relying on it. If the result is wrong or incomplete, retry on a larger model or do the work yourself. When it finishes, report the task back to the user in your own reply, naming the model it ran on.`

const RANKS = { haiku: 0, sonnet: 1, opus: 2, fable: 3 } as const

function rank(model: string): number {
  const family = (Object.keys(RANKS) as (keyof typeof RANKS)[]).find(f => model.includes(f))

  return RANKS[family ?? 'opus']
}

/** True when `model` and `parent` are different model families. */
export function isOtherModel(model: string, parent: string): boolean {
  return rank(model) !== rank(parent)
}

/** True when `model` is a smaller model than `parent`. */
export function isSmaller(model: string, parent: string): boolean {
  return rank(model) < rank(parent)
}

function compactNumber(n: number): string {
  return n >= 1_000_000
    ? `${+(n / 1_000_000).toFixed(1)}M`
    : `${Math.round(n / 1000)}k`
}

export function limitText(m: Meters): string {
  if (m.fiveHourUsed === undefined) {
    return '5h limit: shows after the first reply'
  }

  const left = Math.max(0, Math.round(100 - m.fiveHourUsed))
  const reset = m.resetsAt ? new Date(m.resetsAt) : undefined
  const at = reset
    ? `, resets ${String(reset.getHours()).padStart(2, '0')}:${String(reset.getMinutes()).padStart(2, '0')}`
    : ''

  return `5h limit: ${left}% left${at}`
}

export function contextText(m: Meters): string {
  if (m.contextWindow === undefined) {
    return 'context: unknown'
  }

  if (m.contextTokens === undefined) {
    return `context: 0 of ${compactNumber(m.contextWindow)}`
  }

  const percent = m.contextPercent ?? 0
  const advice = percent >= 70 ? 'compact now' : 'can compact'

  return `context: ${compactNumber(m.contextTokens)} of ${compactNumber(m.contextWindow)} (${percent}%), ${advice}`
}
