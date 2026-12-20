export type Feature = 'router' | 'limit' | 'context' | 'notify' | 'coach'

export type Settings = Record<Feature, boolean>

export type Meters = {
  fiveHourUsed?: number
  resetsAt?: string
  contextTokens?: number
  contextWindow?: number
  contextPercent?: number
}
