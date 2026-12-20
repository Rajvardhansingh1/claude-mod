import type { EngineInterface, Register } from 'claude-code'

import type { Feature, Meters, Settings } from '../types'
import {
  DEFAULTS,
  DELEGATION,
  FEATURES,
  SCHEMA,
  SYSTEM,
  contextText,
  isOtherModel,
  isSmaller,
  limitText,
  parseAdvice,
} from './logic'
import type { Advice } from './logic'

const PANE = 'control-deck'
// What the drawings read. `$.store` holds the toggles across sessions; a redraw
// is asked for on each change, so this also works on builds without `$.state`.
let shownSettings: Settings = DEFAULTS
let shownMeters: Meters = {}

// Running subagents by id, and whether smaller models are approved until /clear.
// A larger model costs more, so it is asked for every time.
const running = new Map<string, string>()
let isApprovedForSession = false
// Agent calls kept on the main model, by tool_use_id, so the model can be told.
const keptOnMain = new Set<string>()

const TOAST_SCRIPT = `
[Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null
$xml = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent([Windows.UI.Notifications.ToastTemplateType]::ToastText02)
$text = $xml.GetElementsByTagName('text')
$text.Item(0).AppendChild($xml.CreateTextNode($env:DECK_TITLE)) > $null
$text.Item(1).AppendChild($xml.CreateTextNode($env:DECK_BODY)) > $null
$app = '{1AC14E77-02E7-4E5D-B744-2EB1AE5198B7}\\WindowsPowerShell\\v1.0\\powershell.exe'
[Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier($app).Show([Windows.UI.Notifications.ToastNotification]::new($xml))
`

async function loadSettings($: EngineInterface): Promise<Settings> {
  const stored = (await $.store.get('settings')) as Partial<Settings> | undefined
  const settings = { ...DEFAULTS, ...stored }
  shownSettings = settings

  return settings
}

async function setFeature($: EngineInterface, feature: Feature, isOn: boolean) {
  const settings = { ...(await loadSettings($)), [feature]: isOn }
  await $.store.set('settings', settings)
  shownSettings = settings
  $.ui.invalidate('ui.render')
}

async function refreshMeters($: EngineInterface): Promise<Meters> {
  const usage = await $.session.usage()
  const fiveHour = usage.rateLimits.find(l => l.kind === 'five_hour')
  const meters: Meters = {
    fiveHourUsed: fiveHour?.percentUsed,
    resetsAt: fiveHour?.resetsAt,
    contextTokens: usage.context.tokens,
    contextWindow: usage.context.window,
    contextPercent: usage.context.percent,
  }
  shownMeters = meters
  $.ui.invalidate('ui.render')

  return meters
}

function meterLine(settings: Settings, meters: Meters): string {
  return [
    settings.limit ? limitText(meters) : '',
    settings.context ? contextText(meters) : '',
  ]
    .filter(Boolean)
    .join('  |  ')
}

async function compact($: EngineInterface) {
  try {
    const result = await $.session.compact()
    $.ui.toast('skip' in result && result.skip ? `Not compacted: ${result.skip}` : 'Context compacted')
    await refreshMeters($)
  } catch {
    $.ui.toast('Cannot compact now. Try /compact when the turn has ended.')
  }
}

async function notify($: EngineInterface, title: string, body: string) {
  try {
    const { exitCode } = await $.process.run(
      ['powershell.exe', '-NoProfile', '-NonInteractive', '-Command', TOAST_SCRIPT],
      { env: { DECK_TITLE: title, DECK_BODY: body }, timeoutMs: 15000 },
    )

    if (exitCode !== 0) {
      await $.ui.notify(body, { title })
    }
  } catch {
    await $.ui.notify(body, { title })
  }
}

async function analyze($: EngineInterface, prompt: string): Promise<Advice | undefined> {
  const recent = (await $.session.messages())
    .slice(-6)
    .map(m => `${m.role}: ${m.text.slice(0, 500)}`)
    .join('\n')
  const reply = await $.model.complete({
    model: 'haiku',
    system: SYSTEM,
    prompt: `Recent conversation:\n${recent || '(none)'}\n\nNew prompt:\n${prompt.slice(0, 6000)}`,
    schema: SCHEMA,
    maxTokens: 1500,
    timeoutMs: 15000,
  })

  return reply.isAnswered ? parseAdvice(reply.text) : undefined
}

// A dismissed dialog, or a run with no one to ask, keeps things as they are.
async function ask($: EngineInterface, question: string, options: string[]) {
  try {
    return await $.ui.ask(question, options)
  } catch {
    return undefined
  }
}

// True when the person lets a subagent run on `model`. With no one to ask, no.
async function isApproved(
  $: EngineInterface,
  model: string,
  task: string,
  isLess: boolean,
): Promise<boolean> {
  if (isLess && isApprovedForSession) {
    return true
  }

  const options = isLess ? ['Yes', 'Yes for this session', 'No'] : ['Yes', 'No']
  const answer = await ask($, `Run "${task}" on a ${model} subagent?`, options)

  if (answer === 'Yes for this session') {
    isApprovedForSession = true
  }

  return answer === 'Yes' || answer === 'Yes for this session'
}

export const register: Register = on => {
  let folder = ''
  // The delegation instructions go in once; a compaction or /clear drops them.
  let isBriefed = false
  // Set while a suggested prompt waits in the box, so it is not coached again.
  let isSuggestionFilled = false

  on('session.start', async ($, e, next) => {
    folder = e.cwd.split(/[\\/]/).filter(Boolean).pop() ?? ''
    await $.command.register({
      name: 'deck',
      description: 'Control Deck: status and toggles. /deck [router|limit|context|notify|coach] [on|off]',
    })
    await loadSettings($)
    await refreshMeters($)

    return next(e)
  })

  on('command.run', { command: 'deck' }, async ($, e) => {
    const [name = '', value = ''] = e.args.trim().toLowerCase().split(/\s+/)
    let settings = await loadSettings($)

    if (name === 'test') {
      await notify($, 'Claude Code', 'Test notification from Control Deck')

      return { text: 'Test notification sent.' }
    }

    if (name !== '') {
      const features = name === 'all' ? (Object.keys(FEATURES) as Feature[]) : [name as Feature]

      if (!features.every(f => f in FEATURES) || !['on', 'off', ''].includes(value)) {
        return { text: 'Usage: /deck [router|limit|context|notify|coach|all] [on|off], or /deck test' }
      }

      for (const f of features) {
        await setFeature($, f, value === '' ? !settings[f] : value === 'on')
      }

      settings = await loadSettings($)
    } else {
      void $.ui.open({ id: PANE, title: 'Control Deck' })
    }

    const rows = (Object.keys(FEATURES) as Feature[]).map(
      f => `${settings[f] ? 'on ' : 'off'}  ${f.padEnd(8)} ${FEATURES[f]}`,
    )
    const meters = meterLine(settings, await refreshMeters($))

    return { text: [...rows, meters, 'Toggle with /deck <name> on|off'].filter(Boolean).join('\n') }
  })

  on('prompt.submit', async ($, e, next) => {
    const kind = e.origin?.kind
    const isPerson = kind === undefined || kind === 'composer' || kind === 'bridge' || kind === 'sdk'

    if (!isPerson || e.command || e.isMeta || e.turnId !== undefined) {
      return next(e)
    }

    const settings = await loadSettings($)
    let context = e.context

    const isBriefing = settings.router && !isBriefed

    if (isBriefing) {
      context = [...(context ?? []), DELEGATION]
    }

    // Marked only here: a prompt held back below never reaches the model.
    const send = (text: string) => {
      isBriefed ||= isBriefing

      return next({ ...e, context, text })
    }
    const isSuggestion = isSuggestionFilled
    isSuggestionFilled = false

    // Short replies ("yes", "continue") are follow-ups, not new tasks.
    if (isSuggestion || !settings.coach || e.text.trim().length < 25) {
      return send(e.text)
    }

    const advice = await analyze($, e.text)

    if (!advice) {
      return send(e.text)
    }

    let text = e.text

    if (advice.improved) {
      const answer = await ask(
        $,
        `Prompt tip: ${advice.tip}\n\nSuggested prompt:\n${advice.improved}\n\nSend the suggested prompt instead?`,
        ['Use suggestion', 'Keep mine'],
      )

      if (answer === 'Use suggestion') {
        // Holding the prompt back would lose what is attached to it.
        if (!e.attachments?.length && (await $.prompt.fill({ text: advice.improved })).isFilled) {
          isSuggestionFilled = true

          return {
            drop: `Tip: ${advice.tip}\nThe suggested prompt is in your prompt box. Edit it if you like, then press Enter.`,
          }
        }

        text = advice.improved
      }
    }

    return send(text)
  })

  on('session.compact', ($, e, next) => {
    isBriefed = false

    return next(e)
  })

  on('agent.spawn', async ($, e, next) => {
    let model = e.model
    const isSwitched =
      !e.fork && !e.resume && model !== undefined && isOtherModel(model, e.parentModel)

    if (isSwitched && (await loadSettings($)).router) {
      const isLess = isSmaller(model!, e.parentModel)

      if (!(await isApproved($, model!, e.description, isLess))) {
        model = e.parentModel
        keptOnMain.add(e.tool_use_id)
      }
    }

    const started = await next({ ...e, model })

    if (started.agentId !== undefined) {
      running.set(started.agentId, model ?? started.model ?? e.parentModel)
      $.ui.invalidate('ui.render')
    }

    return started
  })

  on('tool.call', { tool: 'Agent' }, async ($, e, next) => {
    const ran = await next(e)

    if (!keptOnMain.delete(e.tool_use_id) || ran.deny !== undefined) {
      return ran
    }

    const note = 'Control Deck: the other model was not approved, so this subagent runs on your own model.'

    return { ...ran, context: [...(ran.context ?? []), note] }
  })

  // The session keeps the model the person chose.
  on('tool.call', { tool: 'SwitchModel' }, async ($, e, next) => {
    if (e.agentId !== undefined || e.model === undefined || !(await loadSettings($)).router) {
      return next(e)
    }

    return {
      deny: 'Control Deck: the session keeps its model. Run the task in an Agent subagent with that model instead.',
    }
  })

  on('session.end', ($, e, next) => {
    running.clear()
    isBriefed = false
    isSuggestionFilled = false
    isApprovedForSession = false

    return next(e)
  })

  on('turn.complete', async ($, e, next) => {
    if (e.agentId !== undefined) {
      if (running.delete(e.agentId)) {
        $.ui.invalidate('ui.render')
      }

      return next(e)
    }

    const settings = await loadSettings($)
    await refreshMeters($)

    if (settings.notify && e.reason !== 'aborted') {
      const done = running.size === 0 ? 'The work is done.' : `Waiting on ${running.size} subagent(s).`
      const body = e.reason === 'answer' ? done : 'The session stopped with an error.'
      // Not awaited: the turn should not wait on PowerShell.
      void notify($, `Claude Code: ${folder}`, body)
    }

    return next(e)
  })

  on('session.measure', async ($, e, next) => {
    await refreshMeters($)

    return next(e)
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const settings = shownSettings
    const meters = shownMeters
    const agents = running.size === 0 ? '' : `subagents: ${[...running.values()].join(', ')}`
    const line = [meterLine(settings, meters), agents].filter(Boolean).join('  |  ')

    if (e.props.hasSurvey || !line) {
      return next(e)
    }

    const { Box, Button, Text } = $.ui.resolve(e)

    return (
      <Box gap={1}>
        <Text dimColor>{line}</Text>
        {settings.context && (
          <Button key="compact" label="Compact" hotkey="c" onPress={() => compact($)} />
        )}
        <Button
          key="deck"
          label="Toggles"
          hotkey="t"
          onPress={() => {
            void $.ui.open({ id: PANE, title: 'Control Deck' })
          }}
        />
      </Box>
    )
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const { Box, Button, Text } = $.ui.resolve(e)
    const settings = shownSettings
    const meters = shownMeters

    return (
      <Box flexDirection="column">
        {(Object.keys(FEATURES) as Feature[]).map(f => (
          <Button
            key={f}
            plain
            label={`${settings[f] ? '[on] ' : '[off]'} ${FEATURES[f]}`}
            onPress={() => setFeature($, f, !settings[f])}
          />
        ))}
        <Text dimColor>{limitText(meters)}</Text>
        <Text dimColor>{contextText(meters)}</Text>
      </Box>
    )
  })
}
