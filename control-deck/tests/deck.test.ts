import { expect, test } from 'claude-code/testing'

import { contextText, isSmaller, limitText, parseAdvice } from '../hooks/logic'

test('the meters read as text', () => {
  expect(limitText({ fiveHourUsed: 58 })).toBe('5h limit: 42% left')
  expect(contextText({ contextTokens: 150000, contextWindow: 200000, contextPercent: 75 })).toBe(
    'context: 150k of 200k (75%), compact now',
  )
})

test('advice is parsed, and a bad reply is dropped', () => {
  expect(parseAdvice('```json\n{"tip":"t","improved":"i"}\n```')?.improved).toBe('i')
  expect(parseAdvice('no json')).toBeUndefined()
  expect(isSmaller('sonnet', 'claude-opus-5-5')).toBe(true)
  expect(isSmaller('sonnet', 'claude-haiku-5-5')).toBe(false)
  expect(isSmaller('claude-opus-5-5', 'claude-fable-5-2')).toBe(true)
})

for (const [answer, model, expected, asked] of [
  ['Yes', 'haiku', 'haiku', 2],
  ['Yes for this session', 'haiku', 'haiku', 1],
  ['No', 'sonnet', 'claude-opus-5-5', 2],
  [undefined, 'sonnet', 'claude-opus-5-5', 2],
  ['Yes', 'opus', 'opus', 0],
] as const) {
  test(`subagent on ${model}, answer ${answer}`, async ($, on) => {
    const used: (string | undefined)[] = []
    let asks = 0
    on('store.get', () => ({ value: {} }))
    on('ui.invalidate', () => ({ value: undefined }))
    on('tool.call', { tool: 'AskUserQuestion' }, (_, e) => {
      asks += 1

      return answer === undefined
        ? { deny: 'dismissed' }
        : { result: { questions: e.questions, answers: { [e.questions[0]!.question]: answer } } }
    })
    on('agent.spawn', (_, e) => {
      used.push(e.model)

      return { model: e.model ?? '', agentId: `a${used.length}` }
    })

    for (const id of ['1', '2']) {
      await $.agent.spawn({
        tool_use_id: id,
        prompt: 'Find the config files',
        description: 'Find config files',
        subagentType: 'general-purpose',
        provider: { plugin: 'engine', tier: 'core' },
        model,
        parentModel: 'claude-opus-5-5',
        background: true,
        fork: false,
      })
    }

    expect(used).toEqual([expected, expected])
    expect(asks).toBe(asked)
  })
}

for (const router of [true, false]) {
  test(`delegation instructions with router ${router}`, async ($, on) => {
    const sent: number[] = []
    on('store.get', () => ({ value: { router, coach: false } }))
    on('session.compact', () => ({ skip: 'test' }))
    on('prompt.submit', (_, e) => {
      sent.push(e.context?.length ?? 0)

      return { text: e.text }
    })
    const submit = () => $.prompt.submit({ text: 'hello', origin: { kind: 'composer' }, wait: false })

    await submit()
    await submit()
    await $.session.compact({ trigger: 'manual', messages: [] })
    await submit()

    expect(sent).toEqual(router ? [1, 0, 1] : [0, 0, 0])
  })
}
