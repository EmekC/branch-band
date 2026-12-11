import type { Commit, Ref } from '../types'

export const LANES: readonly string[] = ['#b18cff', '#5eead4', '#7aa2ff', '#f472b6', '#f5a524', '#4ade80', '#38bdf8', '#c084fc']

export const FONT = "-apple-system,BlinkMacSystemFont,'SF Pro Text','Segoe UI',sans-serif"
export const MONO = "ui-monospace,'SF Mono','Cascadia Code',Consolas,monospace"

const VIOLET = '#b18cff'
const TEAL = '#5eead4'
const AMBER = '#f5a524'

const INVALID_XML = /[\x00-\x08\x0b\x0c\x0e-\x1f]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g

export const xml = (s: string): string =>
  s
    .replace(INVALID_XML, '')
    .replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c] ?? c)

export const cut = (s: string, max: number): string => {
  const cp = Array.from(s)
  return cp.length > max ? cp.slice(0, Math.max(1, max - 1)).join('') + '…' : s
}

const refOf = (d: string): Ref | null => {
  if (d.startsWith('HEAD -> ')) {
    const n = d.slice(8).replace(/^refs\/heads\//, '')
    return n ? { name: n, kind: 'head' } : null
  }
  if (d === 'HEAD') return { name: 'HEAD', kind: 'head' }
  if (d.startsWith('tag: ')) return { name: d.slice(5).replace(/^refs\/tags\//, ''), kind: 'tag' }
  if (d.startsWith('refs/heads/')) return { name: d.slice(11), kind: 'branch' }
  if (d.startsWith('refs/remotes/')) {
    const n = d.slice(13)
    return n === '' || n.endsWith('/HEAD') ? null : { name: n, kind: 'remote' }
  }
  return null
}

// `git log --decorate=full --format=%H%x1f%P%x1f%D%x1f%an%x1f%ct%x1f%s%x1e`
export const parseLog = (stdout: string): Commit[] => {
  const out: Commit[] = []
  for (const raw of stdout.split('\x1e')) {
    const rec = raw.replace(/^[\r\n]+|[\r\n]+$/g, '')
    if (rec === '') continue
    const f = rec.split('\x1f')
    const hash = f[0] ?? ''
    if (hash === '') continue
    const refs: Ref[] = []
    for (const d of (f[2] ?? '').split(', ')) {
      const r = d ? refOf(d.trim()) : null
      if (r) refs.push(r)
    }
    out.push({
      hash,
      parents: (f[1] ?? '').split(' ').filter(Boolean),
      refs,
      author: f[3] ?? '',
      time: parseInt(f[4] ?? '0', 10) || 0,
      subject: f.slice(5).join('\x1f'),
    })
  }
  return out
}

export type Row = {
  commit: Commit
  col: number
  before: (string | null)[]
  after: (string | null)[]
  joins: number[]
  forks: number[]
}

export const layout = (commits: Commit[]): { rows: Row[]; lanes: number } => {
  const lanes: (string | null)[] = []
  const rows: Row[] = []
  let width = 0
  for (const c of commits) {
    const before = lanes.slice()
    let col = lanes.indexOf(c.hash)
    if (col < 0) {
      col = lanes.indexOf(null)
      if (col < 0) col = lanes.length
      lanes[col] = c.hash
    }
    const joins: number[] = []
    for (let j = 0; j < lanes.length; j++) {
      if (j !== col && lanes[j] === c.hash) {
        joins.push(j)
        lanes[j] = null
      }
    }
    lanes[col] = c.parents[0] ?? null
    const forks: number[] = []
    for (const p of c.parents.slice(1)) {
      let k = lanes.indexOf(p)
      if (k < 0) {
        k = lanes.findIndex((v, i) => v === null && i !== col)
        if (k < 0) k = lanes.length
        lanes[k] = p
      }
      forks.push(k)
    }
    while (lanes.length && lanes[lanes.length - 1] === null) lanes.pop()
    rows.push({ commit: c, col, before, after: lanes.slice(), joins, forks })
    width = Math.max(width, before.length, lanes.length, col + 1)
  }
  return { rows, lanes: width }
}

export const relTime = (nowSec: number, t: number): string => {
  const d = Math.max(0, nowSec - t)
  if (d < 60) return 'now'
  if (d < 3600) return `${Math.floor(d / 60)}m`
  if (d < 86400) return `${Math.floor(d / 3600)}h`
  if (d < 604800) return `${Math.floor(d / 86400)}d`
  if (d < 2629800) return `${Math.floor(d / 604800)}w`
  if (d < 31557600) return `${Math.floor(d / 2629800)}mo`
  return `${Math.floor(d / 31557600)}y`
}

export const terminalLanes = (row: Row): string => {
  const n = Math.max(row.before.length, row.after.length, row.col + 1)
  const out: string[] = []
  for (let j = 0; j < n; j++) {
    if (j === row.col) out.push(row.commit.parents.length > 1 ? '◎' : '●')
    else out.push(row.before[j] || row.after[j] ? '│' : ' ')
  }
  return out.join(' ').replace(/\s+$/, '')
}

const ROW_H = 24
const HEAD_H = 30
const KIND_ORDER = { head: 0, branch: 1, remote: 2, tag: 3 } as const

// The drawing never depends on the panel width: it is laid out in percentages and calc() and folds its columns with
// media queries, so a resize reuses the same iframe instead of rebuilding it. No masks or content-hiding animations:
// Chromium GPU raster blanks masked rows inside animated groups.
export const PANE_W = 1200
const PAD_B = 8
const SRC_CAP = 130000
const H_CAP = 4096

export type SvgOpts = {
  lanes: number
  headOid: string
  nowSec: number
  isRevealing: boolean
  title: string
}

export const historySvg = (rows: Row[], o: SvgOpts): { svg: string; height: number } => {
  const height = HEAD_H + rows.length * ROW_H + PAD_B
  const bodyH = rows.length * ROW_H
  const lx = (j: number) => 20 + Math.min(j, 11) * 16
  const tx = 20 + Math.min(o.lanes, 12) * 16 + 4
  const num = (n: number) => String(Math.round(n * 10) / 10)
  const curve = (x1: number, y1: number, x2: number, y2: number) => {
    const ym = (y1 + y2) / 2
    return `M${num(x1)} ${num(y1)}C${num(x1)} ${num(ym)} ${num(x2)} ${num(ym)} ${num(x2)} ${num(y2)}`
  }
  const line = (x1: number, y1: number, x2: number, y2: number) => `M${num(x1)} ${num(y1)}L${num(x2)} ${num(y2)}`

  let paths = ''
  rows.forEach((row, i) => {
    const top = HEAD_H + i * ROW_H
    const mid = top + 12
    const bot = top + ROW_H
    const x = lx(row.col)
    const add = (d: string, j: number) => {
      paths += `<path stroke="${LANES[j % 8]}" d="${d}"/>`
    }
    row.before.forEach((h, j) => {
      if (!h) return
      if (h === row.commit.hash) add(j === row.col ? line(x, top, x, mid) : curve(lx(j), top, x, mid), j)
      else add(line(lx(j), top, lx(j), bot), j)
    })
    if (row.after[row.col]) add(line(x, mid, x, bot), row.col)
    for (const k of row.forks) add(curve(x, mid, lx(k), bot), k)
  })

  let text = ''
  let cols = ''
  let hits = ''
  let dots = ''
  rows.forEach((row, i) => {
    const c = row.commit
    const top = HEAD_H + i * ROW_H
    const mid = top + 12
    const color = LANES[row.col % 8] ?? VIOLET
    const isHead = c.hash === o.headOid
    const when = new Date(c.time * 1000).toISOString()
    const tip = `${c.hash}\n${c.author} · ${when.slice(0, 10)} ${when.slice(11, 16)}\n${cut(c.subject, 160)}`

    let cx = tx
    const refs = c.refs.slice().sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind])
    const shown = refs.slice(0, 3)
    for (const r of shown) {
      const label = cut(r.kind === 'tag' ? `◆ ${r.name}` : r.name, 22)
      const w = 6.4 * label.length + 12
      const y = mid - 8
      const rect = (extra: string) => `<rect x="${num(cx)}" y="${y}" width="${num(w)}" height="16" rx="8" ${extra}/>`
      let cls = 'f t'
      if (r.kind === 'head') {
        text += `<g filter="url(#bh-blur)" opacity=".6">${rect('fill="url(#bh-g)"')}</g>`
        text += rect('fill="url(#bh-p)" stroke="url(#bh-g)" stroke-width="1"')
      } else if (r.kind === 'branch') {
        text += rect(`fill="${color}" fill-opacity=".14" stroke="${color}" stroke-opacity=".6"`)
      } else if (r.kind === 'remote') {
        text += rect('fill="none" stroke="#8a8a8a" stroke-dasharray="2 2"')
        cls = 'f m'
      } else {
        text += rect(`fill="${AMBER}" fill-opacity=".12" stroke="${AMBER}"`)
      }
      text += `<text class="${cls}" x="${num(cx + 6)}" y="${num(mid + 3.8)}">${xml(label)}</text>`
      cx += w + 4
    }
    if (refs.length > shown.length) {
      text += `<text class="m h" x="${num(cx)}" y="${num(mid + 3.8)}">+${refs.length - shown.length}</text>`
      cx += 24
    }
    text += `<text class="t${isHead ? ' b' : ''}" x="${num(cx)}" y="${num(mid + 4.2)}">${xml(cut(c.subject, 90))}</text>`

    cols += `<text class="m h e" x="100%" dx="-14" y="${num(mid + 4)}">${xml(c.hash.slice(0, 7))}</text>`
    cols += `<text class="m w e" x="100%" dx="-74" y="${num(mid + 4)}">${relTime(o.nowSec, c.time)}</text>`
    cols += `<text class="s a e" x="100%" dx="-116" y="${num(mid + 4)}">${xml(cut(c.author, 14))}</text>`

    if (isHead) hits += `<rect class="hr" x="4" y="${top + 1}" width="${PANE_W - 8}" height="22" rx="6" fill="url(#bh-hr)"/>`
    hits += `<g class="r"><title>${xml(tip)}</title><rect class="hb" x="4" y="${top + 1}" width="${PANE_W - 8}" height="22" rx="6"/></g>`

    const x = lx(row.col)
    if (isHead) {
      dots += `<circle class="halo" cx="${x}" cy="${mid}" r="5" fill="${color}"/>`
      dots += `<circle cx="${x}" cy="${mid}" r="9" fill="url(#bh-g)" opacity=".55" filter="url(#bh-blur)"/>`
      dots += `<circle cx="${x}" cy="${mid}" r="5.5" fill="url(#bh-g)" stroke="#fff" stroke-opacity=".85" stroke-width="1.5"/>`
    } else if (c.parents.length > 1) {
      dots += `<circle class="o" cx="${x}" cy="${mid}" r="4.5" fill="#fbfaff" stroke="${color}" stroke-width="2"/>`
    } else {
      dots += `<circle class="k" cx="${x}" cy="${mid}" r="4.5" fill="${color}" stroke="#fbfaff" stroke-width="2"/>`
    }
  })

  const sweep = o.isRevealing
    ? `<rect class="sweep" x="0" y="${HEAD_H}" width="${PANE_W}" height="72" fill="url(#bh-sw)" pointer-events="none"/>`
    : ''
  const anim = o.isRevealing ? `.sweep{animation:bh-sweep 1.1s cubic-bezier(.2,.8,.2,1) .05s both}\n` : ''

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${PANE_W}" height="${height}">
<style>
text{font:11px ${FONT}}.t{fill:#1f1f1f;font-size:12.5px}.b{font-weight:600}.m{fill:#8a8a8a}.s{fill:#5a5a5a;font-size:11.5px}
.h{font-family:${MONO}}.f{font:600 10.5px ${MONO}}.e{text-anchor:end}
.pn{fill:#fbfaff;stroke:#e6e1f5;width:calc(100% - 1px)}.hl{width:calc(100% - 24px)}.hb,.hr{width:calc(100% - 8px)}
.hb{fill:#b18cff;fill-opacity:0}.r:hover .hb{fill-opacity:.1}
.pc{stop-color:#fbfaff}.cv{fill:#fbfaff}
.cf{x:calc(100% - 248px)}.cs{x:calc(100% - 224px);width:223px}
@media (max-width:519px){.a{display:none}.cf{x:calc(100% - 142px)}.cs{x:calc(100% - 118px);width:117px}}
@media (max-width:419px){.w{display:none}.cf{x:calc(100% - 100px)}.cs{x:calc(100% - 76px);width:75px}}
@media (prefers-color-scheme: dark){.t{fill:#f2f2f2}.m{fill:#9a9a9a}.s{fill:#b0b0b0}.pn{fill:#141219;stroke:#2b2638}.pc{stop-color:#141219}.cv{fill:#141219}.k{stroke:#141219}.o{fill:#141219}}
.halo{transform-box:fill-box;transform-origin:center;animation:bb-pulse 2s ease-out infinite}
@keyframes bb-pulse{0%{opacity:.6;transform:scale(1)}100%{opacity:0;transform:scale(2.6)}}
@keyframes bh-sweep{0%{opacity:0;transform:translateY(-72px)}20%{opacity:1}100%{opacity:0;transform:translateY(560px)}}
${anim}@media (prefers-reduced-motion: reduce){.sweep,.halo{display:none}}
</style>
<defs>
<linearGradient id="bh-g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${VIOLET}"/><stop offset="1" stop-color="${TEAL}"/></linearGradient>
<linearGradient id="bh-p" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${VIOLET}" stop-opacity=".22"/><stop offset="1" stop-color="${TEAL}" stop-opacity=".12"/></linearGradient>
<linearGradient id="bh-hr" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="${VIOLET}" stop-opacity=".18"/><stop offset="1" stop-color="${TEAL}" stop-opacity=".03"/></linearGradient>
<linearGradient id="bh-fd"><stop offset="0" class="pc" stop-color="#fbfaff" stop-opacity="0"/><stop offset="1" class="pc" stop-color="#fbfaff"/></linearGradient>
<linearGradient id="bh-sw" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${VIOLET}" stop-opacity="0"/><stop offset=".6" stop-color="${VIOLET}" stop-opacity=".16"/><stop offset="1" stop-color="${TEAL}" stop-opacity="0"/></linearGradient>
<filter id="bh-blur" x="-50%" y="-50%" width="200%" height="200%"><feGaussianBlur stdDeviation="1.6"/></filter>
<clipPath id="bh-lc"><rect x="2" y="${HEAD_H}" width="${tx - 6}" height="${bodyH}"/></clipPath>
</defs>
<rect class="pn" x=".5" y=".5" width="${PANE_W - 1}" height="${height - 1}" rx="12"/>
<text class="b" x="14" y="19" style="font-size:12.5px;fill:url(#bh-g)">⎇ History</text>
<text class="m e" x="100%" dx="-14" y="19">${xml(o.title)}</text>
<rect class="hl" x="12" y="${HEAD_H - 4}" width="${PANE_W - 24}" height="1" fill="url(#bh-g)" fill-opacity=".35"/>
<g>${text}</g>
<rect class="cf" x="${PANE_W - 248}" y="${HEAD_H}" width="24" height="${Math.max(0, bodyH - 4)}" fill="url(#bh-fd)"/>
<rect class="cs cv" x="${PANE_W - 224}" y="${HEAD_H}" width="223" height="${Math.max(0, bodyH - 4)}"/>
<g>${cols}</g>
<g>${hits}</g>
<g clip-path="url(#bh-lc)" pointer-events="none"><use href="#bh-ln" filter="url(#bh-blur)" opacity=".35"/><g id="bh-ln" fill="none" stroke-width="2" stroke-linecap="round">${paths}</g></g>
<g pointer-events="none">${dots}</g>
${sweep}</svg>`
  return { svg, height }
}

export const fitHistory = (
  rows: Row[],
  o: Omit<SvgOpts, 'title'> & { titleOf: (shown: number) => string },
): { svg: string; height: number; shown: number } => {
  let n = Math.min(rows.length, Math.floor((H_CAP - HEAD_H - PAD_B) / ROW_H))
  for (;;) {
    const r = historySvg(rows.slice(0, n), { ...o, title: o.titleOf(n) })
    if (r.svg.length <= SRC_CAP || n <= 10) return { ...r, shown: n }
    n -= 10
  }
}
