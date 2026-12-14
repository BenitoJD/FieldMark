# FieldMark responsive UI playbook (visual QA pass)

This pass exists because the app is used on phones, tablets, laptops, desktops and
TVs, and layout bugs (clipped cards, text cut to one character per line, squeezed
headers, tables spilling out of their card) are visible in real use.

The bar is "big tech": nothing overflows the viewport, nothing is clipped without
a deliberate scroll affordance, headings never wrap into a vertical word stack,
tables and action clusters adapt instead of squeezing.

## Environment (already running — do not restart/kill)

- Web (Vite + HMR): http://127.0.0.1:3000  (hash routing: /#/dashboard, /#/reports …)
- API: http://127.0.0.1:8080 against an isolated audit database
- Login: admin@gracewood.example / gracewood123
- The audit database is seeded with 20 employees, 3 weeks of attendance, leaves,
  announcements and notifications. Do not modify seed data except through the UI
  when a screenshot needs a modal open.

## The audit harness

```bash
# all routes at the important layout families
node scripts/ui-audit/audit.mjs --views=phone,tablet,laptop,wide,tv --routes=dashboard,reports --shot=both --out=reports/ui-audit/<your-name>

# smallest phone matters: 320px
node scripts/ui-audit/audit.mjs --views=phone-sm,phone --routes=... --out=...
```

Viewports available: `phone-sm` 320x640, `phone` 390x844, `phone-lg` 430x932,
`tablet` 768x1024, `tablet-lg` 1024x768, `laptop` 1280x800, `desktop` 1440x900,
`wide` 1920x1080, `tv` 2560x1440, `tv-4k` 3840x2160.

Output:
- `report.json` — per route/viewport diagnostics
- `summary.md` — table + offending elements + clipped text
- `shots/<route>@<view>.png` (viewport) and `-full.png` (full page)

Read the screenshots with the read_image tool. A green report is not enough —
look at the screenshots. Check:
- page header + action buttons
- first card / table
- every modal you can open (see interactions below)
- the bottom of a long page (full-page screenshot)
- 320px width especially

## Interaction checks (open these in a real browser via a small Playwright script
or add a temporary script under scripts/ui-audit/)

- Sidebar drawer opens/closes at < 1024, Escape closes, body does not scroll.
- Bottom nav (Home / Check in / History / Leave / Account) does not cover content.
- Notification bell popover at 320 and 390 (fixed panel on mobile).
- Search (Ctrl/Cmd+K) dialog at 320.
- Provision New User modal (Team Directory).
- Apply for Leave modal (Leave).
- Record detail modal (Attendance Audit) and duty-trail map.
- Organization tabs, add/edit modals.
- Reports custom date range, preview and export buttons.
- Announcement composer and notification composer.

## Rules of engagement

1. **Own only the files assigned to you.** Shared shell files (`src/index.css`,
   `src/layouts/MainLayout.tsx`, `src/components/Sidebar.tsx`, `src/App.tsx`)
   are owned by the lead. If they need a change, message the lead instead of
   editing. Do not add global CSS; use Tailwind utilities in your components.
2. Prefer small, surgical Tailwind class changes over rewriting logic. Keep all
   behaviour, aria labels, roles, and data flows intact.
3. Mobile-first: design at 320 and 390 first, then `sm` 640, `md` 768,
   `lg` 1024, `xl` 1280, `2xl` 1536.
4. The desktop sidebar starts at `lg` (1024). Below that, content has the full
   width (minus page padding, 16px phone / 24px sm / 32px lg).
5. Never use `overflow-hidden` to make an overflow bug disappear. Fix the sizing.
6. Tables: on phones either (a) collapse rows into cards, or (b) hide low-value
   columns and keep the table to 2–3 essential columns. Any remaining wide table
   must sit in a `overflow-x-auto` wrapper with `min-w-0` on its grid/flex parent
   and a visible scroll shadow/affordance. On tablet+ the table should fit without
   scrolling unless it genuinely has many columns.
7. Long values: use `min-w-0` + `truncate` + `title` only for secondary metadata.
   Important values (names, designations, status, dates) must wrap or have room.
   Never leave a 4-line vertical letter stack.
8. Headers: title block first, actions below/wrapped on small screens; no
   `absolute` action clusters; no fixed pixel widths that exceed the viewport.
9. Modals: `max-h-[min(90dvh,calc(100dvh-2rem))] overflow-y-auto`, `w-[calc(100vw-2rem)] sm:w-full`,
   no horizontal overflow, footer buttons stack on phones.
10. Touch targets at least 40x40px (44 preferred); icon-only buttons need aria-label.
11. Use `100dvh` (not `100vh`) for full-height surfaces.
12. Respect `prefers-reduced-motion` (existing global rule) and do not add layout
    motion that shifts content.

## Definition of done for your area

- Every route you own: 320, 390, 768, 1024, 1280, 1440, 1920 and 2560 screenshots
  reviewed.
- 0 document horizontal overflow.
- No clipped text from your components (report may still show intentional
  ellipsis — verify each one visually and add `title` if secondary).
- No clipped/overlapping action clusters.
- Modals and popovers fit and scroll.
- `npx tsc --noEmit` passes.
- `npm run test:run` passes (or the only failures are unrelated and pre-existing —
  state which).

## Report back

- Files changed (paths).
- Page × viewport matrix you verified.
- Remaining issues you could not fix (with screenshot path).
- Any shared-file change you need from the lead.
