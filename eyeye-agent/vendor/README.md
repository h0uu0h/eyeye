# Loom dependency snapshot

EyeEye imports the real Loom React package as `@airjelly/react`. Its CSS is loaded
once in `frontend/src/main.tsx`, under `LoomLocaleProvider locale="zh-CN"`.

Current archive: `airjelly-react-0.1.2-48612e6-css1.tgz`.

- Source: Loom commit `48612e6322a16aa9b30b6b5d6a41e65fddea4638`.
- Built in an isolated source snapshot; no uncommitted Loom changes are included.
- Compatibility patch: scope the standalone `--aj-card-serif` declaration to
  `.aj-chart-frame`. The upstream declaration has no selector, which Lightning CSS
  correctly rejects during EyeEye's production build. See `loom-css1.patch`.
- Build: apply the patch to the above commit, run `bun install --frozen-lockfile`,
  `bun run build:lib`, then `bun pm pack --ignore-scripts --filename <archive>`.
- The older archive is retained for reproducibility of previous checkouts.

The shell uses Loom `SurfaceDock`; the assistant uses `SearchField`, `Button`,
`EmptyState`, `SkeletonText`, `Conversation` and `PromptInput`. Application CSS
owns navigation embedding, column widths and scroll boundaries. Badge sizes use
the current `s` / `m` / `l` contract (not the former `sm`).
