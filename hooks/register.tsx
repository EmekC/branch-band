import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register } from 'claude-code'

import type { Branch, History } from '../types'
import { parseLog, layout, fitHistory, PANE_W, terminalLanes, LANES, cut, xml, FONT, MONO } from './graph'

const branch = atom({ plugin: 'branch-band', key: 'branch' } as const, null)
const history = atom(
  { plugin: 'branch-band', key: 'history' } as const,
  { isOpen: false, openedAt: 0, loadedAt: 0, commits: [], isLoading: false, error: null } as History,
)

const POLL_MS = 3000
const FRESH_MS = 4000
const H = 34
const VIOLET = '#b18cff'
const TEAL = '#5eead4'
const AMBER = '#f5a524'
const AHEAD = '#5fbf8f'
const BEHIND = '#e0846b'
const LOG_LIMIT = 150
const PANE = 'branch-band-history'

// Polls never overlap: a slow `git status` just skips the ticks it covers.
let busy = false
let loading = false

let revealedFor = 0
let lastCommits: History['commits'] | null = null
let lastLayout: ReturnType<typeof layout> = { rows: [], lanes: 0 }
const layoutOf = (c: History['commits']) => (c === lastCommits ? lastLayout : ((lastCommits = c), (lastLayout = layout(c))))

type Found = Omit<Branch, 'changedAt'>

// `git status --porcelain=v2 --branch`: `# branch.*` headers, then one line per changed path.
const parse = (stdout: string, cwd: string): Found => {
  let oid = ''
  let head = ''
  let ahead = 0
  let behind = 0
  let isDirty = false
  for (const line of stdout.split(/\r?\n/)) {
    if (line.startsWith('# branch.oid ')) oid = line.slice(13).trim()
    else if (line.startsWith('# branch.head ')) head = line.slice(14).trim()
    else if (line.startsWith('# branch.ab ')) {
      const m = /\+(\d+) -(\d+)/.exec(line)
      if (m) {
        ahead = parseInt(m[1] ?? '0', 10)
        behind = parseInt(m[2] ?? '0', 10)
      }
    } else if (line !== '' && !line.startsWith('#')) isDirty = true
  }
  const isDetached = head === '(detached)'
  return {
    name: isDetached ? oid.slice(0, 7) : head,
    oid: oid === '(initial)' ? '' : oid,
    isDetached,
    isDirty,
    ahead,
    behind,
    project: cwd.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || cwd,
  }
}

async function poll($: EngineInterface): Promise<void> {
  if (busy) return
  busy = true
  try {
    const cwd = await $.session.cwd()
    const ran = await $.process
      .run(['git', '--no-optional-locks', '-C', cwd, 'status', '--porcelain=v2', '--branch'], { timeoutMs: 4000 })
      .catch(() => null)
    const found = ran && ran.exitCode === 0 ? parse(ran.stdout, cwd) : null
    const prev = await read($, branch)
    const key = (b: Found | null) => b && [b.name, b.oid, b.isDetached, b.isDirty, b.ahead, b.behind, b.project].join('|')
    if (key(prev) === key(found)) return
    const changedAt = prev && found && prev.name !== found.name ? await $.clock.now() : (prev?.changedAt ?? 0)
    await update($, branch, () => (found ? { ...found, changedAt } : null))
    if (prev?.oid !== found?.oid && (await read($, history)).isOpen) void loadHistory($)
  } finally {
    busy = false
  }
}

const sig = (commits: History['commits']): string => commits.map(c => c.hash + c.refs.map(r => r.name).join()).join()

async function loadHistory($: EngineInterface): Promise<void> {
  if (loading) return
  loading = true
  try {
    const cwd = await $.session.cwd()
    const ran = await $.process
      .run(
        [
          'git', '--no-optional-locks', '-C', cwd, 'log', '--branches', '--remotes', '--tags', 'HEAD', '--topo-order',
          '--decorate=full', '--format=%H%x1f%P%x1f%D%x1f%an%x1f%ct%x1f%s%x1e', '-n', String(LOG_LIMIT), '--',
        ],
        { timeoutMs: 8000 },
      )
      .catch(() => null)
    const now = await $.clock.now()
    if (!ran || ran.exitCode !== 0) {
      await update($, history, p => ({ ...p, isLoading: false, error: 'No commits yet' }))
      return
    }
    const commits = parseLog(ran.stdout)
    await update($, history, p => {
      if (!p.isLoading && sig(commits) === sig(p.commits)) return p
      return { ...p, commits, isLoading: false, error: null, loadedAt: now }
    })
  } finally {
    loading = false
  }
}

async function togglePane($: EngineInterface): Promise<void> {
  const isUp = (await $.ui.panes().catch(() => [])).some(p => p.id === PANE)
  if (isUp) {
    await $.ui.close({ id: PANE })
    await update($, history, p => (p.isOpen ? { ...p, isOpen: false } : p))
    return
  }
  const at = await $.clock.now()
  await update($, history, p => ({ ...p, isOpen: true, openedAt: at, loadedAt: at, isLoading: p.commits.length === 0, error: null }))
  await $.ui.open({ id: PANE, title: 'Branch history' })
  await loadHistory($)
}

type PaneArt = { svg: string; height: number; alt: string }
let paneMemo: { key: string; out: PaneArt } | null = null
function paneArt(hist: History, headOid: string, project: string): PaneArt {
  const key = [sig(hist.commits), headOid, hist.loadedAt, project].join('|')
  if (paneMemo?.key === key) return paneMemo.out
  const isRevealing = revealedFor !== hist.openedAt
  revealedFor = hist.openedAt
  const { rows, lanes } = layoutOf(hist.commits)
  const n = rows.length
  const total = `${n}${n === LOG_LIMIT ? '+' : ''}`
  const g = fitHistory(rows, {
    lanes,
    headOid,
    nowSec: Math.floor(hist.loadedAt / 1000),
    isRevealing,
    titleOf: shown => `${shown < n ? `${shown} of ` : ''}${total} commits · ${project}`,
  })
  const out = { svg: g.svg, height: g.height, alt: `Commit history, ${g.shown < n ? `${g.shown} of ` : ''}${total} commits, ${project}` }
  paneMemo = { key, out }
  return out
}

// Left to right: git glyph + chevron (the button), pill with the name (and the dirty dot), ahead/behind, project.
// Two drawings: `glyphSvg` is still (the desktop only allows a still Svg inside a Button) and is the press target;
// `svg` holds everything animated (sheen, dirty dot, pill) and sits beside the button.
// Spacing is baked into the Svgs (a Box's padding is in whole terminal cells, too coarse): the row is `H` tall with
// everything centred on `CY`, the glyph's left edge sits `INSET` in (the history panel's title text uses the same x),
// and the glyph button and the pill are `PILL_X` + the glyph's right padding (about 6 px) apart.
const GLYPH_W = 43
const PILL_X = 2
const CY = H / 2
const INSET = 14

const chipSvg = (
  b: Branch,
  maxW: number,
  isFresh: boolean,
  isOpen: boolean,
): { glyphSvg: string; svg: string; width: number } => {
  const layout = (name: string, showProject: boolean) => {
    const project = cut(b.project, 24)
    const nameW = 7.2 * name.length
    // 10 px of padding on each side of the name; with the dirty dot: name, 7 px, the 6.5 px dot, 10 px.
    const pillW = 10 + nameW + (b.isDirty ? 23.5 : 10)
    let x = PILL_X + pillW + 10
    const ab = [b.ahead ? `↑${b.ahead}` : '', b.behind ? `↓${b.behind}` : ''].filter(Boolean)
    const abX = x
    if (ab.length) x += 6.6 * ab.join(' ').length + 10
    const dotX = x
    let end = x
    if (showProject) end = x + 10 + 7.0 * project.length
    return { name, project, nameW, pillW, ab, abX, dotX, showProject, width: Math.round(end + 4) }
  }

  let l = layout(b.name, true)
  const room = maxW - GLYPH_W
  if (l.width > room) {
    const keep = Math.max(4, b.name.length - Math.ceil((l.width - room) / 7.2))
    l = layout(cut(b.name, keep), true)
    if (l.width > room) l = layout(l.name, false)
  }

  const g = b.isDetached ? ['#8a8a8a', '#c4c4c4'] : [VIOLET, TEAL]
  const p = b.isDetached ? ['#9a9a9a', '.14', '#9a9a9a', '.08'] : [VIOLET, '.18', TEAL, '.10']
  const cx = PILL_X + 10 + l.nameW + 7 + 3.25

  const glyph = `<g stroke="url(#bb-g)" stroke-width="1.8" stroke-linecap="round" fill="none"><path d="M5 6.8V15.2"/><path d="M12.5 9.3C12.5 13.2 5 12.2 5 15.2" fill="none"/></g><g fill="url(#bb-g)"><circle cx="5" cy="4.5" r="2.3"/><circle cx="5" cy="17.5" r="2.3"/><circle cx="12.5" cy="7" r="2.3"/></g>`
  const abText = l.ab.length
    ? `<text class="m" x="${l.abX}" y="${CY + 4}" font-family="${FONT}" font-size="11.5" font-variant-numeric="tabular-nums">${l.ab
        .map(s => `<tspan fill="${s.startsWith('↑') ? AHEAD : BEHIND}">${s}</tspan>`)
        .join(' ')}</text>`
    : ''
  const projText = l.showProject
    ? `<text class="m" x="${l.dotX}" y="${CY + 4.2}" font-family="${FONT}" font-size="12.5">·</text><text class="m" x="${l.dotX + 10}" y="${CY + 4.2}" font-family="${FONT}" font-size="12.5">${xml(l.project)}</text>`
    : ''

  const glyphSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="${GLYPH_W}" height="${H}" viewBox="0 0 ${GLYPH_W} ${H}">
<defs>
<linearGradient id="bb-g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${g[0]}"/><stop offset="1" stop-color="${g[1]}"/></linearGradient>
<filter id="bb-glow" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="1.4"/></filter>
</defs>
<g transform="translate(${INSET - 2.7} ${CY - 11})">
<g filter="url(#bb-glow)" opacity="${isOpen ? '.9' : '.55'}">${glyph}</g>
<g>${glyph}</g>
</g>
<path transform="translate(${INSET + 14} ${CY - 7})" d="${isOpen ? 'M9 3l-4 4 4 4' : 'M5 3l4 4-4 4'}" stroke="url(#bb-g)" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
</svg>`
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${l.width}" height="${H}" viewBox="0 0 ${l.width} ${H}">
<style>
.t{fill:#1f1f1f}.m{fill:#8a8a8a}
@media (prefers-color-scheme: dark){.t{fill:#f2f2f2}.m{fill:#9a9a9a}}
.halo{transform-box:fill-box;transform-origin:center;animation:bb-pulse 2s ease-out infinite}
@keyframes bb-pulse{0%{opacity:.6;transform:scale(1)}100%{opacity:0;transform:scale(2.6)}}
.sh{animation:bb-sweep 1.2s cubic-bezier(.2,.7,.2,1) 1 both}
@keyframes bb-sweep{from{transform:skewX(-20deg) translateX(0)}to{transform:skewX(-20deg) translateX(${l.pillW + 60}px)}}
.fl{animation:bb-pop 1.2s ease-out 1}
@keyframes bb-pop{0%{stroke-opacity:1;stroke-width:2}100%{stroke-opacity:.6;stroke-width:1}}
@media (prefers-reduced-motion: reduce){.halo,.sh{display:none}.fl{animation:none}}
</style>
<defs>
<linearGradient id="bb-g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${g[0]}"/><stop offset="1" stop-color="${g[1]}"/></linearGradient>
<linearGradient id="bb-p" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${p[0]}" stop-opacity="${p[1]}"/><stop offset="1" stop-color="${p[2]}" stop-opacity="${p[3]}"/></linearGradient>
<linearGradient id="bb-s" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".55"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>
<clipPath id="bb-c"><rect x="${PILL_X}" y="${CY - 10}" width="${l.pillW}" height="20" rx="10"/></clipPath>
</defs>
<rect class="pill${isFresh ? ' fl' : ''}" x="${PILL_X}" y="${CY - 10}" width="${l.pillW}" height="20" rx="10" fill="url(#bb-p)" stroke="url(#bb-g)" stroke-opacity=".6" stroke-width="1"${b.isDetached ? ' stroke-dasharray="3 2"' : ''}/>
<text class="t" x="${PILL_X + 10}" y="${CY + 4.2}" font-family="${MONO}" font-size="12" font-weight="600">${xml(l.name)}</text>
${b.isDirty ? `<circle class="halo" cx="${cx}" cy="${CY}" r="3.25" fill="${AMBER}"/><circle cx="${cx}" cy="${CY}" r="3.25" fill="${AMBER}"/>` : ''}
${isFresh ? `<g clip-path="url(#bb-c)"><rect class="sh" x="-30" y="0" width="24" height="${H}" fill="url(#bb-s)" transform="skewX(-20)"/></g>` : ''}
${abText}${projText}
</svg>`
  return { glyphSvg, svg, width: l.width }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    const started = await next(e)
    await poll($)
    const isUp = (await $.ui.panes().catch(() => [])).some(p => p.id === PANE)
    if (isUp !== (await read($, history)).isOpen) await update($, history, p => ({ ...p, isOpen: isUp }))
    if (isUp) void loadHistory($)
    $.clock.every(POLL_MS, () => {
      void poll($)
    })
    return started
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const b = await read($, branch)
    if (b === null || e.props.hasSurvey) return next(e)
    // Draw this row with the other mods' bands beneath it. Claude Code's own placeholder ({ type: 'engine' }) is
    // never nested: the desktop drops a band that nests it.
    const drawn = await Promise.resolve(next(e)).catch(() => null)
    const below = drawn && typeof drawn === 'object' && (drawn as { type?: string }).type !== 'engine' ? drawn : null

    const ui = $.ui.resolve(e)
    const { Box, Text, Button } = ui
    const hist = await read($, history)
    const now = await $.clock.now()

    // The terminal's element table is completed with an `Svg` that draws nothing: test the surface too.
    if (e.surface !== 'terminal' && 'Svg' in ui) {
      const { Svg } = ui
      const isFresh = b.changedAt > 0 && now - b.changedAt < FRESH_MS
      const maxW = Math.max(160, (e.props.bodyColumns || 100) * 8 - 24)
      const { glyphSvg, svg, width } = chipSvg(b, maxW, isFresh, hist.isOpen)
      const alt = `Branch ${b.name}${b.isDetached ? ' (detached)' : ''}${b.isDirty ? ', uncommitted changes' : ''}${b.ahead ? `, ${b.ahead} ahead` : ''}${b.behind ? `, ${b.behind} behind` : ''}, ${b.project}`

      return (
        <Box flexDirection="column">
          <Box flexDirection="row" alignItems="center">
            <Button key="bb-toggle" label={hist.isOpen ? 'Hide branch history' : 'Show branch history'} plain onPress={() => togglePane($)}>
              <Svg source={glyphSvg} alt={hist.isOpen ? 'Hide branch history' : 'Show branch history'} width={GLYPH_W} height={H} />
            </Button>
            <Svg source={svg} alt={alt} width={width} height={H} />
          </Box>
          {below}
        </Box>
      )
    }

    return (
      <Box flexDirection="column">
        <Box flexDirection="row" gap={1}>
          <Button key="bb-toggle" label="⎇" plain onPress={() => togglePane($)} />
          <Text bold wrap="truncate-end">
            {b.name}
          </Text>
          {b.isDirty ? <Text color={AMBER}>●</Text> : null}
          {b.ahead ? <Text color={AHEAD}>{`↑${b.ahead}`}</Text> : null}
          {b.behind ? <Text color={BEHIND}>{`↓${b.behind}`}</Text> : null}
          <Text dimColor>{`· ${b.project}`}</Text>
        </Box>
        {below}
      </Box>
    )
  })

  on('ui.close', async ($, e, next) => {
    const r = await next(e)
    if (e.id === PANE) await update($, history, p => (p.isOpen ? { ...p, isOpen: false } : p))
    return r
  })

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    const hist = await read($, history)
    const b = await read($, branch)
    const ui = $.ui.resolve(e)
    const { Box, Text } = ui
    if (e.props.placement === 'widget') return <Text>{`⎇ ${b?.name ?? ''} · ${hist.commits.length} commits`}</Text>
    if (!hist.commits.length) return <Text dimColor>{hist.isLoading ? 'Loading history…' : (hist.error ?? 'No commits')}</Text>
    const n = hist.commits.length
    const title = `${n}${n === LOG_LIMIT ? '+' : ''} commits · ${b?.project ?? ''}`
    if (e.surface !== 'terminal' && 'Svg' in ui) {
      const { Svg } = ui
      const art = paneArt(hist, b?.oid ?? '', b?.project ?? '')
      return (
        <Box flexDirection="column">
          <Svg key="bh" source={art.svg} alt={art.alt} width={PANE_W} height={art.height} isInteractive />
        </Box>
      )
    }
    const { rows } = layoutOf(hist.commits)
    return (
      <Box flexDirection="column">
        <Text bold color={VIOLET}>{`⎇ ${title}`}</Text>
        <Box flexDirection="column" overflowY="scroll">
          {rows.map(row => (
            <Text key={row.commit.hash} wrap="truncate-end">
              <Text color={LANES[row.col % 8]}>{terminalLanes(row)}</Text> <Text dimColor>{row.commit.hash.slice(0, 7)}</Text>
              {row.commit.refs.length ? <Text color={TEAL}>{` (${row.commit.refs.map(r => r.name).join(', ')})`}</Text> : null}
              {row.commit.hash === b?.oid ? <Text bold>{` ${row.commit.subject}`}</Text> : ` ${row.commit.subject}`}
            </Text>
          ))}
        </Box>
      </Box>
    )
  })
}
