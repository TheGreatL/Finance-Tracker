# Multi-Payment Jobs & Payment Logs Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Created:** 2026-11-28 11:05 (Local Time)

**Goal:** Add a `'multi_payment'` job pay schedule allowing unlimited partial payments (including same-day transfers), automatic closure only once cumulative payments meet or exceed the agreed total, and a dedicated Payment Logs UI.

**Architecture:** Extend `PaySchedule` with `'multi_payment'`, migrate SQLite `jobs` CHECK constraint and lift `UNIQUE(job_id, pay_date)` on `pay_slips` while retaining duplicate-date protection in `salaryService.ts` for recurring and one-time schedules. Update `salaryService.ts` to record actual partial amounts, track cumulative paid/remaining balances, skip auto-deposit for `multi_payment`, and close the job only when cumulative payments meet or exceed the agreed target. Update job modals, cards, detail sheet (with a dedicated Payment Logs timeline), and payment recording modal.

**Tech Stack:** React Native, Expo SQLite, TypeScript, Vitest, NativeWind, Lucide React Native.

**Spec:** `docs/superpowers/specs/2026-11-28-1104-multi-payment-jobs-design.md`

## Global Constraints

- Zero emojis or emoticons across all code, UI labels, toasts, and comments.
- Preserve double-deposit idempotency for recurring schedules (`monthly`, `semi_monthly`, `biweekly`, `weekly`) and `one_time` jobs.
- All SQLite schema evolutions must be non-destructive for existing user databases.
- Run `npm run test --workspace=@finance-tracker/mobile`, `npm run typecheck`, and `npx prettier --check` on all touched files before completion.

## Review Focus

1. **Same-day partial payments on a `multi_payment` job:** Two partial payments logged on the exact same `pay_date` must both succeed, create two distinct `pay_slips` and `transactions`, and order deterministically newest-first by `pay_date DESC, created_at DESC`.
2. **Partial payment must never auto-close a `multi_payment` job:** Logging ₱20,000 against a ₱50,000 `multi_payment` job in Quick Mode must record `gross_amount = 20000`, `net_amount = 20000`, leave `status = 'active'`, and NOT be prematurely archived by `reconcileOneTimeJobs` or `db.ts` startup healing.
3. **Overpayment / final payment closes the job:** Logging a final payment that meets or exceeds the remaining balance (e.g., ₱35,000 when ₱30,000 remains) must record the full ₱35,000 transaction/slip and automatically transition `jobs.status` to `'archived'`.
4. **Auto-deposit must skip `multi_payment`:** `processDuePaydays` must never auto-deposit or create `salary_due` notifications for a `multi_payment` job even when `payout_date <= referenceDate`.
5. **Existing recurring jobs retain duplicate-date protection:** Calling `recordPaydayManual` twice on the same `pay_date` for a `monthly` or `one_time` job must still throw the duplicate pay slip error.

---

### Task 1: Schema, Non-Destructive Migrations, Types & Presets

**Files:**

- Modify: `apps/mobile/src/types/database.ts:197-237`
- Modify: `apps/mobile/src/constants/salaryPresets.ts:84-91`
- Modify: `apps/mobile/src/database/schema.ts:136-206`
- Modify: `apps/mobile/src/database/db.ts:245-475`
- Test: `apps/mobile/tests/salary_database.test.ts`

**Interfaces:**

- Produces:
    - `PaySchedule = 'monthly' | 'semi_monthly' | 'biweekly' | 'weekly' | 'one_time' | 'multi_payment'` in `apps/mobile/src/types/database.ts`
    - `JobRecord.payments_count?: number` in `apps/mobile/src/types/database.ts`
    - `PAY_SCHEDULE_OPTIONS` entry `{ id: 'multi_payment', label: 'Multi-Payment', description: 'Log partial payments until total is met' }` in `apps/mobile/src/constants/salaryPresets.ts`

- [ ] **Step 1: Update `apps/mobile/tests/salary_database.test.ts` with failing schema assertions**

Update the `jobs` CHECK assertion to expect `'multi_payment'` in `pay_schedule`, and update the `pay_slips` test to assert `SCHEMA_SQL` defines `pay_slips` without `UNIQUE(job_id, pay_date)` so same-day multi-payments are permitted.

- [ ] **Step 2: Run database tests to verify failure**

Run: `npm run test --workspace=@finance-tracker/mobile tests/salary_database.test.ts`
Expected: FAIL on the updated `pay_schedule` CHECK and `pay_slips` uniqueness assertions.

- [ ] **Step 3: Update types, presets, `SCHEMA_SQL`, and SQLite migrations**

1. In `apps/mobile/src/types/database.ts`, add `'multi_payment'` to `PaySchedule` and `payments_count?: number` to `JobRecord`.
2. In `apps/mobile/src/constants/salaryPresets.ts`, append `{ id: 'multi_payment', label: 'Multi-Payment', description: 'Log partial payments until total is met' }` to `PAY_SCHEDULE_OPTIONS`.
3. In `apps/mobile/src/database/schema.ts`, add `'multi_payment'` to `jobs.pay_schedule` CHECK constraint and remove `UNIQUE(job_id, pay_date)` from `pay_slips`.
4. In `apps/mobile/src/database/db.ts`:
    - Update initial table creation SQL for `jobs` (include `'multi_payment'`) and `pay_slips` (remove `UNIQUE(job_id, pay_date)`).
    - Update step `9b` migration check to migrate `jobs` if `!tableInfo.sql.includes('multi_payment')`, preserving `payout_date` and `is_variable_salary` when present.
    - Add step `11c` migration check: if `sqlite_master` SQL for `pay_slips` contains `UNIQUE(job_id, pay_date)`, recreate `pay_slips` without the unique constraint and copy all rows and indexes non-destructively.
    - Keep `getDatabase()` startup healing strictly scoped so `one_time` healing remains intact and `multi_payment` jobs are never closed on partial payments (only when `SUM(net_amount)` meets or exceeds agreed amount after deductions).

- [ ] **Step 4: Run database tests to verify pass**

Run: `npm run test --workspace=@finance-tracker/mobile tests/salary_database.test.ts`
Expected: PASS (all tests green).

---

### Task 2: Multi-Payment Service Logic, Partial Recording & Auto-Close Rules

**Files:**

- Modify: `apps/mobile/src/services/salaryService.ts`
- Test: `apps/mobile/tests/salary_service.test.ts`
- Test: `apps/mobile/tests/salary_payday_processing.test.ts`

**Interfaces:**

- Consumes: `PaySchedule`, `JobRecord.payments_count` from Task 1.
- Produces:
    - `normalizeMonthlySalary(amount, 'multi_payment') -> amount`
    - `getNextPayDate('multi_payment', payDay1, payDay2, fromDate, payoutDate) -> payoutDate || ''`
    - `getJobPaymentSummary(db, jobId) -> JobPaymentSummary` (works for both `'one_time'` and `'multi_payment'`)
    - `recordPaydayManual(db, input)` allowing same-day multi-payments, recording actual partial amounts in Quick Mode, and auto-archiving only when `totalPaid >= agreedTarget - 0.01`.
    - `getAllJobs` / `getJobById` populating `remaining_balance`, `total_paid`, `payments_count`, and `is_fully_paid` for both `'one_time'` and `'multi_payment'`.

- [ ] **Step 1: Write failing tests in `salary_service.test.ts` and `salary_payday_processing.test.ts`**

Add tests covering all 5 Review Focus cases:

1. `salary_service.test.ts`:
    - `normalizeMonthlySalary(50000, 'multi_payment')` returns `50000`.
    - `getJobPaymentSummary` calculates partial remaining balance and `isFullyPaid = false` for `multi_payment` when 20,000 of 50,000 paid, and `isFullyPaid = true` when 55,000 of 50,000 paid (overpayment).
    - `getIncomeSummary` includes active `multi_payment` jobs only if `payout_date` is in the current month and excludes them from `nextPayday` when no `payout_date` is set or already paid.
2. `salary_payday_processing.test.ts`:
    - `recordPaydayManual` logs a partial payment (20,000 of 50,000) in Quick Mode for `multi_payment`: stores `gross_amount = 20000`, `net_amount = 20000`, `total_deductions = 0`, and does NOT update `jobs.status` to `'archived'`.
    - `recordPaydayManual` allows logging two partial payments on the exact same `pay_date` for `multi_payment`, while still throwing on duplicate `pay_date` for `'monthly'` jobs.
    - `recordPaydayManual` automatically archives a `multi_payment` job when a subsequent payment meets or exceeds the remaining balance (e.g., 20,000 + 35,000 >= 50,000).
    - `processDuePaydays` skips `multi_payment` jobs even when `payout_date <= referenceDate` (0 transactions, 0 notifications).

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm run test --workspace=@finance-tracker/mobile tests/salary_service.test.ts tests/salary_payday_processing.test.ts`
Expected: FAIL on the new `multi_payment` test cases.

- [ ] **Step 3: Implement `multi_payment` logic in `apps/mobile/src/services/salaryService.ts`**

1. `normalizeMonthlySalary`: handle `'multi_payment'` returning `safeAmount`.
2. `getNextPayDate`: for `'multi_payment'`, return `payoutDate || ''`.
3. `getAllJobs` & `getJobById`: compute `remaining_balance`, `total_paid`, `payments_count`, and `is_fully_paid` for `row.pay_schedule === 'one_time' || row.pay_schedule === 'multi_payment'`.
4. `getJobPaymentSummary`: evaluate `isFullyPaid` for both `'one_time'` and `'multi_payment'` using `slipCount > 0 && (remainingNet <= 0.01 || remainingGross <= 0.01)`.
5. `getIncomeSummary`: apply current-month `payout_date` filtering to `'multi_payment'` (if `payout_date` is empty/null, exclude from current-month expected stats so unscheduled contracts don't distort monthly projections), and skip `'multi_payment'` from `nearestPayday` when `payout_date` is null/empty or `existingSlips` cover the balance.
6. `getPaySlipsByJob`: order by `ps.pay_date DESC, ps.created_at DESC`.
7. `executePaydayDeposit`:
    - For `job.pay_schedule === 'multi_payment'`:
        - When `options?.grossAmount === undefined && options?.netAmount !== undefined` (Quick Mode), set `finalGross = options.netAmount`, `finalDeductionsTotal = 0`, `finalDeductionsSnapshot = []`, and `earningsResult.basicPay = options.netAmount` so the partial payment slip records the exact amount paid.
        - After inserting the pay slip, query `SUM(gross_amount)` and `SUM(net_amount)` from `pay_slips WHERE job_id = ?`, compute job's `expectedNet = calculateNetTakeHome(job.gross_salary, jobDeductions).netTakeHome`, and execute `UPDATE jobs SET status = 'archived'` ONLY if `totalNet >= expectedNet - 0.01 || totalGross >= job.gross_salary - 0.01 || options?.closeJob`.
8. `processDuePaydays`: skip `job.pay_schedule === 'multi_payment'` completely (`continue`).
9. `recordPaydayManual`: only run the `SELECT * FROM pay_slips WHERE job_id = ? AND pay_date = ?` duplicate-date check when `job.pay_schedule !== 'multi_payment'`.

- [ ] **Step 4: Run tests to verify pass**

Run: `npm run test --workspace=@finance-tracker/mobile tests/salary_service.test.ts tests/salary_payday_processing.test.ts`
Expected: PASS (all tests green).

---

### Task 3: Job Creation & Editing Forms (`AddJobModal` & `EditJobModal`)

**Files:**

- Modify: `apps/mobile/src/components/salary/AddJobModal.tsx`
- Modify: `apps/mobile/src/components/salary/EditJobModal.tsx`

**Interfaces:**

- Consumes: `PAY_SCHEDULE_OPTIONS` (with `'multi_payment'`) from Task 1.

- [ ] **Step 1: Update `AddJobModal.tsx`**

1. Treat `isMultiPayment = paySchedule === 'multi_payment'` and `isNonRecurring = isOneTime || isMultiPayment`.
2. When `isMultiPayment`:
    - Hide recurring `1st Payday` / `2nd Payday` inputs and hide the `Variable Salary (Attendance Based)` toggle (always save `isVariableSalary: false` for `multi_payment`).
    - Show an **Optional Target Completion Date** picker with a `"Clear"` button (default empty/optional; `payoutDate` is NOT required when `isMultiPayment`).
    - Label gross amount field as `"Total Agreed Amount *"`.
    - Set `payDay1 = payoutDate ? parseInt(payoutDate.split('-')[2], 10) || 1 : 1` and `payoutDate: payoutDate.trim() || null`.

- [ ] **Step 2: Update `EditJobModal.tsx`**

Mirror the exact same `isMultiPayment` form behavior, initializing `payoutDate` to `job.payout_date || ''` when editing a `multi_payment` job so optional target dates stay empty if unset.

---

### Task 4: Progress Card, Dedicated Payment Logs UI & Receipt Modal

**Files:**

- Modify: `apps/mobile/src/components/salary/JobCard.tsx`
- Modify: `apps/mobile/src/components/salary/JobDetailSheet.tsx`
- Modify: `apps/mobile/src/components/salary/PaySlipDetailModal.tsx`

**Interfaces:**

- Consumes: `JobRecord` (`remaining_balance`, `total_paid`, `payments_count`, `is_fully_paid`) and `getPaySlipsByJob` (ordered `pay_date DESC, created_at DESC`) from Task 2.

- [ ] **Step 1: Update `JobCard.tsx`**

1. Handle `'multi_payment'` in `scheduleLabel` (`'Multi-Payment'`).
2. When `isMultiPayment`:
    - Show emerald badge `"Paid • Multi-Payment"` when `isArchived`.
    - Inside the financials box, render a progress bar (`Paid ₱X / ₱Y` + `Z%`), remaining balance (`Remaining: ₱R`), and payment count (`N payment(s) logged`).
    - In the footer, show target date countdown only if `job.payout_date` is set; otherwise show the deposit pocket badge and `"Flexible multi-payment"` label.

- [ ] **Step 2: Add Dedicated Payment Logs UI to `JobDetailSheet.tsx`**

1. Detect `isMultiPayment = job.pay_schedule === 'multi_payment'`.
2. For `isMultiPayment`:
    - In the Earnings & Take-Home card, display a visual progress bar, `Total Paid`, `Remaining Balance`, percentage paid, and `Payments Logged` count.
    - Compute chronological sequence numbers and running cumulative totals for each payment in `paySlips` (numbering oldest = `#1` to newest = `#N`, displayed newest-first).
    - Render a prominent **Payment Logs (`N`)** section **above** Itemized Deductions (with a clear empty state `"No Payments Logged Yet"` when `paySlips.length === 0`).
    - Each log row displays:
        - Sequence pill (`#1`, `#2`, ...)
        - Formatted date & time (`formatDisplayDate(slip.pay_date) • formatTime12(slip.created_at)`)
        - Note text if present (`slip.notes`) and destination pocket (`PocketBadge` + `slip.pocket_name`)
        - Deposited amount (`+formatCurrency(slip.net_amount)`) and running total (`Running: formatCurrency(runningTotal) / formatCurrency(targetTotal)`)
        - Tapping opens `onViewPaySlip(slip)`.
    - Hide the duplicate bottom `"Lifetime Pay Slips"` section when `isMultiPayment` (since Payment Logs replaces it prominently above).
    - Banner when `isArchived`: `"Closed • Paid Out"` — `"All payments met the agreed total and this income is closed."`
    - Banner & footer action when active: `"Log Payment"` / `"Log Payment (₱X left)"`.

- [ ] **Step 3: Enhance `PaySlipDetailModal.tsx`**

Render `paySlip.notes` cleanly inside the receipt modal when present so users tapping a Multi-Payment log entry can see the full note alongside date, time, amount, and pocket.

---

### Task 5: Payment Logging Modal & Obligations Feedback

**Files:**

- Modify: `apps/mobile/src/components/salary/RecordPaydayModal.tsx`
- Modify: `apps/mobile/app/(tabs)/obligations.tsx`

**Interfaces:**

- Consumes: `recordPaydayManual`, `getJobPaymentSummary`, `RecordPaydayInput` from Tasks 1–2.

- [ ] **Step 1: Update `RecordPaydayModal.tsx` for `multi_payment`**

1. Detect `isMultiPayment = job?.pay_schedule === 'multi_payment'`.
2. On open for `isMultiPayment`:
    - Default `payDate` to today (`todayStr`).
    - Fetch `getPaySlipsByJob(db, job.id)` alongside deductions, compute `totalPaidNet` and `remainingNet`, and pre-fill `quickNetStr` and `basicPayStr` with `remainingNet` (editable to any partial, full, or higher amount).
3. Live settlement preview banner for `isMultiPayment`:
    - Compute `projectedPaid = totalPaidNet + activeNetAmount` and `projectedRemaining = Math.max(0, expectedNet - projectedPaid)`.
    - Display progress summary (`Paid so far: ₱X / ₱Y`) and dynamic status:
        - If `projectedRemaining > 0.01`: `"Partial payment — ₱${projectedRemaining} remaining after this deposit. Job stays active."`
        - If `projectedRemaining <= 0.01`: `"Meets agreed total — this payment will complete and close the job."`
4. Submit behavior:
    - Pass `closeJob: isOneTime` (never force `closeJob: true` for `isMultiPayment` — `salaryService` closes it strictly when cumulative total >= agreed target).
    - Update header title (`"Log Payment"`), notes placeholder (`"e.g. 50% Downpayment, Milestone 2, Final Balance"`), and confirm button (`"Log Payment & Close"` when `projectedRemaining <= 0.01`, else `"Log Payment"`).

- [ ] **Step 2: Update toast message in `apps/mobile/app/(tabs)/obligations.tsx`**

In `handleRecordPayday`: after `recordPaydayManual` and `loadData`, if `targetJob?.pay_schedule === 'multi_payment'`, check the updated job via `getJobById(db, input.jobId)`:

- If `updatedJob?.status === 'archived'`: `showToast('Final payment logged and income closed')`.
- Otherwise: `showToast('Payment logged — ' + formatCurrency(updatedJob?.remaining_balance ?? 0) + ' remaining')`.

- [ ] **Step 3: Full Verification**

Run:

1. `npm run test --workspace=@finance-tracker/mobile` — Expected: all test files and tests pass.
2. `npm run typecheck` — Expected: 0 errors across all workspaces.
3. `npx prettier --check` on all modified files — Expected: all matched files use Prettier code style.
