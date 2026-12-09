# Auto late-status on record open — test report

**Date:** 9 December 2026
**Symptom:** a late check-in was still shown as **Present** in **Modify Audit
Record** until the admin pressed **Recalculate Status**.

## Root causes

1. **The modal trusted the saved status.**
   `handleOpenDetail()` copied `log.status` into the editable form, then loaded
   the employee's shift. Only the `autoCalculateStatus()` click handler called
   `calculatePunctuality()`. Opening a record therefore never re-derived it.

2. **Factory/Workshop punches were never late on check-in.**
   `useAttendance.submitPunch()` guarded the late rule with
   `dutyType === 'OFFICE'`. A FACTORY punch could be well past the shift grace
   and still save `PRESENT`. The Recalculate button had no duty-type guard, so
   it *did* show LATE — the exact inconsistency reported.

3. **The server trusted the client's status.**
   The check-in POST inserted `b.status` verbatim. A fresh app launch with the
   shift/config not loaded yet, a stale `user.shiftId`, or an offline queue
   replay could therefore persist a wrong `PRESENT`. The server never applied
   the organisation timezone or the employee's shift.

## Fix

### Server — authoritative status at check-in

`POST /api/attendance` now derives `PRESENT`/`LATE` for any punch with a
`check_in` and a PRESENT/LATE status. It resolves:

- the employee's assigned shift, else the organisation's default shift;
- `app_config.officeStartTime` / `lateGracePeriod` as fallback;
- the punch time converted to the organisation timezone;
- `check_in > shift_start + grace` → `LATE`.

Manual `ABSENT`, `LEAVE`, `EARLY_OUT` and `HALF_DAY` entries are untouched.
The derived status is used for the stored row and the late-manager notification.

### Client — same rule for every duty type

`useAttendance.submitPunch()` now uses `calculatePunctuality()` for Client
Site, Office and Workshop punches. The client value is optimistic; the server
re-derives it.

### Modal — calculate on open

After the shift lookup resolves, a stored **PRESENT** record whose check-in is
after start + grace is immediately shown as **LATE**. It does not wait for the
button. The guard:

- only upgrades an existing PRESENT (never overwrites ABSENT/LEAVE/EARLY_OUT);
- does not clobber a manual status change made while the shift was loading;
- ignores a stale response if the admin opens another record;
- still leaves Recalculate Status available for previewing alternative shift
  parameters.

The panel explains that the result is a preview and needs **Save Corrections**
to persist.

## Verification

### Focused browser regression

Created a FACTORY record at **16:00 IST** with status forced to `PRESENT` via
the API, then opened it in **Attendance Audit** without touching Recalculate:

```
record 0f51b2dc-4155-4d2e-ac5b-cca17427d33d
server-after-post LATE
after-patch PRESENT
modal { status: 'LATE', shiftStart: '09:00', grace: '10', checkIn: '16:00' }
PASS auto-calculated LATE on open without Recalculate
```

Screenshot: [`auto-late-on-open.png`](auto-late-on-open.png)
Reproduction: [`../e2e/late-status-modal.cjs`](../e2e/late-status-modal.cjs)

### Automated gates

| Gate | Result |
|---|---|
| Unit / component | **127 / 127 passed** (15 files; new late-boundary tests) |
| API + real Postgres | **24 / 24 checks passed** |
| Dual-camera browser E2E | **7 / 7 passed** |
| TypeScript (web + server) | **clean** |
| Android / server builds | **pass** |

New API assertions:

- FACTORY punch at **14:30 IST** with client `PRESENT` → server stores **LATE**.
- OFFICE punch at **09:00 IST** → server stores **PRESENT**.
- The employee's shift, default shift and organisation timezone are used.

New unit assertions cover before-shift, inside-grace, exact boundary, one-minute
late, zero grace and missing input.

## Behaviour and limits

- **New check-ins** are stored correctly regardless of client state, including
  offline queue replays.
- **Existing wrong records** now open showing the calculated LATE, but the
  correction is only stored after **Save Corrections**. This is deliberate: the
  calculation panel is a preview and closing the modal must not silently rewrite
  attendance.
- Manual status overrides are preserved by both the server's POST rule and the
  modal's auto-upgrade.
- Shift history is not stored per date; a historical record is previewed with
  the employee's current shift, exactly like the existing Recalculate button.
- The browser/PWA and Android client share the same modal fix.
