# UI audit harness (local development only)

These scripts were used for the 2026 responsive QA pass across phones, tablets,
laptops, desktops and TVs. They run against a local dev server and an **isolated
audit database** — never against production.

## Prerequisites

```bash
# API (terminal 1, from server/)
DATABASE_URL=postgres://gracewood:gracewood@localhost:5432/fieldmark_ui_audit \
JWT_SECRET=dev-only-secret-change-me PORT=8080 npm run dev

# Web (terminal 2, repo root)
VITE_API_URL=http://localhost:8080 npm run dev -- --port 3000
```

The audit DB is seeded with `scripts/ui-audit/seed-demo.mjs` (20 people, 3 weeks
of attendance, leaves, announcements, notifications) and
`scripts/ui-audit/seed-extra.mjs` (admin attendance + an open review cycle).
Both are idempotent and target `fieldmark_ui_audit` by default; pass
`DATABASE_URL` explicitly. They create demo accounts on `@gw.demo` /
`@pending.demo` and never touch the app's normal database.

Default login: `admin@gracewood.example` / `gracewood123` (the repo's documented
development seed). Override with `AUDIT_EMAIL` / `AUDIT_PASSWORD`.

## Sweep

```bash
node scripts/ui-audit/audit.mjs \
  --views=phone-sm,phone,phone-land,tablet,tablet-lg,laptop,desktop,wide,tv,tv-4k \
  --routes=dashboard,employees,attendance-audit,reports \
  --shot=both --bottom \
  --out=reports/ui-audit/my-run
```

- `--views` — comma list from `devices.mjs` (320×640 up to 3840×2160, plus
  landscape phones).
- `--routes` — comma list from `devices.mjs`; omit for all routes.
- `--shot=viewport|full|both` — screenshots (long pages: prefer viewport+bottom).
- `--bottom` — also capture the page scrolled to its footer.
- `--theme=dark` — run the sweep in dark mode.
- `--wait=ms` — settle time after load (default 2200).

Output: `report.json`, `summary.md` and `shots/<route>@<view>.png` (+ `-bottom`,
`-full`). `reports/` is gitignored.

`make-contact-sheets.py <shots-dir> <out-dir>` composes one labelled sheet per
route across viewports for quick visual review.

`shell-interaction.mjs` checks the app shell: drawer open/close/fit, bell
popover, search dialog, dark mode at every common width.

## Reading the report

- `Doc overflow` must be 0 at every width; anything else is a cut/overflow bug.
- `Escaped` lists elements sticking out of the viewport with no clipping ancestor.
- `Text cut` is text clipped by its own box. Line-clamps used deliberately (with a
  title/read-more) are acceptable; record the decision.
- `Scrollers` are intentional horizontal scrollers (wide tables), not failures,
  but a phone should usually render cards instead.

Screenshots are the source of truth: a 0/0 report does not prove a page looks
right. Review at 320, 390, 768, 1024, 1280, 1440, 1920, 2560 and 3840.

## Scripts

| File | Purpose |
|---|---|
| `audit.mjs` | Full viewport × route sweep, diagnostics + screenshots |
| `devices.mjs` | Viewport and route matrices |
| `make-contact-sheets.py` | Per-route contact sheets (Pillow) |
| `shell-interaction.mjs` | Drawer, bell, search, dark mode |
| `seed-demo.mjs` | Realistic demo dataset in the audit DB |
| `seed-extra.mjs` | Admin attendance, leaves and review cycle |

The Playwright import path points at a global install
(`~/.local/lib/node_modules/playwright`). Adjust it if your machine differs.
