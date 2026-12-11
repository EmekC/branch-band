# branch-band

A git branch chip above the Claude desktop app's prompt, with a SourceTree-style commit history panel one click away.

![branch-band: the branch chip above the prompt and the commit history side panel](docs/preview.png)

*The screenshot uses made-up demo data.*

## Features

- **Branch chip**: the session folder's branch in a gradient pill, with the project name beside it. A dashed grey chip with the 7-character hash shows on a detached HEAD.
- **Dirty dot**: a pulsing amber dot when there are uncommitted changes.
- **Ahead / behind**: `↑2 ↓1` against the upstream, shown only when non-zero.
- **Sheen**: a light sweep across the chip when the branch changes. `prefers-reduced-motion` is respected.
- **History panel**: click the branch glyph to open a commit graph in a side panel (docked beside the chat when there is room, inline above the prompt otherwise). Click again to close.
  - Colored lanes with merge and fork curves, plus branch, remote, tag and HEAD chips.
  - Up to 150 commits, newest first. Author and date columns fold away on narrow panels.
  - Row hover with a full tooltip; HEAD glows.
  - Read-only: it only runs `git status` and `git log`, and refreshes when HEAD moves.

The chip polls `git status` every 3 seconds in the session folder and hides itself outside a git repo.

## Requirements

- The **Claude desktop app** with its bundled Claude Code **2.1.345 or newer**.
- `git` on your PATH.

The older standalone terminal `claude` CLI is not supported: it cannot draw the desktop chip, because it rejects an `Svg` inside a `Button`.

## Install

From a Claude Code session in the desktop app:

```
/plugin marketplace add EmekC/branch-band
/plugin install branch-band@branch-band
```

Restart the app afterwards. On Claude Code 2.1.275 or later the install also works in one step:

```
/plugin install branch-band --marketplace EmekC/branch-band
```

### Manual install

Clone this repo, point `CLAUDE_CODE_PLUGIN_DIRS` at the folder in `~/.claude/settings.json`, and restart the app:

```json
{ "env": { "CLAUDE_CODE_PLUGIN_DIRS": "C:/Users/<you>/path/to/branch-band" } }
```

## Development

```
claude plugin validate .
claude plugin test .
```

The code lives in `hooks/`: `graph.ts` (log parsing, lane layout, SVG drawing), `register.tsx` (the chip and the panel) and `band.test.tsx` (tests).

## License

[MIT](LICENSE) © EmekC
