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

for (const [answer, expected] of [
  ['Yes', 'fable'],
  ['No', 'claude-opus-5-5'],
] as const) {
  test(`larger model, answer ${answer}, is asked every time`, async ($, on) => {
    const used: (string | undefined)[] = []
    const offered: number[] = []
    on('store.get', () => ({ value: {} }))
    on('ui.invalidate', () => ({ value: undefined }))
    on('tool.call', { tool: 'AskUserQuestion' }, (_, e) => {
      offered.push(e.questions[0]!.options.length)

      return { result: { questions: e.questions, answers: { [e.questions[0]!.question]: answer } } }
    })
    on('agent.spawn', (_, e) => {
      used.push(e.model)

      return { model: e.model ?? '', agentId: `a${used.length}` }
    })

    for (const id of ['1', '2']) {
      await $.agent.spawn({
        tool_use_id: id,
        prompt: 'Design the storage layer',
        description: 'Design storage',
        subagentType: 'general-purpose',
        provider: { plugin: 'engine', tier: 'core' },
        model: 'fable',
        parentModel: 'claude-opus-5-5',
        background: true,
        fork: false,
      })
    }

    expect(used).toEqual([expected, expected])
    expect(offered).toEqual([2, 2])
  })
}

for (const router of [true, false]) {
  test(`SwitchModel with router ${router}`, async ($, on) => {
    let switched = 0
    on('store.get', () => ({ value: { router } }))
    on('tool.call', { tool: 'SwitchModel' }, () => {
      switched += 1

      return { result: {} as never }
    })

    await $.tool.call({ tool: 'SwitchModel', model: 'haiku', tool_use_id: '1' })
    expect(switched).toBe(router ? 0 : 1)
    await $.tool.call({ tool: 'SwitchModel', effort: 'low', tool_use_id: '2' })
    expect(switched).toBe(router ? 1 : 2)
  })
}

for (const isFilled of [true, false]) {
  test(`accepted suggestion, box filled ${isFilled}`, async ($, on) => {
    const sent: { text: string; briefed: number }[] = []
    const filled: string[] = []
    let coached = 0
    const long = 'please fix the thing that is broken somewhere'
    on('store.get', () => ({ value: {} }))
    on('session.messages', () => ({ value: [] }))
    on('model.complete', () => {
      coached += 1

      return { value: { isAnswered: true, text: '{"tip":"name the file","improved":"Fix a.ts"}' } as never }
    })
    on('tool.call', { tool: 'AskUserQuestion' }, (_, e) => ({
      result: { questions: e.questions, answers: { [e.questions[0]!.question]: 'Use suggestion' } },
    }))
    on('prompt.fill', (_, e) => {
      filled.push(e.text)

      return { isFilled, text: isFilled ? e.text : '', cursor: 0 }
    })
    on('prompt.submit', (_, e) => {
      sent.push({ text: e.text, briefed: e.context?.length ?? 0 })

      return { text: e.text }
    })
    const submit = (text: string) =>
      $.prompt.submit({ text, origin: { kind: 'composer' }, wait: false })

    const first = await submit(long)
    expect(filled).toEqual(['Fix a.ts'])

    if (isFilled) {
      expect(first.drop).toContain('name the file')
      expect(sent).toEqual([])
      await submit('Fix a.ts and keep the tests passing')
      // Sent as edited, with the instructions, and not coached again.
      expect(sent).toEqual([{ text: 'Fix a.ts and keep the tests passing', briefed: 1 }])
      expect(coached).toBe(1)
    } else {
      expect(sent).toEqual([{ text: 'Fix a.ts', briefed: 1 }])
    }
  })
}
