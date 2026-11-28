import type { SQLiteDatabase } from 'expo-sqlite';
import { sendSalaryDepositNotification, sendSalaryDueNotification } from './notificationService';
import type {
    JobRecord,
    JobDeductionRecord,
    PaySlipRecord,
    CreateJobInput,
    UpdateJobInput,
    CreateDeductionInput,
    RecordPaydayInput,
    EarningsSnapshotItem,
    DeductionSnapshotItem,
    PaySchedule,
    JobStatus,
    DeductionCategory,
    DeductionCutoff
} from '../types/database';

export interface CalculatedDeductionItem {
    id?: string;
    name: string;
    category: DeductionCategory;
    amount: number;
    isPercentage?: boolean;
    percentageRate?: number | null;
    payCutoff?: DeductionCutoff;
}

export interface SalaryBreakdownResult {
    grossSalary: number;
    totalDeductions: number;
    netTakeHome: number;
    itemized: CalculatedDeductionItem[];
}

export interface CategorizedDeductions {
    tax: number;
    statutory: number;
    workplace: number;
    other: number;
    total: number;
}

export interface IncomeSummary {
    activeJobsCount: number;
    archivedJobsCount: number;
    monthlyGross: number;
    monthlyDeductions: number;
    monthlyNetTakeHome: number;
    deductionBreakdown: CategorizedDeductions;
    nextPayday?: {
        jobId: string;
        jobTitle: string;
        companyName: string;
        payDate: string;
        netAmount: number;
        pocketName: string;
        institutionColor?: string;
        daysRemaining: number;
        isVariableSalary?: boolean;
    };
}

/**
 * Calculates net take-home pay by evaluating fixed and percentage-based deductions.
 * Supports filtering deductions to a specific semi-monthly cut-off (first_cutoff, second_cutoff, or both).
 */
export function calculateNetTakeHome(
    grossSalary: number,
    deductions: Array<{
        name: string;
        category: DeductionCategory;
        amount: number;
        isPercentage?: boolean;
        percentageRate?: number | null;
        payCutoff?: DeductionCutoff;
        pay_cutoff?: DeductionCutoff;
    }>,
    targetCutoff?: DeductionCutoff
): SalaryBreakdownResult {
    const safeGross = Math.max(0, grossSalary || 0);
    let totalDeductions = 0;

    const applicableDeductions = deductions.filter((d) => {
        const cutoff = d.payCutoff || d.pay_cutoff || 'both';
        if (!targetCutoff || targetCutoff === 'both') return true;
        return cutoff === 'both' || cutoff === targetCutoff;
    });

    const itemized: CalculatedDeductionItem[] = applicableDeductions.map((d) => {
        const calculatedAmount =
            d.isPercentage && d.percentageRate && d.percentageRate > 0
                ? Math.round(((safeGross * d.percentageRate) / 100) * 100) / 100
                : Math.max(0, d.amount || 0);
        totalDeductions += calculatedAmount;
        return {
            name: d.name,
            category: d.category,
            amount: calculatedAmount,
            isPercentage: Boolean(d.isPercentage),
            percentageRate: d.percentageRate ?? null,
            payCutoff: d.payCutoff || d.pay_cutoff || 'both'
        };
    });

    totalDeductions = Math.round(totalDeductions * 100) / 100;
    const netTakeHome = Math.max(0, Math.round((safeGross - totalDeductions) * 100) / 100);

    return {
        grossSalary: safeGross,
        totalDeductions,
        netTakeHome,
        itemized
    };
}

export interface AttendanceAdjustments {
    basicPay?: number;
    overtimePay?: number;
    holidayPay?: number;
    allowances?: number;
    undertimeDeduction?: number;
    absenceDeduction?: number;
}

export interface AdjustedEarningsResult {
    grossEarnings: number;
    basicPay: number;
    overtimePay: number;
    holidayPay: number;
    allowances: number;
    undertimeDeduction: number;
    absenceDeduction: number;
    itemized: EarningsSnapshotItem[];
}

/**
 * Calculates adjusted gross earnings incorporating attendance adjustments:
 * Overtime, Holiday pay, Allowances, Tardiness/Undertime, and Absences.
 */
export function calculateAdjustedEarnings(basePay: number, adjustments?: AttendanceAdjustments): AdjustedEarningsResult {
    const basic = Math.max(0, adjustments?.basicPay !== undefined ? adjustments.basicPay : basePay);
    const overtime = Math.max(0, adjustments?.overtimePay || 0);
    const holiday = Math.max(0, adjustments?.holidayPay || 0);
    const allowances = Math.max(0, adjustments?.allowances || 0);
    const undertime = Math.max(0, adjustments?.undertimeDeduction || 0);
    const absences = Math.max(0, adjustments?.absenceDeduction || 0);

    const itemized: EarningsSnapshotItem[] = [{ name: 'Basic Pay', amount: basic, type: 'basic' }];
    if (overtime > 0) itemized.push({ name: 'Overtime Pay', amount: overtime, type: 'overtime' });
    if (holiday > 0) itemized.push({ name: 'Holiday / Premium Pay', amount: holiday, type: 'holiday' });
    if (allowances > 0) itemized.push({ name: 'Allowances & Incentives', amount: allowances, type: 'allowance' });
    if (undertime > 0) itemized.push({ name: 'Tardiness & Undertime', amount: undertime, type: 'undertime' });
    if (absences > 0) itemized.push({ name: 'Absences & LWOP', amount: absences, type: 'absence' });

    const additions = basic + overtime + holiday + allowances;
    const subtractions = undertime + absences;
    const grossEarnings = Math.max(0, Math.round((additions - subtractions) * 100) / 100);

    return {
        grossEarnings,
        basicPay: basic,
        overtimePay: overtime,
        holidayPay: holiday,
        allowances,
        undertimeDeduction: undertime,
        absenceDeduction: absences,
        itemized
    };
}

/**
 * Normalizes salary amounts into expected monthly earnings based on pay frequency.
 */
export function normalizeMonthlySalary(amount: number, schedule: PaySchedule): number {
    const safeAmount = Math.max(0, amount || 0);
    switch (schedule) {
        case 'monthly':
            return safeAmount;
        case 'semi_monthly':
            return safeAmount * 2;
        case 'biweekly':
            return Math.round(((safeAmount * 26) / 12) * 100) / 100;
        case 'weekly':
            return Math.round(((safeAmount * 52) / 12) * 100) / 100;
        case 'one_time':
        case 'multi_payment':
            return safeAmount;
        default:
            return safeAmount;
    }
}

/**
 * Groups deductions into tax, statutory, workplace, and other buckets.
 */
export function categorizeDeductions(
    deductions: Array<{
        category: DeductionCategory;
        amount: number;
        isPercentage?: boolean;
        percentageRate?: number | null;
    }>,
    grossSalary: number = 0
): CategorizedDeductions {
    let tax = 0;
    let statutory = 0;
    let workplace = 0;
    let other = 0;

    for (const d of deductions) {
        let amt = d.amount || 0;
        if (d.isPercentage && d.percentageRate && grossSalary > 0) {
            amt = (grossSalary * d.percentageRate) / 100;
        }
        switch (d.category) {
            case 'tax':
                tax += amt;
                break;
            case 'statutory':
                statutory += amt;
                break;
            case 'workplace':
                workplace += amt;
                break;
            case 'other':
            default:
                other += amt;
                break;
        }
    }

    const total = Math.round((tax + statutory + workplace + other) * 100) / 100;

    return {
        tax: Math.round(tax * 100) / 100,
        statutory: Math.round(statutory * 100) / 100,
        workplace: Math.round(workplace * 100) / 100,
        other: Math.round(other * 100) / 100,
        total
    };
}

/**
 * Clamps target day to the last valid calendar day of the given month.
 * Month index is 0-based (0 = Jan, 1 = Feb, etc.)
 */
export function clampDayToMonth(year: number, monthIndex: number, targetDay: number): number {
    const lastDayOfMonth = new Date(year, monthIndex + 1, 0).getDate();
    return Math.min(Math.max(1, targetDay), lastDayOfMonth);
}

/**
 * Calculates the next upcoming payday formatted as YYYY-MM-DD.
 */
export function getNextPayDate(
    schedule: PaySchedule,
    payDay1: number,
    payDay2?: number | null,
    fromDate: Date = new Date(),
    payoutDate?: string | null
): string {
    const fromYear = fromDate.getFullYear();
    const fromMonth = fromDate.getMonth();
    const fromDay = fromDate.getDate();

    const pad = (n: number) => String(n).padStart(2, '0');

    if (schedule === 'multi_payment') {
        return payoutDate || '';
    }

    if (schedule === 'one_time') {
        if (payoutDate) return payoutDate;
        return `${fromYear}-${pad(fromMonth + 1)}-${pad(clampDayToMonth(fromYear, fromMonth, payDay1 || 1))}`;
    }

    if (schedule === 'monthly') {
        const dayThisMonth = clampDayToMonth(fromYear, fromMonth, payDay1);
        if (fromDay <= dayThisMonth) {
            return `${fromYear}-${pad(fromMonth + 1)}-${pad(dayThisMonth)}`;
        }
        // Next month
        const nextMonthDate = new Date(fromYear, fromMonth + 1, 1);
        const nextYear = nextMonthDate.getFullYear();
        const nextMonth = nextMonthDate.getMonth();
        const dayNextMonth = clampDayToMonth(nextYear, nextMonth, payDay1);
        return `${nextYear}-${pad(nextMonth + 1)}-${pad(dayNextMonth)}`;
    }

    if (schedule === 'semi_monthly') {
        const d1 = Math.min(payDay1, payDay2 || 30);
        const d2 = Math.max(payDay1, payDay2 || 30);

        const clampedD1 = clampDayToMonth(fromYear, fromMonth, d1);
        const clampedD2 = clampDayToMonth(fromYear, fromMonth, d2);

        if (fromDay <= clampedD1) {
            return `${fromYear}-${pad(fromMonth + 1)}-${pad(clampedD1)}`;
        }
        if (fromDay <= clampedD2) {
            return `${fromYear}-${pad(fromMonth + 1)}-${pad(clampedD2)}`;
        }

        // Roll over to next month's first pay date
        const nextMonthDate = new Date(fromYear, fromMonth + 1, 1);
        const nextYear = nextMonthDate.getFullYear();
        const nextMonth = nextMonthDate.getMonth();
        const nextClampedD1 = clampDayToMonth(nextYear, nextMonth, d1);
        return `${nextYear}-${pad(nextMonth + 1)}-${pad(nextClampedD1)}`;
    }

    if (schedule === 'weekly' || schedule === 'biweekly') {
        const intervalDays = schedule === 'weekly' ? 7 : 14;
        // Anchor to payDay1 in current month
        const clampedAnchor = clampDayToMonth(fromYear, fromMonth, payDay1);
        const anchorDate = new Date(fromYear, fromMonth, clampedAnchor);

        // If anchor is in future or today
        if (fromDay <= clampedAnchor) {
            return `${fromYear}-${pad(fromMonth + 1)}-${pad(clampedAnchor)}`;
        }

        // Advance by interval days until >= fromDate
        const current = new Date(anchorDate);
        const fromMidnight = new Date(fromYear, fromMonth, fromDay);
        while (current < fromMidnight) {
            current.setDate(current.getDate() + intervalDays);
        }
        return `${current.getFullYear()}-${pad(current.getMonth() + 1)}-${pad(current.getDate())}`;
    }

    return `${fromYear}-${pad(fromMonth + 1)}-${pad(clampDayToMonth(fromYear, fromMonth, payDay1))}`;
}

/**
 * Creates a new job with itemized deductions atomically.
 */
export async function createJob(db: SQLiteDatabase, input: CreateJobInput, deductions: CreateDeductionInput[] = []): Promise<JobRecord> {
    const id = `job_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const now = new Date().toISOString();
    const salaryPeriod = input.salaryPeriod || 'per_paycheck';
    const color = input.color || '#4F46E5';

    await db.withTransactionAsync(async () => {
        await db.runAsync(
            `INSERT INTO jobs (
        id, title, company_name, employment_type, pay_schedule,
        pay_day_1, pay_day_2, payout_date, gross_salary, salary_period,
        target_pocket_id, is_variable_salary, status, color, notes, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
            [
                id,
                input.title.trim(),
                input.companyName.trim(),
                input.employmentType,
                input.paySchedule,
                input.payDay1,
                input.payDay2 ?? null,
                input.payoutDate ?? null,
                input.grossSalary,
                salaryPeriod,
                input.targetPocketId,
                input.isVariableSalary ? 1 : 0,
                'active',
                color,
                input.notes?.trim() || '',
                now,
                now
            ]
        );

        for (const d of deductions) {
            const deductionId = `ded_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
            await db.runAsync(
                `INSERT INTO job_deductions (
          id, job_id, name, category, amount, is_percentage, percentage_rate, pay_cutoff, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
                [
                    deductionId,
                    id,
                    d.name.trim(),
                    d.category,
                    d.amount,
                    d.isPercentage ? 1 : 0,
                    d.percentageRate ?? null,
                    d.payCutoff || 'both',
                    now,
                    now
                ]
            );
        }
    });

    const created = await getJobById(db, id);
    if (!created) {
        throw new Error(`Failed to retrieve newly created job ${id}`);
    }
    return created;
}

/**
 * Automatically archives any active one-time jobs whose payout has already been deposited.
 * Ensures lingering one-time jobs in the database get closed upon loading.
 */
export async function reconcileOneTimeJobs(db: SQLiteDatabase): Promise<number> {
    try {
        const activeOneTimeJobs = await db.getAllAsync<{ id: string; gross_salary: number }>(
            `SELECT j.id, j.gross_salary FROM jobs j WHERE j.status = 'active' AND j.pay_schedule = 'one_time';`
        );

        if (!activeOneTimeJobs || activeOneTimeJobs.length === 0) {
            return 0;
        }

        let closedCount = 0;
        const now = new Date().toISOString();

        for (const job of activeOneTimeJobs) {
            const stats = await db.getFirstAsync<{ total_gross: number; total_net: number; slip_count: number }>(
                `SELECT COALESCE(SUM(gross_amount), 0) as total_gross, COALESCE(SUM(net_amount), 0) as total_net, COUNT(*) as slip_count FROM pay_slips WHERE job_id = ?;`,
                [job.id]
            );
            if (stats && stats.slip_count > 0) {
                if (stats.total_gross >= job.gross_salary - 0.01 || stats.total_net > 0) {
                    await db.runAsync(`UPDATE jobs SET status = ?, updated_at = ? WHERE id = ?;`, ['archived', now, job.id]);
                    closedCount++;
                }
            }
        }

        return closedCount;
    } catch {
        return 0;
    }
}

export interface JobPaymentSummary {
    totalAgreedGross: number;
    expectedNet: number;
    totalPaidGross: number;
    totalPaidNet: number;
    remainingGross: number;
    remainingNet: number;
    isFullyPaid: boolean;
    slipCount: number;
}

/**
 * Computes payment status, total deposited, and remaining balance for a job.
 */
export async function getJobPaymentSummary(db: SQLiteDatabase, jobId: string): Promise<JobPaymentSummary> {
    const job = await getJobById(db, jobId);
    if (!job) {
        throw new Error(`Job '${jobId}' not found.`);
    }

    const deductions = await getDeductionsByJobId(db, jobId);
    const breakdown = calculateNetTakeHome(job.gross_salary, deductions);
    const expectedNet = breakdown.netTakeHome;

    const stats = await db.getFirstAsync<{ total_gross: number; total_net: number; slip_count: number }>(
        `SELECT COALESCE(SUM(gross_amount), 0) as total_gross, COALESCE(SUM(net_amount), 0) as total_net, COUNT(*) as slip_count FROM pay_slips WHERE job_id = ?;`,
        [jobId]
    );

    const totalPaidGross = stats?.total_gross || 0;
    const totalPaidNet = stats?.total_net || 0;
    const slipCount = stats?.slip_count || 0;

    const remainingGross = Math.max(0, Math.round((job.gross_salary - totalPaidGross) * 100) / 100);
    const remainingNet = Math.max(0, Math.round((expectedNet - totalPaidNet) * 100) / 100);

    const isFullyPaid =
        job.pay_schedule === 'multi_payment'
            ? slipCount > 0 && remainingNet <= 0.01
            : job.pay_schedule === 'one_time' &&
              slipCount > 0 &&
              (remainingGross <= 0.01 || remainingNet <= 0.01 || totalPaidGross >= job.gross_salary - 0.01);

    return {
        totalAgreedGross: job.gross_salary,
        expectedNet,
        totalPaidGross,
        totalPaidNet,
        remainingGross,
        remainingNet,
        isFullyPaid,
        slipCount
    };
}

/**
 * Retrieves all jobs with joined pocket and institution details.
 */
export async function getAllJobs(db: SQLiteDatabase, statusFilter?: JobStatus): Promise<JobRecord[]> {
    await reconcileOneTimeJobs(db).catch(() => 0);

    let query = `
    SELECT 
      j.*,
      p.name as pocket_name,
      i.name as institution_name,
      i.color as institution_color,
      i.code as institution_code
    FROM jobs j
    LEFT JOIN account_pockets p ON j.target_pocket_id = p.id
    LEFT JOIN institutions i ON p.institution_id = i.id
  `;
    const params: any[] = [];

    if (statusFilter) {
        query += ` WHERE j.status = ?`;
        params.push(statusFilter);
    }

    query += ` ORDER BY j.created_at DESC;`;

    const rows = await db.getAllAsync<any>(query, params);
    const jobs: JobRecord[] = [];

    for (const row of rows) {
        const deductions = await getDeductionsByJobId(db, row.id);
        const breakdown = calculateNetTakeHome(row.gross_salary, deductions);

        const monthlyGross = normalizeMonthlySalary(row.gross_salary, row.pay_schedule);
        let monthlyDeductions = 0;
        if (row.pay_schedule === 'semi_monthly') {
            for (const d of breakdown.itemized) {
                const cutoff = d.payCutoff || 'both';
                monthlyDeductions += cutoff === 'both' ? d.amount * 2 : d.amount;
            }
            monthlyDeductions = Math.round(monthlyDeductions * 100) / 100;
        } else {
            monthlyDeductions = normalizeMonthlySalary(breakdown.totalDeductions, row.pay_schedule);
        }
        const monthlyNet = Math.max(0, Math.round((monthlyGross - monthlyDeductions) * 100) / 100);

        let remainingBalance = 0;
        let totalPaid = 0;
        let paymentsCount = 0;
        let isFullyPaid = false;

        if (row.pay_schedule === 'one_time' || row.pay_schedule === 'multi_payment') {
            try {
                const slipStats = await db.getFirstAsync<{ total_gross: number; total_net: number; slip_count: number }>(
                    `SELECT COALESCE(SUM(gross_amount), 0) as total_gross, COALESCE(SUM(net_amount), 0) as total_net, COUNT(*) as slip_count FROM pay_slips WHERE job_id = ?;`,
                    [row.id]
                );
                totalPaid = slipStats?.total_net || 0;
                paymentsCount = slipStats?.slip_count || 0;
                remainingBalance = Math.max(0, Math.round((breakdown.netTakeHome - totalPaid) * 100) / 100);
                isFullyPaid =
                    row.pay_schedule === 'multi_payment'
                        ? paymentsCount > 0 && remainingBalance <= 0.01
                        : paymentsCount > 0 && (remainingBalance <= 0.01 || (slipStats?.total_gross || 0) >= row.gross_salary - 0.01);
            } catch {
                // Ignore query failure if mock db doesn't define it
            }
        }

        jobs.push({
            ...row,
            deductions_count: deductions.length,
            total_deductions: breakdown.totalDeductions,
            net_take_home: breakdown.netTakeHome,
            monthly_gross: monthlyGross,
            monthly_deductions: monthlyDeductions,
            monthly_net: monthlyNet,
            remaining_balance: remainingBalance,
            total_paid: totalPaid,
            payments_count: paymentsCount,
            is_fully_paid: isFullyPaid
        });
    }

    return jobs;
}

/**
 * Retrieves a single job by ID with joined details.
 */
export async function getJobById(db: SQLiteDatabase, id: string): Promise<JobRecord | null> {
    const query = `
    SELECT 
      j.*,
      p.name as pocket_name,
      i.name as institution_name,
      i.color as institution_color,
      i.code as institution_code
    FROM jobs j
    LEFT JOIN account_pockets p ON j.target_pocket_id = p.id
    LEFT JOIN institutions i ON p.institution_id = i.id
    WHERE j.id = ?
    LIMIT 1;
  `;

    const row = await db.getFirstAsync<any>(query, [id]);
    if (!row) return null;

    const deductions = await getDeductionsByJobId(db, row.id);
    const breakdown = calculateNetTakeHome(row.gross_salary, deductions);

    const monthlyGross = normalizeMonthlySalary(row.gross_salary, row.pay_schedule);
    let monthlyDeductions = 0;
    if (row.pay_schedule === 'semi_monthly') {
        for (const d of breakdown.itemized) {
            const cutoff = d.payCutoff || 'both';
            monthlyDeductions += cutoff === 'both' ? d.amount * 2 : d.amount;
        }
        monthlyDeductions = Math.round(monthlyDeductions * 100) / 100;
    } else {
        monthlyDeductions = normalizeMonthlySalary(breakdown.totalDeductions, row.pay_schedule);
    }
    const monthlyNet = Math.max(0, Math.round((monthlyGross - monthlyDeductions) * 100) / 100);

    let remainingBalance = 0;
    let totalPaid = 0;
    let paymentsCount = 0;
    let isFullyPaid = false;

    if (row.pay_schedule === 'one_time' || row.pay_schedule === 'multi_payment') {
        try {
            const slipStats = await db.getFirstAsync<{ total_gross: number; total_net: number; slip_count: number }>(
                `SELECT COALESCE(SUM(gross_amount), 0) as total_gross, COALESCE(SUM(net_amount), 0) as total_net, COUNT(*) as slip_count FROM pay_slips WHERE job_id = ?;`,
                [row.id]
            );
            totalPaid = slipStats?.total_net || 0;
            paymentsCount = slipStats?.slip_count || 0;
            remainingBalance = Math.max(0, Math.round((breakdown.netTakeHome - totalPaid) * 100) / 100);
            isFullyPaid =
                row.pay_schedule === 'multi_payment'
                    ? paymentsCount > 0 && remainingBalance <= 0.01
                    : paymentsCount > 0 && (remainingBalance <= 0.01 || (slipStats?.total_gross || 0) >= row.gross_salary - 0.01);
        } catch {
            // Ignore query failure if mock db doesn't define it
        }
    }

    return {
        ...row,
        deductions_count: deductions.length,
        total_deductions: breakdown.totalDeductions,
        net_take_home: breakdown.netTakeHome,
        monthly_gross: monthlyGross,
        monthly_deductions: monthlyDeductions,
        monthly_net: monthlyNet,
        remaining_balance: remainingBalance,
        total_paid: totalPaid,
        payments_count: paymentsCount,
        is_fully_paid: isFullyPaid
    };
}

/**
 * Retrieves all deductions for a job.
 */
export async function getDeductionsByJobId(db: SQLiteDatabase, jobId: string): Promise<JobDeductionRecord[]> {
    return await db.getAllAsync<JobDeductionRecord>(`SELECT * FROM job_deductions WHERE job_id = ? ORDER BY created_at ASC;`, [jobId]);
}

/**
 * Updates job metadata and optionally replaces its deductions.
 */
export async function updateJob(db: SQLiteDatabase, id: string, input: UpdateJobInput, deductions?: CreateDeductionInput[]): Promise<JobRecord> {
    const now = new Date().toISOString();

    await db.withTransactionAsync(async () => {
        const fields: string[] = [];
        const params: any[] = [];

        if (input.title !== undefined) {
            fields.push('title = ?');
            params.push(input.title.trim());
        }
        if (input.companyName !== undefined) {
            fields.push('company_name = ?');
            params.push(input.companyName.trim());
        }
        if (input.employmentType !== undefined) {
            fields.push('employment_type = ?');
            params.push(input.employmentType);
        }
        if (input.paySchedule !== undefined) {
            fields.push('pay_schedule = ?');
            params.push(input.paySchedule);
        }
        if (input.payDay1 !== undefined) {
            fields.push('pay_day_1 = ?');
            params.push(input.payDay1);
        }
        if (input.payDay2 !== undefined) {
            fields.push('pay_day_2 = ?');
            params.push(input.payDay2);
        }
        if (input.payoutDate !== undefined) {
            fields.push('payout_date = ?');
            params.push(input.payoutDate);
        }
        if (input.grossSalary !== undefined) {
            fields.push('gross_salary = ?');
            params.push(input.grossSalary);
        }
        if (input.salaryPeriod !== undefined) {
            fields.push('salary_period = ?');
            params.push(input.salaryPeriod);
        }
        if (input.targetPocketId !== undefined) {
            fields.push('target_pocket_id = ?');
            params.push(input.targetPocketId);
        }
        if (input.isVariableSalary !== undefined) {
            fields.push('is_variable_salary = ?');
            params.push(input.isVariableSalary ? 1 : 0);
        }
        if (input.status !== undefined) {
            fields.push('status = ?');
            params.push(input.status);
        }
        if (input.color !== undefined) {
            fields.push('color = ?');
            params.push(input.color);
        }
        if (input.notes !== undefined) {
            fields.push('notes = ?');
            params.push(input.notes?.trim() || '');
        }

        if (fields.length > 0) {
            fields.push('updated_at = ?');
            params.push(now);
            params.push(id);
            await db.runAsync(`UPDATE jobs SET ${fields.join(', ')} WHERE id = ?;`, params);
        }

        if (deductions !== undefined) {
            await db.runAsync(`DELETE FROM job_deductions WHERE job_id = ?;`, [id]);
            for (const d of deductions) {
                const deductionId = `ded_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
                await db.runAsync(
                    `INSERT INTO job_deductions (
            id, job_id, name, category, amount, is_percentage, percentage_rate, pay_cutoff, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
                    [
                        deductionId,
                        id,
                        d.name.trim(),
                        d.category,
                        d.amount,
                        d.isPercentage ? 1 : 0,
                        d.percentageRate ?? null,
                        d.payCutoff || 'both',
                        now,
                        now
                    ]
                );
            }
        }
    });

    const updated = await getJobById(db, id);
    if (!updated) {
        throw new Error(`Failed to retrieve updated job ${id}`);
    }
    return updated;
}

/**
 * Moves job to archived status.
 */
export async function archiveJob(db: SQLiteDatabase, id: string): Promise<void> {
    const now = new Date().toISOString();
    await db.runAsync(`UPDATE jobs SET status = ?, updated_at = ? WHERE id = ?;`, ['archived', now, id]);
}

/**
 * Restores an archived job to active status.
 */
export async function unarchiveJob(db: SQLiteDatabase, id: string): Promise<void> {
    const now = new Date().toISOString();
    await db.runAsync(`UPDATE jobs SET status = ?, updated_at = ? WHERE id = ?;`, ['active', now, id]);
}

/**
 * Permanently deletes a job, cascading deductions and historical pay slips.
 */
export async function deleteJob(db: SQLiteDatabase, id: string): Promise<void> {
    await db.withTransactionAsync(async () => {
        await db.runAsync(`DELETE FROM job_deductions WHERE job_id = ?;`, [id]);
        await db.runAsync(`DELETE FROM pay_slips WHERE job_id = ?;`, [id]);
        await db.runAsync(`DELETE FROM jobs WHERE id = ?;`, [id]);
    });
}

/**
 * Returns overall monthly income summaries across all active jobs.
 */
export async function getIncomeSummary(db: SQLiteDatabase): Promise<IncomeSummary> {
    const activeJobs = await getAllJobs(db, 'active');
    const archivedJobs = await getAllJobs(db, 'archived');

    let monthlyGross = 0;
    let monthlyDeductions = 0;
    let monthlyNetTakeHome = 0;

    const allDeductionsForCategorization: Array<{
        category: DeductionCategory;
        amount: number;
    }> = [];

    const now = new Date();
    const currentYearMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    let nearestPayday: IncomeSummary['nextPayday'] = undefined;
    let minDaysRemaining = Number.MAX_SAFE_INTEGER;

    for (const job of activeJobs) {
        const deductions = await getDeductionsByJobId(db, job.id);
        const breakdown = calculateNetTakeHome(job.gross_salary, deductions);

        let includeInMonthlyStats = true;
        if (job.pay_schedule === 'one_time') {
            includeInMonthlyStats = job.payout_date ? job.payout_date.startsWith(currentYearMonth) : true;
        } else if (job.pay_schedule === 'multi_payment') {
            includeInMonthlyStats = Boolean(job.payout_date && job.payout_date.startsWith(currentYearMonth));
        }

        if (includeInMonthlyStats) {
            const mGross = normalizeMonthlySalary(job.gross_salary, job.pay_schedule);
            let mDeductions = 0;

            for (const item of breakdown.itemized) {
                const normalizedItemAmount =
                    job.pay_schedule === 'semi_monthly'
                        ? (item.payCutoff || 'both') === 'both'
                            ? item.amount * 2
                            : item.amount
                        : normalizeMonthlySalary(item.amount, job.pay_schedule);

                mDeductions += normalizedItemAmount;
                allDeductionsForCategorization.push({
                    category: item.category,
                    amount: normalizedItemAmount
                });
            }

            mDeductions = Math.round(mDeductions * 100) / 100;
            const mNet = Math.max(0, Math.round((mGross - mDeductions) * 100) / 100);

            monthlyGross += mGross;
            monthlyDeductions += mDeductions;
            monthlyNetTakeHome += mNet;
        }

        if (job.pay_schedule === 'one_time') {
            const existingSlips = await getPaySlipsByJob(db, job.id);
            if (existingSlips.length > 0) {
                // Already paid out, do not flag as an upcoming payday
                continue;
            }
        } else if (job.pay_schedule === 'multi_payment') {
            if (!job.payout_date || job.is_fully_paid) {
                continue;
            }
        }

        const nextPayDate = getNextPayDate(job.pay_schedule, job.pay_day_1, job.pay_day_2, now, job.payout_date);
        if (!nextPayDate) continue;
        const diffTime = new Date(nextPayDate).getTime() - new Date(now.toISOString().split('T')[0]).getTime();
        const daysRemaining = Math.max(0, Math.ceil(diffTime / (1000 * 60 * 60 * 24)));

        let targetCutoff: DeductionCutoff = 'both';
        if (job.pay_schedule === 'semi_monthly') {
            const nextPayDayNum = parseInt(nextPayDate.split('-')[2], 10);
            const d1 = Math.min(job.pay_day_1, job.pay_day_2 || 30);
            const d2 = Math.max(job.pay_day_1, job.pay_day_2 || 30);
            const diff1 = Math.abs(nextPayDayNum - d1);
            const diff2 = Math.abs(nextPayDayNum - d2);
            targetCutoff = diff1 <= diff2 ? 'first_cutoff' : 'second_cutoff';
        }
        const upcomingBreakdown = calculateNetTakeHome(job.gross_salary, deductions, targetCutoff);

        if (daysRemaining < minDaysRemaining) {
            minDaysRemaining = daysRemaining;
            nearestPayday = {
                jobId: job.id,
                jobTitle: job.title,
                companyName: job.company_name,
                payDate: nextPayDate,
                netAmount:
                    job.pay_schedule === 'multi_payment' ? (job.remaining_balance ?? upcomingBreakdown.netTakeHome) : upcomingBreakdown.netTakeHome,
                pocketName: job.pocket_name || 'Account Pocket',
                institutionColor: job.institution_color,
                daysRemaining,
                isVariableSalary: Boolean(job.is_variable_salary)
            };
        }
    }

    const deductionBreakdown = categorizeDeductions(allDeductionsForCategorization);

    return {
        activeJobsCount: activeJobs.length,
        archivedJobsCount: archivedJobs.length,
        monthlyGross: Math.round(monthlyGross * 100) / 100,
        monthlyDeductions: Math.round(monthlyDeductions * 100) / 100,
        monthlyNetTakeHome: Math.round(monthlyNetTakeHome * 100) / 100,
        deductionBreakdown,
        nextPayday: nearestPayday
    };
}

/**
 * Retrieves pay slips for a specific job.
 */
export async function getPaySlipsByJob(db: SQLiteDatabase, jobId: string): Promise<PaySlipRecord[]> {
    const query = `
    SELECT 
      ps.*,
      j.title as job_title,
      j.company_name,
      p.name as pocket_name,
      i.name as institution_name,
      i.color as institution_color,
      i.code as institution_code
    FROM pay_slips ps
    LEFT JOIN jobs j ON ps.job_id = j.id
    LEFT JOIN account_pockets p ON ps.pocket_id = p.id
    LEFT JOIN institutions i ON p.institution_id = i.id
    WHERE ps.job_id = ?
    ORDER BY ps.pay_date DESC, ps.created_at DESC;
  `;
    return await db.getAllAsync<PaySlipRecord>(query, [jobId]);
}

interface ExecutePaydayOptions {
    pocketId?: string;
    customNotes?: string;
    basicPay?: number;
    overtimePay?: number;
    holidayPay?: number;
    allowances?: number;
    undertimeDeduction?: number;
    absenceDeduction?: number;
    grossAmount?: number;
    totalDeductions?: number;
    netAmount?: number;
    deductionsSnapshot?: DeductionSnapshotItem[];
    earningsSnapshot?: EarningsSnapshotItem[];
    closeJob?: boolean;
}

/**
 * Internal helper to record an income transaction, update target pocket balance,
 * insert an itemized pay slip with attendance metrics, and queue an in-app notification.
 */
async function executePaydayDeposit(db: SQLiteDatabase, job: JobRecord, payDate: string, options?: ExecutePaydayOptions): Promise<PaySlipRecord> {
    const targetPocketId = options?.pocketId || job.target_pocket_id;

    let targetCutoff: DeductionCutoff = 'both';
    if (job.pay_schedule === 'semi_monthly') {
        const payDayNum = parseInt(payDate.split('-')[2], 10);
        const d1 = Math.min(job.pay_day_1, job.pay_day_2 || 30);
        const d2 = Math.max(job.pay_day_1, job.pay_day_2 || 30);
        const diff1 = Math.abs(payDayNum - d1);
        const diff2 = Math.abs(payDayNum - d2);
        targetCutoff = diff1 <= diff2 ? 'first_cutoff' : 'second_cutoff';
    }

    const isMultiPaymentQuick = job.pay_schedule === 'multi_payment' && options?.grossAmount === undefined && options?.netAmount !== undefined;

    let defaultGross = job.gross_salary;
    if (isMultiPaymentQuick) {
        defaultGross = Math.max(0, options!.netAmount!);
    } else if (job.salary_period === 'monthly' && job.pay_schedule === 'semi_monthly') {
        defaultGross = Math.round((job.gross_salary / 2) * 100) / 100;
    }

    const earningsResult = calculateAdjustedEarnings(defaultGross, {
        basicPay: options?.basicPay,
        overtimePay: options?.overtimePay,
        holidayPay: options?.holidayPay,
        allowances: options?.allowances,
        undertimeDeduction: options?.undertimeDeduction,
        absenceDeduction: options?.absenceDeduction
    });

    const finalGross = options?.grossAmount !== undefined ? options.grossAmount : earningsResult.grossEarnings;

    let finalDeductionsTotal = 0;
    let finalDeductionsSnapshot: DeductionSnapshotItem[];

    if (isMultiPaymentQuick) {
        finalDeductionsTotal = 0;
        finalDeductionsSnapshot = [];
    } else if (options?.deductionsSnapshot) {
        finalDeductionsSnapshot = options.deductionsSnapshot;
        finalDeductionsTotal =
            options.totalDeductions !== undefined
                ? options.totalDeductions
                : Math.round(options.deductionsSnapshot.reduce((sum, d) => sum + (d.amount || 0), 0) * 100) / 100;
    } else {
        const jobDeductions = await getDeductionsByJobId(db, job.id);
        const breakdown = calculateNetTakeHome(finalGross, jobDeductions, targetCutoff);
        finalDeductionsTotal = breakdown.totalDeductions;
        finalDeductionsSnapshot = breakdown.itemized;
    }

    const finalNet =
        options?.netAmount !== undefined ? Math.max(0, options.netAmount) : Math.max(0, Math.round((finalGross - finalDeductionsTotal) * 100) / 100);

    const pocket = await db.getFirstAsync<{ id: string; current_balance: number; name?: string }>(
        `SELECT id, current_balance, name FROM account_pockets WHERE id = ?;`,
        [targetPocketId]
    );
    if (!pocket) {
        throw new Error(`Target account pocket '${targetPocketId}' not found for job '${job.title}'`);
    }

    const txId = `tx_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const paySlipId = `ps_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const notifId = `notif_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`;
    const now = new Date().toISOString();
    const newBalance = Math.round((pocket.current_balance + finalNet) * 100) / 100;
    const deductionsSnapshotJson = JSON.stringify(finalDeductionsSnapshot);
    const earningsSnapshotJson = options?.earningsSnapshot ? JSON.stringify(options.earningsSnapshot) : JSON.stringify(earningsResult.itemized);

    await db.withTransactionAsync(async () => {
        // 1. Insert income transaction
        await db.runAsync(
            `INSERT INTO transactions (
        id, title, pocket_id, to_pocket_id, type, amount, category, date, notes, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
            [
                txId,
                `Salary: ${job.title} (${job.company_name})`,
                targetPocketId,
                null,
                'income',
                finalNet,
                'Salary',
                payDate,
                options?.customNotes || `Salary deposit for ${job.title}`,
                now,
                now
            ]
        );

        // 2. Update target pocket balance
        await db.runAsync(`UPDATE account_pockets SET current_balance = ?, updated_at = ? WHERE id = ?;`, [newBalance, now, targetPocketId]);

        // 3. Insert pay slip record
        await db.runAsync(
            `INSERT INTO pay_slips (
        id, job_id, pocket_id, transaction_id, pay_date, gross_amount,
        total_deductions, net_amount, deductions_snapshot, basic_pay,
        overtime_pay, holiday_pay, allowances, undertime_deduction,
        absence_deduction, earnings_snapshot, status, notes, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?);`,
            [
                paySlipId,
                job.id,
                targetPocketId,
                txId,
                payDate,
                finalGross,
                finalDeductionsTotal,
                finalNet,
                deductionsSnapshotJson,
                earningsResult.basicPay,
                earningsResult.overtimePay,
                earningsResult.holidayPay,
                earningsResult.allowances,
                earningsResult.undertimeDeduction,
                earningsResult.absenceDeduction,
                earningsSnapshotJson,
                'paid',
                options?.customNotes || 'Payday deposit',
                now,
                now
            ]
        );

        // 4. For one_time and multi_payment jobs: auto-archive and close once cumulative payments meet or exceed agreed total
        if (job.pay_schedule === 'one_time' || job.pay_schedule === 'multi_payment') {
            let totalGross = finalGross;
            let totalNet = finalNet;
            try {
                const stats = await db.getFirstAsync<{ total_gross: number; total_net: number }>(
                    `SELECT COALESCE(SUM(gross_amount), 0) as total_gross, COALESCE(SUM(net_amount), 0) as total_net FROM pay_slips WHERE job_id = ?;`,
                    [job.id]
                );
                if (stats) {
                    totalGross = stats.total_gross || finalGross;
                    totalNet = stats.total_net || finalNet;
                }
            } catch {
                // If query is not supported in mock environment, fallback to final amounts
            }

            let expectedNet = Math.max(0, job.gross_salary - finalDeductionsTotal);
            if (job.pay_schedule === 'multi_payment') {
                const jobDeductions = await getDeductionsByJobId(db, job.id);
                expectedNet = calculateNetTakeHome(job.gross_salary, jobDeductions).netTakeHome;
            }

            const remainingGross = Math.max(0, job.gross_salary - totalGross);
            const remainingNet = Math.max(0, expectedNet - totalNet);

            const shouldArchive =
                job.pay_schedule === 'multi_payment'
                    ? remainingNet <= 0.01 || Boolean(options?.closeJob)
                    : remainingGross <= 0.01 || remainingNet <= 0.01 || totalGross >= job.gross_salary - 0.01 || Boolean(options?.closeJob);

            if (shouldArchive) {
                await db.runAsync(`UPDATE jobs SET status = ?, updated_at = ? WHERE id = ?;`, ['archived', now, job.id]);
            }
        }

        // 5. Queue in-app notification
        const formattedNet = finalNet.toLocaleString('en-US', {
            minimumFractionDigits: 2,
            maximumFractionDigits: 2
        });
        const pocketName = pocket.name || 'Account Pocket';
        await db.runAsync(
            `INSERT INTO app_notifications (
        id, type, title, body, data, is_read, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?);`,
            [
                notifId,
                'salary_deposit',
                `Payday Deposited: ${job.company_name}`,
                `Net salary of ₱${formattedNet} for ${job.title} has been deposited to ${pocketName}.`,
                JSON.stringify({ jobId: job.id, payDate, amount: finalNet, pocketId: targetPocketId }),
                0,
                now
            ]
        );
    });

    const createdSlip = await db.getFirstAsync<PaySlipRecord>(`SELECT * FROM pay_slips WHERE id = ?;`, [paySlipId]);
    if (!createdSlip) {
        throw new Error(`Failed to retrieve newly created pay slip ${paySlipId}`);
    }

    try {
        await sendSalaryDepositNotification({
            jobId: job.id,
            jobTitle: job.title,
            companyName: job.company_name,
            netAmount: finalNet,
            pocketName: pocket.name || 'Account Pocket',
            payDate
        });
    } catch (notifErr) {
        console.warn('Could not send salary deposit device notification:', notifErr);
    }

    return createdSlip;
}

/**
 * Automated cron/dashboard runner: detects due pay dates for all active jobs
 * on or before referenceDate and records transactions and pay slips if not already processed.
 * For jobs with variable salary (is_variable_salary = 1), skips auto-crediting and creates a prompt notification instead.
 */
export async function processDuePaydays(
    db: SQLiteDatabase,
    referenceDate: Date = new Date()
): Promise<{ processedCount: number; totalCredited: number }> {
    const activeJobs = await getAllJobs(db, 'active');
    let processedCount = 0;
    let totalCredited = 0;

    const refYear = referenceDate.getFullYear();
    const refMonth = referenceDate.getMonth();
    const pad = (n: number) => String(n).padStart(2, '0');
    const refDateStr = `${refYear}-${pad(refMonth + 1)}-${pad(referenceDate.getDate())}`;

    for (const job of activeJobs) {
        if (job.pay_schedule === 'multi_payment') {
            continue;
        }
        const candidatePayDates: string[] = [];

        if (job.pay_schedule === 'monthly') {
            const clampedDay = clampDayToMonth(refYear, refMonth, job.pay_day_1);
            candidatePayDates.push(`${refYear}-${pad(refMonth + 1)}-${pad(clampedDay)}`);
        } else if (job.pay_schedule === 'semi_monthly') {
            const d1 = Math.min(job.pay_day_1, job.pay_day_2 || 30);
            const d2 = Math.max(job.pay_day_1, job.pay_day_2 || 30);
            const clamped1 = clampDayToMonth(refYear, refMonth, d1);
            const clamped2 = clampDayToMonth(refYear, refMonth, d2);
            candidatePayDates.push(`${refYear}-${pad(refMonth + 1)}-${pad(clamped1)}`);
            candidatePayDates.push(`${refYear}-${pad(refMonth + 1)}-${pad(clamped2)}`);
        } else if (job.pay_schedule === 'weekly' || job.pay_schedule === 'biweekly') {
            const interval = job.pay_schedule === 'weekly' ? 7 : 14;
            const startDay = clampDayToMonth(refYear, refMonth, job.pay_day_1);
            const cur = new Date(refYear, refMonth, startDay);
            while (cur.getDate() > interval) {
                cur.setDate(cur.getDate() - interval);
            }
            while (cur.getMonth() === refMonth) {
                candidatePayDates.push(`${refYear}-${pad(refMonth + 1)}-${pad(cur.getDate())}`);
                cur.setDate(cur.getDate() + interval);
            }
        } else if (job.pay_schedule === 'one_time') {
            let existingSlips: { id: string; gross_amount: number; net_amount: number }[] = [];
            try {
                const slips = await db.getAllAsync<{ id: string; gross_amount: number; net_amount: number }>(
                    `SELECT id, gross_amount, net_amount FROM pay_slips WHERE job_id = ?;`,
                    [job.id]
                );
                if (slips) existingSlips = slips;
            } catch {
                existingSlips = [];
            }
            if (existingSlips.length > 0) {
                // Already paid out (e.g. deposited early or previously settled). Auto-archive and skip.
                await db.runAsync(`UPDATE jobs SET status = ?, updated_at = ? WHERE id = ?;`, ['archived', new Date().toISOString(), job.id]);
                continue;
            }
            if (job.payout_date) {
                candidatePayDates.push(job.payout_date);
            }
        }

        for (const payDate of candidatePayDates) {
            if (payDate <= refDateStr) {
                let alreadyPaid =
                    job.pay_schedule === 'one_time'
                        ? await db.getFirstAsync<{ id: string }>(`SELECT id FROM pay_slips WHERE job_id = ?;`, [job.id])
                        : null;
                if (!alreadyPaid) {
                    alreadyPaid = await db.getFirstAsync<{ id: string }>(`SELECT id FROM pay_slips WHERE job_id = ? AND pay_date = ?;`, [
                        job.id,
                        payDate
                    ]);
                }
                if (alreadyPaid) {
                    if (job.pay_schedule === 'one_time') {
                        await db.runAsync(`UPDATE jobs SET status = ?, updated_at = ? WHERE id = ?;`, ['archived', new Date().toISOString(), job.id]);
                    }
                    continue;
                }
                if (job.is_variable_salary === 1) {
                    // For variable salary jobs, skip auto-depositing an assumed amount; notify the user to confirm/record
                    const notifId = `notif_due_${job.id}_${payDate}`;
                    const existingNotif = await db.getFirstAsync<{ id: string }>(`SELECT id FROM app_notifications WHERE id = ?;`, [notifId]);
                    if (!existingNotif) {
                        await db.runAsync(
                            `INSERT INTO app_notifications (
                                id, type, title, body, data, is_read, created_at
                            ) VALUES (?, ?, ?, ?, ?, ?, ?);`,
                            [
                                notifId,
                                'salary_due',
                                `Payday Due: Confirm Salary for ${job.company_name}`,
                                `Your paycheck for ${job.title} is ready. Record your actual earnings and attendance adjustments.`,
                                JSON.stringify({ jobId: job.id, payDate, pocketId: job.target_pocket_id }),
                                0,
                                new Date().toISOString()
                            ]
                        );
                        try {
                            await sendSalaryDueNotification({
                                jobId: job.id,
                                jobTitle: job.title,
                                companyName: job.company_name,
                                payDate,
                                pocketId: job.target_pocket_id
                            });
                        } catch (notifErr) {
                            console.warn('Could not send variable salary due device notification:', notifErr);
                        }
                    }
                } else {
                    const slip = await executePaydayDeposit(db, job, payDate);
                    processedCount++;
                    totalCredited += slip.net_amount;
                }
            }
        }
    }

    return {
        processedCount,
        totalCredited: Math.round(totalCredited * 100) / 100
    };
}

/**
 * Manually records and deposits a paycheck for a specific job on a specified date.
 * Accepts either a simple job ID string (legacy) or full RecordPaydayInput with attendance and net adjustments.
 */
export async function recordPaydayManual(
    db: SQLiteDatabase,
    inputOrJobId: RecordPaydayInput | string,
    legacyPayDate?: string,
    legacyNotes?: string
): Promise<PaySlipRecord> {
    const isLegacy = typeof inputOrJobId === 'string';
    const jobId = isLegacy ? inputOrJobId : inputOrJobId.jobId;
    const payDate = isLegacy ? legacyPayDate! : inputOrJobId.payDate;
    const notes = isLegacy ? legacyNotes : inputOrJobId.notes;

    const job = await getJobById(db, jobId);
    if (!job) {
        throw new Error(`Job '${jobId}' not found.`);
    }

    if (job.pay_schedule !== 'multi_payment') {
        const existing = await db.getFirstAsync<PaySlipRecord>(`SELECT * FROM pay_slips WHERE job_id = ? AND pay_date = ?;`, [jobId, payDate]);
        if (existing) {
            throw new Error(`A pay slip has already been recorded for ${job.title} on ${payDate}.`);
        }
    }

    if (isLegacy) {
        return await executePaydayDeposit(db, job, payDate, {
            customNotes: notes || 'Manual payday recording'
        });
    }

    return await executePaydayDeposit(db, job, payDate, {
        pocketId: inputOrJobId.pocketId,
        customNotes: notes || 'Manual payday recording',
        basicPay: inputOrJobId.basicPay,
        overtimePay: inputOrJobId.overtimePay,
        holidayPay: inputOrJobId.holidayPay,
        allowances: inputOrJobId.allowances,
        undertimeDeduction: inputOrJobId.undertimeDeduction,
        absenceDeduction: inputOrJobId.absenceDeduction,
        grossAmount: inputOrJobId.grossAmount,
        totalDeductions: inputOrJobId.totalDeductions,
        netAmount: inputOrJobId.netAmount,
        deductionsSnapshot: inputOrJobId.deductionsSnapshot,
        earningsSnapshot: inputOrJobId.earningsSnapshot,
        closeJob: inputOrJobId.closeJob
    });
}
