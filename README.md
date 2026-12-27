# shwimp-scores

Shared public scoreboards for the games: a small browser library, two restylable components, and a Cloudflare service.

**Status: designed and planned, not built.** No code exists yet.

- [Design](docs/superpowers/specs/2026-12-27-scoreboards-design.md), approved 2026-12-27
- [Build plan](docs/superpowers/plans/2026-12-27-scoreboards.md), 10 tasks, not started

## Picking this up

1. Read the design, then the plan.
2. Build tasks 1–8 in this repository. They need Node.js 22.19 or newer. Task 8 also needs OpenTofu 1.8 or newer.
3. Tasks 9 and 10 change `midnight-zoomies` and `shwimps-snow-taxi`, each on a `scoreboards` branch in its own clone. `shwimp.dev` is a useful reference for the Cloudflare setup.
4. Run the first deploy before merging either game branch. It also confirms that Cloudflare's rate limiter works on the free plan, which their docs don't state.

OpenTofu state will hold the signing secret. Keep it on your computer, back it up privately and never commit it.
