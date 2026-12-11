export type Branch = {
  name: string // branch name, or 7-char oid when detached
  oid: string // full HEAD oid, '' when unborn
  isDetached: boolean
  isDirty: boolean
  ahead: number
  behind: number
  project: string // basename of the session cwd
  changedAt: number // clock ms of the last branch-name change; 0 = never
}

export type Ref = { name: string; kind: 'head' | 'branch' | 'remote' | 'tag' }

export type Commit = {
  hash: string
  parents: string[]
  refs: Ref[]
  author: string
  time: number // unix sec
  subject: string
}

export type History = {
  isOpen: boolean
  openedAt: number // clock ms of the last pane open
  loadedAt: number // clock ms of the last open or commit change; the graph's "now"
  commits: Commit[]
  isLoading: boolean
  error: string | null
}

declare module 'claude-code' {
  interface PluginState {
    'branch-band': { branch: Branch | null; history: History }
  }
}
