import { expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On } from 'claude-code'

import { fitHistory, historySvg, layout, parseLog } from './graph'

const BAND = {
  plugin: 'branch-band',
  component: 'AbovePrompt',
  props: { hasSurvey: false, isWorking: false, maxRows: 10, bodyColumns: 100 } as never,
} as const

const DIRTY =
  '# branch.oid 1234567abcdef\n# branch.head feature/login\n# branch.upstream origin/feature/login\n# branch.ab +2 -1\n1 .M N... 100644 100644 100644 aa bb src/a.ts\n'
const DETACHED = '# branch.oid a1b2c3d4e5f6\n# branch.head (detached)\n'

const rec = (h: string, p: string, d: string, s: string) => [h, p, d, 'Ada', '1765440000', s].join('\x1f') + '\x1e\n'
const [A, B, F, M] = ['a', 'b', 'd', 'c'].map(c => c.repeat(40)) as [string, string, string, string]
const LOG =
  rec(M, `${A} ${F}`, 'HEAD -> refs/heads/main, refs/remotes/origin/main, refs/remotes/origin/HEAD, tag: refs/tags/v1.0', 'merge feature') +
  rec(F, B, 'refs/heads/feature', 'add login') +
  rec(A, B, '', 'fix typo') +
  rec(B, '', '', 'init')

const LONG = Array.from({ length: 30 }, (_, i) =>
  rec(i.toString(16).padStart(40, '0'), i < 29 ? (i + 1).toString(16).padStart(40, '0') : '', '', `commit ${i}`),
).join('')

const BIG = Array.from({ length: 150 }, (_, i) =>
  rec(i.toString(16).padStart(40, '0'), i < 149 ? (i + 1).toString(16).padStart(40, '0') : '', '', `commit ${i}`),
).join('')

const PANE = 'branch-band-history'
const PANE_PROPS = { title: 'Branch history', isFocused: false, bodyColumns: 80, placement: 'dock', scroll: { offset: 0, bodyRows: 40 }, view: {} } as never

const pane = ($: Engine, surface: 'desktop' | 'terminal', props: unknown = PANE_PROPS) =>
  $.ui.mount({ plugin: 'branch-band', surface, component: 'Pane', requestId: PANE, props: props as never })

type Svgp = { alt: string; source: string; width: number; height: number; isInteractive?: boolean }
const svgs = async (ui: Awaited<ReturnType<Engine['ui']['mount']>>) => (await ui.findAll({ type: 'Svg' })).map(s => s.props as Svgp)

function stubPanes(on: On) {
  const opened: string[] = []
  const closed: string[] = []
  let up = false
  on('ui.open', (_$, e) => {
    opened.push(e.id)
    up = true
    return { value: { isPlaced: true } } as never
  })
  on('ui.close', (_$, e) => {
    closed.push(e.id)
    up = false
    return { value: undefined } as never
  })
  on('ui.panes', () => ({ value: up ? [{ id: PANE, title: 'Branch history', isShown: true, isFocused: false, isPlaced: true }] : [] }) as never)
  return {
    opened,
    closed,
    drop: () => {
      up = false
    },
  }
}

async function session($: Engine, on: On, stdout: string, exitCode = 0, log = '') {
  const clock = mock.clock(on, { now: Date.parse('2026-12-11T10:00:00Z') })
  const { opened, closed, drop } = stubPanes(on)
  on('session.start', async () => ({ cwd: 'C:/work/my-project' }) as never)
  on('session.cwd', () => ({ value: 'C:/work/my-project' }) as never)
  on('process.run', (_$, e) => ({ value: e.argv.includes('log') ? { exitCode: log ? 0 : 128, stdout: log, stderr: '' } : { exitCode, stdout, stderr: '' } }) as never)
  on('ui.render', () => ({ type: 'Text', props: {}, children: ['beneath'] }) as never)
  await $.session.start({ source: 'startup', cwd: 'C:/work/my-project', surface: 'terminal', isInteractive: true } as never)
  return { clock, opened, closed, drop }
}

async function find(ui: Awaited<ReturnType<Engine['ui']['mount']>>, text: string) {
  return (await ui.findAll({ type: 'Text', text })).length
}

test('terminal: branch, dirty dot, ahead/behind and project are Text, not an Svg', async ($, on) => {
  await session($, on, DIRTY)
  const ui = await $.ui.mount({ surface: 'terminal', ...BAND })
  expect(await find(ui, 'feature/login')).toBe(1)
  expect(await find(ui, '●')).toBe(1)
  expect(await find(ui, '↑2')).toBe(1)
  expect(await find(ui, '↓1')).toBe(1)
  expect(await find(ui, '· my-project')).toBe(1)
  expect(await find(ui, 'beneath')).toBe(1)
  expect((await ui.findAll({ type: 'Svg' })).length).toBe(0)
  await ui.unmount()
})

test('desktop: a still glyph Svg in the toggle Button, an animated chip Svg beside it', async ($, on) => {
  await session($, on, DIRTY)
  const ui = await $.ui.mount({ surface: 'desktop', ...BAND })
  const svg = (await ui.findAll({ type: 'Svg' })).map(s => s.props as { alt: string; source: string })
  expect(svg.length).toBe(2)
  const glyph = svg.find(p => p.alt === 'Show branch history')
  const chip = svg.find(p => p.alt.includes('feature/login'))
  expect(glyph?.source).toContain('bb-g')
  expect(glyph?.source).not.toMatch(/@keyframes|animation|<animate/)
  expect(chip?.alt).toContain('uncommitted changes')
  expect(chip?.alt).toContain('2 ahead')
  expect(chip?.source).toContain('bb-pulse')
  expect((await ui.findAll({ type: 'Button' })).length).toBe(1)
  expect(await find(ui, 'beneath')).toBe(1)
  await ui.unmount()
})

test('terminal: detached HEAD shows the 7-char hash and no dirty dot', async ($, on) => {
  await session($, on, DETACHED)
  const ui = await $.ui.mount({ surface: 'terminal', ...BAND })
  expect(await find(ui, 'a1b2c3d')).toBe(1)
  expect(await find(ui, '●')).toBe(0)
  await ui.unmount()
})

test('terminal: outside a repo no row is drawn, the other bands still are', async ($, on) => {
  await session($, on, '', 128)
  const ui = await $.ui.mount({ surface: 'terminal', ...BAND })
  expect(await find(ui, '⎇')).toBe(0)
  expect(await find(ui, 'beneath')).toBe(1)
  await ui.unmount()
})

test('layout: fork and merge lanes', () => {
  const { rows, lanes } = layout(parseLog(LOG))
  expect(rows.map(r => r.col)).toEqual([0, 1, 0, 0])
  expect(rows[0]?.forks).toEqual([1])
  expect(rows[3]?.joins).toEqual([1])
  expect(lanes).toBe(2)
})

test('parseLog: refs classified, origin/HEAD dropped', () => {
  const commits = parseLog(LOG)
  expect(commits[0]?.refs).toEqual([
    { name: 'main', kind: 'head' },
    { name: 'origin/main', kind: 'remote' },
    { name: 'v1.0', kind: 'tag' },
  ])
  expect(commits[0]?.parents.length).toBe(2)
})

test('terminal: ⎇ opens the history Pane and closes it again', async ($, on) => {
  const { opened, closed } = await session($, on, DIRTY, 0, LOG)
  const ui = await $.ui.mount({ surface: 'terminal', ...BAND })
  await ui.press({ key: 'bb-toggle' })
  expect(opened).toEqual([PANE])
  expect(await find(ui, 'aaaaaaa')).toBe(0)
  const p = await pane($, 'terminal')
  expect(await find(p, 'aaaaaaa')).toBeGreaterThanOrEqual(1)
  expect((await p.findAll({ type: 'Text', text: /merge feature/ })).length).toBeGreaterThanOrEqual(1)
  expect((await p.findAll({ type: 'Box' })).filter(b => (b.props as { overflowY?: string }).overflowY === 'scroll').length).toBe(1)
  await ui.press({ key: 'bb-toggle' })
  expect(closed).toEqual([PANE])
  await p.unmount()
  await ui.unmount()
})

test('desktop: invalid XML characters in subject/author never reach the history Svg', async ($, on) => {
  const bad = rec(A, '', '', 'bad\x1b[31m subject\ud800 end').replace('Ada', 'Ev\x1b[31mil\udc00')
  await session($, on, DIRTY, 0, bad)
  const ui = await $.ui.mount({ surface: 'desktop', ...BAND })
  await ui.press({ key: 'bb-toggle' })
  const p = await pane($, 'desktop')
  const g = (await svgs(p))[0]
  expect(g?.source).toContain('subject')
  expect(g?.source).not.toContain('\x1b')
  expect(g?.source).not.toMatch(/[\ud800-\udfff]/)
  await p.unmount()
  await ui.unmount()
})

test('git log argv ends with -- so HEAD is always a revision', async ($, on) => {
  mock.clock(on, { now: Date.parse('2026-12-11T10:00:00Z') })
  stubPanes(on)
  on('session.start', async () => ({ cwd: 'C:/work/my-project' }) as never)
  on('session.cwd', () => ({ value: 'C:/work/my-project' }) as never)
  let logArgv: string[] = []
  on('process.run', (_$, e) => {
    if (e.argv.includes('log')) {
      logArgv = [...e.argv]
      return { value: { exitCode: 0, stdout: LOG, stderr: '' } } as never
    }
    return { value: { exitCode: 0, stdout: DIRTY, stderr: '' } } as never
  })
  on('ui.render', () => ({ type: 'Text', props: {}, children: ['beneath'] }) as never)
  await $.session.start({ source: 'startup', cwd: 'C:/work/my-project', surface: 'desktop', isInteractive: true } as never)
  const ui = await $.ui.mount({ surface: 'desktop', ...BAND })
  await ui.press({ key: 'bb-toggle' })
  expect(logArgv.length).toBeGreaterThan(0)
  expect(logArgv[logArgv.length - 1]).toBe('--')
  await ui.unmount()
})

test('desktop: the glyph opens the Pane; the band keeps only the chip row', async ($, on) => {
  await session($, on, DIRTY, 0, LOG)
  const ui = await $.ui.mount({ surface: 'desktop', ...BAND })
  await ui.press({ key: 'bb-toggle' })
  const band = await svgs(ui)
  expect(band.length).toBe(2)
  expect(band.some(s => s.alt === 'Hide branch history')).toBe(true)
  expect((await ui.findAll({ type: 'Button' })).length).toBe(1)
  const p = await pane($, 'desktop')
  const g = await svgs(p)
  expect(g.length).toBe(1)
  expect(g[0]?.isInteractive).toBe(true)
  expect(g[0]?.source).toContain('.sweep{animation')
  expect(g[0]?.source).toContain('merge feature')
  expect(g[0]?.source).toContain('v1.0')
  expect(g[0]?.source).toContain('⎇ History')
  await p.unmount()
  await ui.unmount()
})

test('desktop: the whole history is one Svg under the caps', async ($, on) => {
  let log = LONG
  mock.clock(on, { now: Date.parse('2026-12-11T10:00:00Z') })
  stubPanes(on)
  on('session.start', async () => ({ cwd: 'C:/work/my-project' }) as never)
  on('session.cwd', () => ({ value: 'C:/work/my-project' }) as never)
  on('process.run', (_$, e) => ({ value: e.argv.includes('log') ? { exitCode: 0, stdout: log, stderr: '' } : { exitCode: 0, stdout: DIRTY, stderr: '' } }) as never)
  on('ui.render', () => ({ type: 'Text', props: {}, children: ['beneath'] }) as never)
  await $.session.start({ source: 'startup', cwd: 'C:/work/my-project', surface: 'desktop', isInteractive: true } as never)
  const ui = await $.ui.mount({ surface: 'desktop', ...BAND })
  await ui.press({ key: 'bb-toggle' })
  let p = await pane($, 'desktop')
  let g = await svgs(p)
  expect(g.length).toBe(1)
  expect(g[0]?.source).toContain('>commit 0<')
  expect(g[0]?.source).toContain('>commit 29<')
  expect(g[0]?.source).toContain('⎇ History')
  expect(g[0]?.source).toContain('30 commits')
  expect(g[0]?.width).toBe(1200)
  expect(g[0]?.height).toBe(30 + 30 * 24 + 8)
  await p.unmount()
  await ui.press({ key: 'bb-toggle' })
  log = BIG
  await ui.press({ key: 'bb-toggle' })
  p = await pane($, 'desktop')
  g = await svgs(p)
  expect(g.length).toBe(1)
  expect(g[0]?.source).toContain('150+ commits')
  expect(g[0]?.source).toContain('>commit 149<')
  expect(g[0]?.source.length).toBeLessThan(131072)
  expect(g[0]?.height).toBe(3638)
  await p.unmount()
  await ui.unmount()
})

test('desktop: polls with unchanged data redraw identical sources, no reveal replay', async ($, on) => {
  const NEW = 'e'.repeat(40)
  let status = DIRTY
  let log = LOG
  const clock = mock.clock(on, { now: Date.parse('2026-12-11T10:00:00Z') })
  stubPanes(on)
  on('session.start', async () => ({ cwd: 'C:/work/my-project' }) as never)
  on('session.cwd', () => ({ value: 'C:/work/my-project' }) as never)
  on('process.run', (_$, e) => ({ value: e.argv.includes('log') ? { exitCode: 0, stdout: log, stderr: '' } : { exitCode: 0, stdout: status, stderr: '' } }) as never)
  on('ui.render', () => ({ type: 'Text', props: {}, children: ['beneath'] }) as never)
  await $.session.start({ source: 'startup', cwd: 'C:/work/my-project', surface: 'desktop', isInteractive: true } as never)
  const ui = await $.ui.mount({ surface: 'desktop', ...BAND })
  await ui.press({ key: 'bb-toggle' })
  const p = await pane($, 'desktop')
  const before = (await svgs(p)).map(s => s.source)
  await clock.advance(9000)
  await ui.redraw()
  await p.redraw()
  expect((await svgs(p)).map(s => s.source)).toEqual(before)

  status = DIRTY.replace('1234567abcdef', NEW)
  log = rec(NEW, M, 'HEAD -> refs/heads/feature/login', 'brand new commit') + LOG
  await clock.advance(3000)
  await ui.redraw()
  await p.redraw()
  const after = (await svgs(p)).map(s => s.source)
  expect(after).not.toEqual(before)
  expect(after.join('')).toContain('brand new commit')
  expect(after.join('')).not.toContain('.sweep{animation')
  await p.unmount()
  await ui.unmount()
})

test('desktop: resizing the pane redraws the identical Svg', async ($, on) => {
  await session($, on, DIRTY, 0, LOG)
  const ui = await $.ui.mount({ surface: 'desktop', ...BAND })
  await ui.press({ key: 'bb-toggle' })
  const p1 = await pane($, 'desktop')
  const a = await svgs(p1)
  await p1.unmount()
  const p2 = await pane($, 'desktop', { ...(PANE_PROPS as object), bodyColumns: 44, placement: 'inline' })
  const b = await svgs(p2)
  expect(b).toEqual(a)
  expect(a[0]?.width).toBe(1200)
  await p2.unmount()
  await ui.unmount()
})

test('a pane closed behind the mod flips the chevron back on the next session start, and reopening reveals again', async ($, on) => {
  const { opened, drop } = await session($, on, DIRTY, 0, LOG)
  const ui = await $.ui.mount({ surface: 'desktop', ...BAND })
  await ui.press({ key: 'bb-toggle' })
  expect((await svgs(ui)).some(s => s.alt === 'Hide branch history')).toBe(true)
  drop()
  await $.session.start({ source: 'startup', cwd: 'C:/work/my-project', surface: 'desktop', isInteractive: true } as never)
  await ui.redraw()
  expect((await svgs(ui)).some(s => s.alt === 'Show branch history')).toBe(true)
  await ui.press({ key: 'bb-toggle' })
  expect(opened.length).toBe(2)
  const p = await pane($, 'desktop')
  expect((await svgs(p))[0]?.source).toContain('.sweep{animation')
  await p.unmount()
  await ui.unmount()
})

test('historySvg: width-independent drawing, fitHistory trims to the caps', () => {
  const { rows, lanes } = layout(parseLog(LOG))
  const o = { lanes, headOid: '', nowSec: 0, isRevealing: false }
  const one = historySvg(rows, { ...o, title: 't' })
  expect(one.height).toBe(30 + 4 * 24 + 8)
  expect(one.svg).not.toContain('viewBox')
  expect(one.svg).toContain('x="100%"')
  expect(one.svg).toContain('calc(100% - 1px)')
  expect(one.svg).toContain('@media (max-width:519px)')
  expect(one.svg).not.toMatch(/mask|var\(--|[{;]r:/)
  const many = parseLog(
    Array.from({ length: 400 }, (_, i) =>
      rec(i.toString(16).padStart(40, '0'), i < 399 ? (i + 1).toString(16).padStart(40, '0') : '', '', 'x'.repeat(300)),
    ).join(''),
  )
  const l = layout(many)
  const f = fitHistory(l.rows, { ...o, lanes: l.lanes, titleOf: s => `${s} of 400` })
  expect(f.shown).toBeLessThan(400)
  expect(f.svg.length).toBeLessThanOrEqual(130000)
  expect(f.height).toBeLessThanOrEqual(4096)
  expect(f.svg).toContain(`${f.shown} of 400`)
})

test('historySvg: every commit has an explicit dot, merges are rings, hover groups hold no text', () => {
  const { rows, lanes } = layout(parseLog(LOG))
  const { svg } = historySvg(rows, { lanes, headOid: '', nowSec: 0, isRevealing: true, title: 't' })
  const circles = svg.match(/<circle\b[^>]*>/g) ?? []
  expect(circles.length).toBe(rows.length)
  for (const c of circles) expect(c).toMatch(/ r="[\d.]+"/)
  expect(circles.filter(c => c.includes('class="o"')).length).toBe(1)
  expect(circles.some(c => /class="[^"]*\bk\b[^"]*\bo\b|class="[^"]*\bo\b[^"]*\bk\b/.test(c))).toBe(false)
  expect(svg).not.toMatch(/<g class="r">(?:(?!<\/g>).)*<text/s)
  expect(svg).not.toMatch(/class="(?:rise|wipe)"|bh-row/)
  expect(svg).toContain('.sweep{animation')
  const head = historySvg(rows, { lanes, headOid: M, nowSec: 0, isRevealing: false, title: 't' }).svg
  expect((head.match(/<circle\b/g) ?? []).length).toBe(rows.length + 2)
  expect(head).not.toContain('sweep{animation')
})

test('there is no ui.scroll hook', async ($, on) => {
  let hit = 0
  on('ui.scroll', () => {
    hit++
    return {} as never
  })
  await session($, on, DIRTY, 0, LONG)
  const ui = await $.ui.mount({ surface: 'desktop', requestId: 'band', ...BAND })
  await ui.press({ key: 'bb-toggle' })
  await $.ui.scroll({ component: 'AbovePrompt', requestId: 'band', offset: 0, by: 5, bodyRows: 10, contentRows: 10, origin: { kind: 'person' } } as never)
  expect(hit).toBe(1)
  await ui.unmount()
})
