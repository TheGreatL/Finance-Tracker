# Multi-Payment Jobs & Payment Logs Design Specification

**Created:** 2026-11-28 11:04 (Local Time)

## Intent & Overview

Freelance projects, client contracts, and milestone-based work are frequently paid across multiple partial transfers rather than a single lump sum or a fixed recurring cycle. Users need a **Multi-Payment** job option where they can log as many payments as needed—including multiple transfers on the same day—track progress against the agreed total, view a dedicated **Payment Logs** timeline, and keep the job active until cumulative payments meet or exceed the total agreed amount.

## Goals, Non-Goals & Constraints

### Goals

- Add `'multi_payment'` as a first-class `PaySchedule` option in jobs.
- Allow logging unlimited partial payments (including multiple payments on the same date).
- Keep the job `'active'` while cumulative payments are below the agreed target, and automatically close (`status = 'archived'`) once total payments meet or exceed the agreed target (`totalPaid >= target - 0.01`).
- Provide a dedicated **Payment Logs** UI inside `JobDetailSheet` showing each logged payment's sequence number, date/time, notes, destination pocket, amount, and running total, with tap-to-inspect receipt details.

### Non-Goals

- Scheduled milestone sub-tables with individual due dates per installment (users log payments freely as money arrives).
- Auto-depositing payments on a timer for `multi_payment` jobs (all multi-payment deposits are logged manually).

### Constraints

- Zero emojis or emoticons across all UI copy, badges, toasts, and comments.
- Preserve existing idempotency for recurring schedules (`monthly`, `semi_monthly`, `biweekly`, `weekly`) and `one_time` jobs so `processDuePaydays` cannot double-deposit a payday.
- Non-destructive SQLite schema migrations for existing user databases and full backup/restore compatibility.

---

## Approaches Considered

1. **Dedicated `'multi_payment'` Pay Schedule (Selected)**
    - Adds `'multi_payment'` alongside `semi_monthly`, `monthly`, `biweekly`, `weekly`, and `one_time`.
    - Keeps single-payout `one_time` gigs cleanly separated from multi-tranche projects, disables auto-deposit for `multi_payment`, and lets the UI tailor progress bars, payment logs, and copy specifically for partial-payment tracking.
    - Trade-off: requires a non-destructive SQLite table migration on `jobs` (CHECK constraint) and `pay_slips` (removing table-level `UNIQUE(job_id, pay_date)`).
2. **Boolean Toggle on `'one_time'` Jobs (Rejected)**
    - Would add an `allow_multi_payment` flag on `one_time` jobs without a new schedule enum value.
    - Trade-off: blurs single-lump-sum and multi-tranche semantics in summaries, badges, and auto-deposit rules.

---

## Design Details

### 1. Data Model & SQLite Migrations

- **`apps/mobile/src/types/database.ts`**:
    - Extend `PaySchedule`: `'monthly' | 'semi_monthly' | 'biweekly' | 'weekly' | 'one_time' | 'multi_payment'`.
    - Add `payments_count?: number` to `JobRecord` (alongside existing `remaining_balance`, `total_paid`, `is_fully_paid`).
- **`apps/mobile/src/database/schema.ts` & `apps/mobile/src/database/db.ts`**:
    - Update `jobs.pay_schedule` CHECK constraint to include `'multi_payment'`. Add non-destructive migration in `runSchemaSetup` when `sqlite_master` does not include `'multi_payment'` (preserving all existing columns including `payout_date` and `is_variable_salary`).
    - Remove `UNIQUE(job_id, pay_date)` from `pay_slips` in `SCHEMA_SQL` and migrate existing `pay_slips` tables whose DDL still contains `UNIQUE(job_id, pay_date)` so `multi_payment` jobs can record multiple transfers on the same date.
    - Update startup healing in `db.ts` so `one_time` healing remains intact and `multi_payment` jobs are **only** healed to `'archived'` when cumulative payments actually meet or exceed the agreed target (never prematurely on partial payments).

### 2. Business Logic (`apps/mobile/src/services/salaryService.ts`)

- **Duplicate-Date Guard:**
    - In `recordPaydayManual`, keep the `WHERE job_id = ? AND pay_date = ?` duplicate guard for recurring and `one_time` schedules, and bypass it when `job.pay_schedule === 'multi_payment'`.
- **Accurate Payment Amounts:**
    - In `executePaydayDeposit`, when `job.pay_schedule === 'multi_payment'` and Quick Mode is used (`options.grossAmount === undefined && options.netAmount !== undefined`), record `finalGross = options.netAmount` (with `finalDeductionsTotal = 0`, `finalDeductionsSnapshot = []`) rather than copying the full `job.gross_salary` onto every partial payment.
- **Auto-Close Rule:**
    - Compute the agreed target for `multi_payment` as `expectedNet` (from `calculateNetTakeHome(job.gross_salary, jobDeductions)`, which equals `job.gross_salary` when there are no deductions).
    - After inserting the pay slip, sum all pay slips for the job (`SUM(net_amount)` and `SUM(gross_amount)`).
    - Keep `status = 'active'` while `totalNet < expectedNet - 0.01` (and `totalGross < job.gross_salary - 0.01` when deductions exist).
    - Automatically execute `UPDATE jobs SET status = 'archived', updated_at = ? WHERE id = ?` inside the transaction once `totalNet >= expectedNet - 0.01` (or `totalGross >= job.gross_salary - 0.01`), even if the final payment exceeds the remaining balance.
- **No Auto-Deposit:**
    - `processDuePaydays` skips `multi_payment` jobs completely.
- **Ordering & Summary:**
    - `getPaySlipsByJob` orders by `ps.pay_date DESC, ps.created_at DESC` so multiple same-day payments stay consistently ordered.
    - `getAllJobs`, `getJobById`, and `getJobPaymentSummary` compute `total_paid`, `remaining_balance`, `payments_count`, and `is_fully_paid` for both `one_time` and `multi_payment` jobs.
    - `getIncomeSummary` includes active `multi_payment` jobs in monthly stats only when `payout_date` is set and falls in the current month (using remaining balance or agreed amount without recurring multipliers), and does not flag them as auto-deposit paydays when already settled or when no target date is set.

### 3. UI & Payment Logs Experience

- **`AddJobModal.tsx` & `EditJobModal.tsx` & `salaryPresets.ts`**:
    - Add `{ id: 'multi_payment', label: 'Multi-Payment', description: 'Log partial payments until total is met' }` to `PAY_SCHEDULE_OPTIONS`.
    - When `multi_payment` is selected: show **Total Agreed Amount \***, an **optional Target Completion Date** (with a clear button), and hide recurring payday inputs and the variable-salary auto-deposit toggle.
- **`JobCard.tsx`**:
    - Show `"Multi-Payment"` schedule label, a visual progress bar (`Paid ₱X / ₱Y (Z%)`), remaining balance, and payment count (`"2 payments logged"`).
    - When closed (`archived`), show emerald `"Paid • Multi-Payment"` badge.
- **`JobDetailSheet.tsx` (Dedicated Payment Logs UI)**:
    - Display a payment progress summary card at the top showing Total Agreed, Total Paid, Remaining Balance, percentage progress bar, and payment count.
    - Place a prominent **Payment Logs (`N`)** section directly above Itemized Deductions (not buried at the bottom).
    - Each log row displays:
        - Sequence badge (`#1`, `#2`, etc. numbered chronologically from oldest to newest, rendered newest-first)
        - Date & timestamp (`Nov 28, 2026 • 10:45 AM`)
        - Payment note (e.g., `"50% Downpayment"`, `"Milestone 2"`)
        - Destination pocket badge & name
        - Deposited amount (`+₱20,000.00`) and running total after that payment (`Total: ₱20,000 / ₱50,000`)
    - Tapping any log entry opens `PaySlipDetailModal` showing full receipt details (including payment notes).
    - Footer button shows `"Log Payment"` (with remaining balance) while active, and hides once closed (`"Closed • Paid Out"` banner).
- **`RecordPaydayModal.tsx`**:
    - For `multi_payment`: title `"Log Partial / Full Payment"`, defaults `payDate` to today, pre-fills remaining balance (editable to any partial, full, or excess amount), and never forces `closeJob: true`.
    - Live settlement preview banner dynamically updates as the user types:
        - If `totalPaid + enteredAmount < target`: _"Partial payment — ₱X remaining after this deposit. Job stays open."_
        - If `totalPaid + enteredAmount >= target`: _"Meets agreed total — this payment will complete and close the job."_
    - Notes placeholder tailored for milestones (e.g., `"e.g. 50% Downpayment, Milestone 2, Final Balance"`).
- **`obligations.tsx`**:
    - Toast message reflects whether the payment was partial (`"Payment logged — ₱X remaining"`) or settled and closed the job (`"Final payment logged and income closed"`).

---

## Left to Implementation Plan

- Exact SQLite migration unit tests, partial/overpayment/same-day service tests, and component verification steps will be detailed in the implementation plan.
