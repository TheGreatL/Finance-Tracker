import { describe, it, expect, vi } from 'vitest';
import {
    calculateNetTakeHome,
    calculateAdjustedEarnings,
    normalizeMonthlySalary,
    categorizeDeductions,
    clampDayToMonth,
    getNextPayDate,
    getSemiMonthlyCutoffForDate,
    createJob,
    getAllJobs,
    getJobById,
    updateJob,
    archiveJob,
    unarchiveJob,
    deleteJob,
    getIncomeSummary,
    recordPaydayManual,
    processDuePaydays,
    reconcileOneTimeJobs,
    getJobPaymentSummary
} from '../src/services/salaryService';
import type { CreateJobInput, CreateDeductionInput } from '../src/types/database';

describe('salaryService calculation engine', () => {
    describe('calculateNetTakeHome', () => {
        it('correctly calculates net pay with fixed deductions', () => {
            const gross = 50000;
            const deductions: CreateDeductionInput[] = [
                { name: 'Income Tax', category: 'tax', amount: 4500 },
                { name: 'SSS', category: 'statutory', amount: 1125 },
                { name: 'PhilHealth', category: 'statutory', amount: 1250 },
                { name: 'Pag-IBIG', category: 'statutory', amount: 200 }
            ];

            const res = calculateNetTakeHome(gross, deductions);
            expect(res.totalDeductions).toBe(7075);
            expect(res.netTakeHome).toBe(42925);
        });

        it('handles percentage-based deductions relative to gross pay', () => {
            const gross = 60000;
            const deductions: CreateDeductionInput[] = [
                { name: 'Tax', category: 'tax', amount: 0, isPercentage: true, percentageRate: 10 }, // 6,000
                { name: 'Retirement', category: 'workplace', amount: 0, isPercentage: true, percentageRate: 5 }, // 3,000
                { name: 'Fixed Health Fee', category: 'workplace', amount: 1000 }
            ];

            const res = calculateNetTakeHome(gross, deductions);
            expect(res.totalDeductions).toBe(10000);
            expect(res.netTakeHome).toBe(50000);
            expect(res.itemized[0].amount).toBe(6000);
            expect(res.itemized[1].amount).toBe(3000);
            expect(res.itemized[2].amount).toBe(1000);
        });

        it('clamps net take-home to 0 if total deductions exceed gross', () => {
            const gross = 5000;
            const deductions: CreateDeductionInput[] = [{ name: 'Heavy Loan', category: 'workplace', amount: 6000 }];

            const res = calculateNetTakeHome(gross, deductions);
            expect(res.totalDeductions).toBe(6000);
            expect(res.netTakeHome).toBe(0);
        });

        it('filters deductions based on targetCutoff for semi-monthly paydays', () => {
            const gross = 25000;
            const deductions: CreateDeductionInput[] = [
                { name: 'Income Tax', category: 'tax', amount: 2000, payCutoff: 'both' },
                { name: 'SSS', category: 'statutory', amount: 1125, payCutoff: 'first_cutoff' },
                { name: 'PhilHealth', category: 'statutory', amount: 625, payCutoff: 'first_cutoff' },
                { name: 'Pag-IBIG', category: 'statutory', amount: 200, payCutoff: 'second_cutoff' }
            ];

            // 1st cut-off should deduct Tax (2000) + SSS (1125) + PhilHealth (625) = 3750
            const cut1 = calculateNetTakeHome(gross, deductions, 'first_cutoff');
            expect(cut1.totalDeductions).toBe(3750);
            expect(cut1.netTakeHome).toBe(21250);
            expect(cut1.itemized.map((d) => d.name)).toEqual(['Income Tax', 'SSS', 'PhilHealth']);

            // 2nd cut-off should deduct Tax (2000) + Pag-IBIG (200) = 2200
            const cut2 = calculateNetTakeHome(gross, deductions, 'second_cutoff');
            expect(cut2.totalDeductions).toBe(2200);
            expect(cut2.netTakeHome).toBe(22800);
            expect(cut2.itemized.map((d) => d.name)).toEqual(['Income Tax', 'Pag-IBIG']);
        });
    });

    describe('normalizeMonthlySalary', () => {
        it('normalizes monthly salary correctly', () => {
            expect(normalizeMonthlySalary(60000, 'monthly')).toBe(60000);
        });

        it('normalizes semi-monthly salary (twice a month)', () => {
            expect(normalizeMonthlySalary(30000, 'semi_monthly')).toBe(60000);
        });

        it('normalizes biweekly salary (26 pay periods / 12)', () => {
            const perPaycheck = 25000;
            const expected = Math.round(((25000 * 26) / 12) * 100) / 100;
            expect(normalizeMonthlySalary(perPaycheck, 'biweekly')).toBe(expected);
        });

        it('normalizes weekly salary (52 pay periods / 12)', () => {
            const perWeek = 10000;
            const expected = Math.round(((10000 * 52) / 12) * 100) / 100;
            expect(normalizeMonthlySalary(perWeek, 'weekly')).toBe(expected);
        });

        it('normalizes one_time payment to exact amount without recurring multiplier', () => {
            expect(normalizeMonthlySalary(45000, 'one_time')).toBe(45000);
        });
    });

    describe('categorizeDeductions', () => {
        it('aggregates deductions by category', () => {
            const deductions: CreateDeductionInput[] = [
                { name: 'Withholding Tax', category: 'tax', amount: 5000 },
                { name: 'SSS', category: 'statutory', amount: 1125 },
                { name: 'PhilHealth', category: 'statutory', amount: 1250 },
                { name: 'Pag-IBIG', category: 'statutory', amount: 200 },
                { name: 'HMO Dependent', category: 'workplace', amount: 1500 },
                { name: 'Charity', category: 'other', amount: 300 }
            ];

            const categorized = categorizeDeductions(deductions);
            expect(categorized.tax).toBe(5000);
            expect(categorized.statutory).toBe(2575);
            expect(categorized.workplace).toBe(1500);
            expect(categorized.other).toBe(300);
            expect(categorized.total).toBe(9375);
        });
    });

    describe('clampDayToMonth', () => {
        it('clamps 31st to 28th for non-leap February (e.g. 2026)', () => {
            expect(clampDayToMonth(2026, 1, 31)).toBe(28); // Month index 1 = February
        });

        it('clamps 31st to 29th for leap February (e.g. 2024)', () => {
            expect(clampDayToMonth(2024, 1, 31)).toBe(29);
        });

        it('clamps 31st to 30th for 30-day months like April and September', () => {
            expect(clampDayToMonth(2026, 3, 31)).toBe(30); // Month 3 = April
            expect(clampDayToMonth(2026, 8, 31)).toBe(30); // Month 8 = September
        });

        it('preserves valid day within month', () => {
            expect(clampDayToMonth(2026, 0, 15)).toBe(15);
            expect(clampDayToMonth(2026, 0, 31)).toBe(31); // Month 0 = January
        });
    });

    describe('getNextPayDate', () => {
        it('calculates next monthly payday in same month when before pay day', () => {
            const from = new Date(2026, 9, 10); // Oct 10, 2026
            const nextDate = getNextPayDate('monthly', 30, null, from);
            expect(nextDate).toBe('2026-10-30');
        });

        it('rolls over to next month if past pay day', () => {
            const from = new Date(2026, 9, 31); // Oct 31, 2026
            const nextDate = getNextPayDate('monthly', 15, null, from);
            expect(nextDate).toBe('2026-11-15');
        });

        it('handles semi-monthly schedule with 15th and 30th', () => {
            // If today is Oct 10, next is Oct 15
            const from1 = new Date(2026, 9, 10);
            expect(getNextPayDate('semi_monthly', 15, 30, from1)).toBe('2026-10-15');

            // If today is Oct 16, next is Oct 30
            const from2 = new Date(2026, 9, 16);
            expect(getNextPayDate('semi_monthly', 15, 30, from2)).toBe('2026-10-30');

            // If today is Oct 31, next is Nov 15
            const from3 = new Date(2026, 9, 31);
            expect(getNextPayDate('semi_monthly', 15, 30, from3)).toBe('2026-11-15');
        });

        it('clamps to February 28 when pay day is 30/31', () => {
            const from = new Date(2026, 1, 16); // Feb 16, 2026
            const nextDate = getNextPayDate('semi_monthly', 15, 30, from);
            expect(nextDate).toBe('2026-02-28');
        });

        it('returns explicit payoutDate for one_time payment schedule', () => {
            const from = new Date(2026, 9, 1);
            expect(getNextPayDate('one_time', 15, null, from, '2026-11-20')).toBe('2026-11-20');
        });
    });
});

describe('salaryService database CRUD', () => {
    it('createJob inserts job and relational deductions in transaction', async () => {
        const executed: { sql: string; params: any[] }[] = [];
        const mockDb: any = {
            withTransactionAsync: vi.fn(async (cb: () => Promise<void>) => {
                await cb();
            }),
            runAsync: vi.fn(async (sql: string, params: any[]) => {
                executed.push({ sql, params });
                return { changes: 1 };
            }),
            getFirstAsync: vi.fn(async (sql: string, params: any[]) => {
                if (sql.includes('FROM jobs')) {
                    return {
                        id: params[0],
                        title: 'Senior Software Engineer',
                        company_name: 'Acme Corp',
                        employment_type: 'full_time',
                        pay_schedule: 'semi_monthly',
                        pay_day_1: 15,
                        pay_day_2: 30,
                        gross_salary: 65000,
                        salary_period: 'per_paycheck',
                        target_pocket_id: 'pocket_maya_savings',
                        status: 'active',
                        color: '#00D665',
                        notes: 'Primary full-time job',
                        created_at: new Date().toISOString(),
                        updated_at: new Date().toISOString()
                    };
                }
                return null;
            }),
            getAllAsync: vi.fn(async (sql: string, params: any[]) => {
                if (sql.includes('FROM job_deductions')) {
                    return [
                        { id: 'ded_1', job_id: params[0], name: 'Income Tax', category: 'tax', amount: 7500 },
                        { id: 'ded_2', job_id: params[0], name: 'SSS', category: 'statutory', amount: 1125 },
                        { id: 'ded_3', job_id: params[0], name: 'PhilHealth', category: 'statutory', amount: 1250 }
                    ];
                }
                return [];
            })
        };

        const jobInput: CreateJobInput = {
            title: 'Senior Software Engineer',
            companyName: 'Acme Corp',
            employmentType: 'full_time',
            paySchedule: 'semi_monthly',
            payDay1: 15,
            payDay2: 30,
            grossSalary: 65000,
            salaryPeriod: 'per_paycheck',
            targetPocketId: 'pocket_maya_savings',
            color: '#00D665',
            notes: 'Primary full-time job'
        };

        const deductions: CreateDeductionInput[] = [
            { name: 'Income Tax', category: 'tax', amount: 7500 },
            { name: 'SSS', category: 'statutory', amount: 1125 },
            { name: 'PhilHealth', category: 'statutory', amount: 1250 }
        ];

        const job = await createJob(mockDb, jobInput, deductions);
        expect(job.title).toBe('Senior Software Engineer');
        expect(job.company_name).toBe('Acme Corp');
        expect(job.status).toBe('active');

        // Should insert job
        const jobInsert = executed.find((e) => e.sql.includes('INSERT INTO jobs'));
        expect(jobInsert).toBeDefined();
        expect(jobInsert?.params).toContain('Senior Software Engineer');

        // Should insert 3 deductions with pay_cutoff
        const deductionInserts = executed.filter((e) => e.sql.includes('INSERT INTO job_deductions'));
        expect(deductionInserts.length).toBe(3);
        expect(deductionInserts[0]?.params).toContain('both');
    });

    it('createJob persists isVariableSalary when specified', async () => {
        const executed: { sql: string; params: any[] }[] = [];
        const mockDb: any = {
            withTransactionAsync: vi.fn(async (cb: () => Promise<void>) => {
                await cb();
            }),
            runAsync: vi.fn(async (sql: string, params: any[]) => {
                executed.push({ sql, params });
                return { changes: 1 };
            }),
            getFirstAsync: vi.fn(async () => ({
                id: 'job_var_test',
                title: 'Sales Agent',
                company_name: 'Metro Retail',
                employment_type: 'part_time',
                pay_schedule: 'semi_monthly',
                pay_day_1: 15,
                gross_salary: 18000,
                salary_period: 'per_paycheck',
                target_pocket_id: 'pock_1',
                is_variable_salary: 1,
                status: 'active',
                created_at: '2026-01-01',
                updated_at: '2026-01-01'
            })),
            getAllAsync: vi.fn(async () => [])
        };

        await createJob(mockDb, {
            title: 'Sales Agent',
            companyName: 'Metro Retail',
            employmentType: 'part_time',
            paySchedule: 'semi_monthly',
            payDay1: 15,
            grossSalary: 18000,
            targetPocketId: 'pock_1',
            isVariableSalary: true
        });

        const insert = executed.find((e) => e.sql.includes('INSERT INTO jobs'));
        expect(insert).toBeDefined();
        expect(insert?.params).toContain(1);
    });

    it('archiveJob and unarchiveJob update job status', async () => {
        const executed: { sql: string; params: any[] }[] = [];
        const mockDb: any = {
            runAsync: vi.fn(async (sql: string, params: any[]) => {
                executed.push({ sql, params });
                return { changes: 1 };
            })
        };

        await archiveJob(mockDb, 'job_123');
        expect(executed[0].sql).toContain('UPDATE jobs SET status = ?, updated_at = ? WHERE id = ?');
        expect(executed[0].params[0]).toBe('archived');
        expect(executed[0].params[2]).toBe('job_123');

        await unarchiveJob(mockDb, 'job_123');
        expect(executed[1].params[0]).toBe('active');
    });

    it('deleteJob deletes job and cascades deductions', async () => {
        const executed: { sql: string; params: any[] }[] = [];
        const mockDb: any = {
            withTransactionAsync: vi.fn(async (cb: () => Promise<void>) => {
                await cb();
            }),
            runAsync: vi.fn(async (sql: string, params: any[]) => {
                executed.push({ sql, params });
                return { changes: 1 };
            })
        };

        await deleteJob(mockDb, 'job_123');
        const del = executed.find((e) => e.sql.includes('DELETE FROM jobs WHERE id = ?'));
        expect(del).toBeDefined();
        expect(del?.params[0]).toBe('job_123');
    });

    it('getAllJobs and getJobById fetch jobs with computed deductions and net pay', async () => {
        const mockDb: any = {
            getAllAsync: vi.fn(async (sql: string) => {
                if (sql.includes('FROM jobs')) {
                    return [
                        {
                            id: 'job_1',
                            title: 'Frontend Lead',
                            company_name: 'Tech Inc',
                            employment_type: 'full_time',
                            pay_schedule: 'semi_monthly',
                            pay_day_1: 15,
                            pay_day_2: 30,
                            gross_salary: 80000,
                            salary_period: 'per_paycheck',
                            target_pocket_id: 'pock_1',
                            status: 'active',
                            created_at: '2026-01-01',
                            updated_at: '2026-01-01',
                            pocket_name: 'Main Wallet'
                        }
                    ];
                }
                if (sql.includes('FROM job_deductions')) {
                    return [{ id: 'd1', job_id: 'job_1', name: 'Tax', category: 'tax', amount: 10000 }];
                }
                return [];
            }),
            getFirstAsync: vi.fn(async (sql: string) => {
                if (sql.includes('FROM jobs')) {
                    return {
                        id: 'job_1',
                        title: 'Frontend Lead',
                        company_name: 'Tech Inc',
                        employment_type: 'full_time',
                        pay_schedule: 'semi_monthly',
                        pay_day_1: 15,
                        pay_day_2: 30,
                        gross_salary: 80000,
                        salary_period: 'per_paycheck',
                        target_pocket_id: 'pock_1',
                        status: 'active',
                        created_at: '2026-01-01',
                        updated_at: '2026-01-01',
                        pocket_name: 'Main Wallet'
                    };
                }
                return null;
            })
        };

        const jobs = await getAllJobs(mockDb, 'active');
        expect(jobs.length).toBe(1);
        expect(jobs[0].total_deductions).toBe(10000);
        expect(jobs[0].net_take_home).toBe(70000);
        expect(jobs[0].monthly_gross).toBe(160000); // 80,000 * 2 for semi-monthly

        const singleJob = await getJobById(mockDb, 'job_1');
        expect(singleJob).toBeDefined();
        expect(singleJob?.title).toBe('Frontend Lead');
    });

    it('updateJob modifies fields and replaces deductions', async () => {
        const executed: { sql: string; params: any[] }[] = [];
        const mockDb: any = {
            withTransactionAsync: vi.fn(async (cb: () => Promise<void>) => {
                await cb();
            }),
            runAsync: vi.fn(async (sql: string, params: any[]) => {
                executed.push({ sql, params });
                return { changes: 1 };
            }),
            getFirstAsync: vi.fn(async () => ({
                id: 'job_1',
                title: 'Staff Architect',
                company_name: 'Tech Inc',
                employment_type: 'full_time',
                pay_schedule: 'monthly',
                pay_day_1: 30,
                gross_salary: 120000,
                salary_period: 'per_paycheck',
                target_pocket_id: 'pock_1',
                status: 'active',
                created_at: '2026-01-01',
                updated_at: '2026-01-01'
            })),
            getAllAsync: vi.fn(async () => [])
        };

        const updated = await updateJob(mockDb, 'job_1', { title: 'Staff Architect', grossSalary: 120000 }, [
            { name: 'Tax', category: 'tax', amount: 15000 }
        ]);

        expect(updated.title).toBe('Staff Architect');
        const updateSql = executed.find((e) => e.sql.includes('UPDATE jobs SET'));
        expect(updateSql).toBeDefined();
        expect(updateSql?.params).toContain('Staff Architect');

        const deleteOldDeds = executed.find((e) => e.sql.includes('DELETE FROM job_deductions'));
        expect(deleteOldDeds).toBeDefined();
    });

    it('getIncomeSummary aggregates all active jobs into monthly gross and net', async () => {
        const mockDb: any = {
            getAllAsync: vi.fn(async (sql: string, params: any[]) => {
                if (sql.includes('FROM jobs')) {
                    if (params && params[0] === 'active') {
                        return [
                            {
                                id: 'job_1',
                                title: 'Engineer',
                                company_name: 'Acme',
                                employment_type: 'full_time',
                                pay_schedule: 'semi_monthly',
                                pay_day_1: 15,
                                pay_day_2: 30,
                                gross_salary: 50000,
                                salary_period: 'per_paycheck',
                                target_pocket_id: 'pock_1',
                                status: 'active',
                                created_at: '2026-01-01',
                                updated_at: '2026-01-01',
                                pocket_name: 'Maya Wallet',
                                institution_color: '#00D665'
                            }
                        ];
                    }
                    return [];
                }
                if (sql.includes('FROM job_deductions')) {
                    return [
                        { id: 'd1', job_id: 'job_1', name: 'Withholding Tax', category: 'tax', amount: 5000 },
                        { id: 'd2', job_id: 'job_1', name: 'SSS', category: 'statutory', amount: 1000 }
                    ];
                }
                return [];
            })
        };

        const summary = await getIncomeSummary(mockDb);
        expect(summary.activeJobsCount).toBe(1);
        expect(summary.monthlyGross).toBe(100000); // 50,000 * 2
        expect(summary.monthlyDeductions).toBe(12000); // (5000 + 1000) * 2
        expect(summary.monthlyNetTakeHome).toBe(88000); // 100,000 - 12,000
        expect(summary.deductionBreakdown.tax).toBe(10000);
        expect(summary.deductionBreakdown.statutory).toBe(2000);
        expect(summary.nextPayday).toBeDefined();
    });

    it('getIncomeSummary includes one_time jobs only if payout_date is in current month', async () => {
        const now = new Date();
        const currentYearMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
        const currentMonthDate = `${currentYearMonth}-15`;
        const futureMonthDate = `${now.getFullYear() + 1}-01-15`;

        const mockDb: any = {
            getAllAsync: vi.fn(async (sql: string, params: any[]) => {
                if (sql.includes('FROM jobs')) {
                    if (params && params[0] === 'active') {
                        return [
                            {
                                id: 'job_current_ot',
                                title: 'Consulting Project',
                                company_name: 'Client Alpha',
                                employment_type: 'freelance',
                                pay_schedule: 'one_time',
                                pay_day_1: 1,
                                payout_date: currentMonthDate,
                                gross_salary: 25000,
                                salary_period: 'one_time',
                                target_pocket_id: 'pock_1',
                                status: 'active',
                                created_at: '2026-01-01',
                                updated_at: '2026-01-01'
                            },
                            {
                                id: 'job_future_ot',
                                title: 'Upcoming Gig',
                                company_name: 'Client Beta',
                                employment_type: 'contract',
                                pay_schedule: 'one_time',
                                pay_day_1: 1,
                                payout_date: futureMonthDate,
                                gross_salary: 50000,
                                salary_period: 'one_time',
                                target_pocket_id: 'pock_1',
                                status: 'active',
                                created_at: '2026-01-01',
                                updated_at: '2026-01-01'
                            }
                        ];
                    }
                    return [];
                }
                if (sql.includes('FROM job_deductions')) {
                    return [];
                }
                if (sql.includes('FROM pay_slips')) {
                    return [];
                }
                return [];
            })
        };

        const summary = await getIncomeSummary(mockDb);
        // Only job_current_ot should be in monthlyGross and monthlyNetTakeHome
        expect(summary.activeJobsCount).toBe(2);
        expect(summary.monthlyGross).toBe(25000);
        expect(summary.monthlyNetTakeHome).toBe(25000);
    });

    it('getIncomeSummary skips one_time jobs from nextPayday if already paid', async () => {
        const now = new Date();
        const currentYearMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
        const currentMonthDate = `${currentYearMonth}-28`;

        const mockDb: any = {
            getAllAsync: vi.fn(async (sql: string, params: any[]) => {
                if (sql.includes('FROM jobs')) {
                    if (params && params[0] === 'active') {
                        return [
                            {
                                id: 'job_paid_ot',
                                title: 'Completed Gig',
                                company_name: 'Client Gamma',
                                employment_type: 'freelance',
                                pay_schedule: 'one_time',
                                pay_day_1: 1,
                                payout_date: currentMonthDate,
                                gross_salary: 15000,
                                salary_period: 'one_time',
                                target_pocket_id: 'pock_1',
                                status: 'active',
                                created_at: '2026-01-01',
                                updated_at: '2026-01-01'
                            }
                        ];
                    }
                    return [];
                }
                if (sql.includes('FROM job_deductions')) {
                    return [];
                }
                if (sql.includes('FROM pay_slips')) {
                    // Simulates an existing pay slip for this job
                    return [{ id: 'slip_1', job_id: 'job_paid_ot', net_amount: 15000 }];
                }
                return [];
            })
        };

        const summary = await getIncomeSummary(mockDb);
        expect(summary.nextPayday).toBeUndefined();
    });

    describe('calculateAdjustedEarnings', () => {
        it('calculates gross earnings with overtime, holiday pay, and allowances', () => {
            const basePay = 20000;
            const res = calculateAdjustedEarnings(basePay, {
                overtimePay: 2500,
                holidayPay: 1200,
                allowances: 1000
            });

            expect(res.basicPay).toBe(20000);
            expect(res.overtimePay).toBe(2500);
            expect(res.holidayPay).toBe(1200);
            expect(res.allowances).toBe(1000);
            expect(res.undertimeDeduction).toBe(0);
            expect(res.absenceDeduction).toBe(0);
            expect(res.grossEarnings).toBe(24700);
            expect(res.itemized.length).toBe(4);
        });

        it('deducts tardiness/undertime and absences from gross earnings', () => {
            const basePay = 20000;
            const res = calculateAdjustedEarnings(basePay, {
                overtimePay: 1500,
                undertimeDeduction: 450,
                absenceDeduction: 1800
            });

            expect(res.basicPay).toBe(20000);
            expect(res.overtimePay).toBe(1500);
            expect(res.undertimeDeduction).toBe(450);
            expect(res.absenceDeduction).toBe(1800);
            // 20000 + 1500 - 450 - 1800 = 19250
            expect(res.grossEarnings).toBe(19250);
        });

        it('clamps gross earnings to 0 if deductions exceed additions', () => {
            const basePay = 5000;
            const res = calculateAdjustedEarnings(basePay, {
                absenceDeduction: 8000
            });
            expect(res.grossEarnings).toBe(0);
        });
    });

    describe('recordPaydayManual with variable attendance and quick net override', () => {
        it('records variable attendance breakdown and updates pocket balance', async () => {
            let currentPocketBalance = 10000;
            const runCalls: any[] = [];

            const mockDb: any = {
                getFirstAsync: vi.fn(async (sql: string, _params: any[]) => {
                    if (sql.includes('FROM jobs') && (sql.includes('j.id = ?') || sql.includes('id = ?'))) {
                        return {
                            id: 'job_var_1',
                            title: 'Operations Lead',
                            company_name: 'Metro Logistics',
                            employment_type: 'full_time',
                            pay_schedule: 'semi_monthly',
                            pay_day_1: 15,
                            pay_day_2: 30,
                            gross_salary: 25000,
                            salary_period: 'per_paycheck',
                            target_pocket_id: 'pock_ops',
                            is_variable_salary: 1,
                            status: 'active'
                        };
                    }
                    if (sql.includes('FROM pay_slips WHERE job_id = ? AND pay_date = ?')) {
                        return null; // Not yet recorded
                    }
                    if (sql.includes('FROM account_pockets WHERE id = ?')) {
                        return { id: 'pock_ops', current_balance: currentPocketBalance, name: 'Payroll Pocket' };
                    }
                    if (sql.includes('FROM pay_slips WHERE id = ?')) {
                        return {
                            id: 'ps_new_1',
                            job_id: 'job_var_1',
                            pocket_id: 'pock_ops',
                            pay_date: '2026-11-15',
                            gross_amount: 27500,
                            total_deductions: 3200,
                            net_amount: 24300,
                            basic_pay: 25000,
                            overtime_pay: 3000,
                            undertime_deduction: 500,
                            status: 'paid'
                        };
                    }
                    return null;
                }),
                getAllAsync: vi.fn(async (sql: string) => {
                    if (sql.includes('FROM job_deductions')) {
                        return [
                            { id: 'd1', job_id: 'job_var_1', name: 'Tax', category: 'tax', amount: 2000, pay_cutoff: 'both' },
                            { id: 'd2', job_id: 'job_var_1', name: 'SSS', category: 'statutory', amount: 1200, pay_cutoff: 'both' }
                        ];
                    }
                    return [];
                }),
                withTransactionAsync: vi.fn(async (cb: () => Promise<void>) => {
                    await cb();
                }),
                runAsync: vi.fn(async (sql: string, params: any[]) => {
                    runCalls.push({ sql, params });
                    if (sql.includes('UPDATE account_pockets SET current_balance = ?')) {
                        currentPocketBalance = params[0];
                    }
                })
            };

            const slip = await recordPaydayManual(mockDb, {
                jobId: 'job_var_1',
                payDate: '2026-11-15',
                basicPay: 25000,
                overtimePay: 3000,
                undertimeDeduction: 500,
                totalDeductions: 3200,
                netAmount: 24300,
                notes: 'Cutoff with 12 hours overtime'
            });

            expect(slip.net_amount).toBe(24300);
            expect(currentPocketBalance).toBe(34300);
            expect(runCalls.some((c) => c.sql.includes('INSERT INTO transactions'))).toBe(true);
            expect(runCalls.some((c) => c.sql.includes('INSERT INTO pay_slips'))).toBe(true);
        });

        it('supports quick net pay override directly without itemized calculations', async () => {
            let currentPocketBalance = 5000;
            const runCalls: any[] = [];

            const mockDb: any = {
                getFirstAsync: vi.fn(async (sql: string) => {
                    if (sql.includes('FROM jobs') && (sql.includes('j.id = ?') || sql.includes('id = ?'))) {
                        return {
                            id: 'job_quick_1',
                            title: 'Designer',
                            company_name: 'Studio Inc',
                            employment_type: 'contract',
                            pay_schedule: 'monthly',
                            pay_day_1: 25,
                            gross_salary: 40000,
                            salary_period: 'monthly',
                            target_pocket_id: 'pock_quick',
                            status: 'active'
                        };
                    }
                    if (sql.includes('FROM pay_slips WHERE job_id = ? AND pay_date = ?')) {
                        return null;
                    }
                    if (sql.includes('FROM account_pockets WHERE id = ?')) {
                        return { id: 'pock_quick', current_balance: currentPocketBalance, name: 'Main Account' };
                    }
                    if (sql.includes('FROM pay_slips WHERE id = ?')) {
                        return {
                            id: 'ps_quick_1',
                            job_id: 'job_quick_1',
                            pocket_id: 'pock_quick',
                            pay_date: '2026-11-25',
                            net_amount: 38245.5
                        };
                    }
                    return null;
                }),
                getAllAsync: vi.fn(async () => []),
                withTransactionAsync: vi.fn(async (cb: () => Promise<void>) => {
                    await cb();
                }),
                runAsync: vi.fn(async (sql: string, params: any[]) => {
                    runCalls.push({ sql, params });
                    if (sql.includes('UPDATE account_pockets SET current_balance = ?')) {
                        currentPocketBalance = params[0];
                    }
                })
            };

            const slip = await recordPaydayManual(mockDb, {
                jobId: 'job_quick_1',
                payDate: '2026-11-25',
                netAmount: 38245.5,
                notes: 'Exact bank credit confirmed via BDO SMS'
            });

            expect(slip.net_amount).toBe(38245.5);
            expect(currentPocketBalance).toBe(43245.5);
        });
    });

    describe('processDuePaydays with variable salary jobs', () => {
        it('skips auto-depositing variable salary jobs and queues salary_due notification', async () => {
            const notifsInserted: any[] = [];
            const txsInserted: any[] = [];

            const mockDb: any = {
                getAllAsync: vi.fn(async (sql: string) => {
                    if (sql.includes('FROM jobs')) {
                        return [
                            {
                                id: 'job_var_due',
                                title: 'Field Agent',
                                company_name: 'Logistics Co',
                                employment_type: 'full_time',
                                pay_schedule: 'monthly',
                                pay_day_1: 1,
                                gross_salary: 30000,
                                salary_period: 'monthly',
                                target_pocket_id: 'pock_1',
                                is_variable_salary: 1, // VARIABLE SALARY
                                status: 'active'
                            }
                        ];
                    }
                    return [];
                }),
                getFirstAsync: vi.fn(async (sql: string) => {
                    if (sql.includes('FROM pay_slips WHERE job_id = ? AND pay_date = ?')) {
                        return null; // Due and not yet paid
                    }
                    if (sql.includes('FROM app_notifications WHERE id = ?')) {
                        return null; // Not yet notified
                    }
                    return null;
                }),
                runAsync: vi.fn(async (sql: string, params: any[]) => {
                    if (sql.includes('INSERT INTO app_notifications')) {
                        notifsInserted.push(params);
                    }
                    if (sql.includes('INSERT INTO transactions')) {
                        txsInserted.push(params);
                    }
                })
            };

            // Reference date is 2026-11-05, pay_day_1 is 1 -> Payday is due
            const result = await processDuePaydays(mockDb, new Date(2026, 10, 5));

            // Should NOT auto-deposit variable salary
            expect(result.processedCount).toBe(0);
            expect(result.totalCredited).toBe(0);
            expect(txsInserted.length).toBe(0);

            // Should insert salary_due notification
            expect(notifsInserted.length).toBe(1);
            expect(notifsInserted[0][1]).toBe('salary_due');
            expect(notifsInserted[0][2]).toContain('Payday Due: Confirm Salary');
        });
    });

    describe('getJobPaymentSummary & reconcileOneTimeJobs', () => {
        it('calculates remaining balance for one_time job with partial payment', async () => {
            const mockDb: any = {
                getFirstAsync: vi.fn(async (sql: string) => {
                    if (sql.includes('COALESCE(SUM(gross_amount), 0)')) {
                        // 25000 paid so far
                        return { total_gross: 25000, total_net: 25000, slip_count: 1 };
                    }
                    if (sql.includes('FROM jobs')) {
                        return {
                            id: 'job_partial',
                            title: 'Design Project',
                            company_name: 'Agency XYZ',
                            employment_type: 'freelance',
                            pay_schedule: 'one_time',
                            gross_salary: 60000,
                            salary_period: 'per_paycheck',
                            target_pocket_id: 'pock_1',
                            status: 'active'
                        };
                    }
                    return null;
                }),
                getAllAsync: vi.fn(async (sql: string) => {
                    if (sql.includes('FROM job_deductions')) {
                        return [];
                    }
                    return [];
                })
            };

            const summary = await getJobPaymentSummary(mockDb, 'job_partial');
            expect(summary.totalAgreedGross).toBe(60000);
            expect(summary.totalPaidGross).toBe(25000);
            expect(summary.remainingGross).toBe(35000);
            expect(summary.remainingNet).toBe(35000);
            expect(summary.isFullyPaid).toBe(false);
            expect(summary.slipCount).toBe(1);
        });

        it('identifies fully paid one_time job when remaining balance is 0', async () => {
            const mockDb: any = {
                getFirstAsync: vi.fn(async (sql: string) => {
                    if (sql.includes('COALESCE(SUM(gross_amount), 0)')) {
                        // 40000 fully paid
                        return { total_gross: 40000, total_net: 40000, slip_count: 2 };
                    }
                    if (sql.includes('FROM jobs')) {
                        return {
                            id: 'job_complete',
                            title: 'Consulting Contract',
                            company_name: 'Corp',
                            employment_type: 'contract',
                            pay_schedule: 'one_time',
                            gross_salary: 40000,
                            salary_period: 'per_paycheck',
                            target_pocket_id: 'pock_1',
                            status: 'active'
                        };
                    }
                    return null;
                }),
                getAllAsync: vi.fn(async () => [])
            };

            const summary = await getJobPaymentSummary(mockDb, 'job_complete');
            expect(summary.remainingGross).toBe(0);
            expect(summary.remainingNet).toBe(0);
            expect(summary.isFullyPaid).toBe(true);
        });

        it('reconcileOneTimeJobs automatically archives active one-time jobs that are already paid out', async () => {
            const executed: { sql: string; params: any[] }[] = [];
            const mockDb: any = {
                getAllAsync: vi.fn(async (sql: string) => {
                    if (sql.includes('FROM jobs') && sql.includes('one_time')) {
                        return [{ id: 'job_paid_lingering', gross_salary: 50000 }];
                    }
                    return [];
                }),
                getFirstAsync: vi.fn(async (sql: string) => {
                    if (sql.includes('COALESCE(SUM(gross_amount), 0)')) {
                        return { total_gross: 50000, total_net: 50000, slip_count: 1 };
                    }
                    return null;
                }),
                runAsync: vi.fn(async (sql: string, params: any[]) => {
                    executed.push({ sql, params });
                    return { changes: 1 };
                })
            };

            const closedCount = await reconcileOneTimeJobs(mockDb);
            expect(closedCount).toBe(1);
            expect(
                executed.some((e) => e.sql.includes('UPDATE jobs SET status =') && e.params[0] === 'archived' && e.params[2] === 'job_paid_lingering')
            ).toBe(true);
        });
    });

    describe('multi_payment schedule calculations and summary', () => {
        it('normalizeMonthlySalary returns exact amount for multi_payment', () => {
            expect(normalizeMonthlySalary(50000, 'multi_payment')).toBe(50000);
        });

        it('getNextPayDate returns payoutDate or empty string for multi_payment', () => {
            const from = new Date(2026, 10, 15);
            expect(getNextPayDate('multi_payment', 1, null, from, '2026-12-15')).toBe('2026-12-15');
            expect(getNextPayDate('multi_payment', 1, null, from, null)).toBe('');
        });

        it('getJobPaymentSummary tracks partial payments and overpayment for multi_payment', async () => {
            let paidTotal = 20000;
            let slipsCount = 1;
            const mockDb: any = {
                getFirstAsync: vi.fn(async (sql: string) => {
                    if (sql.includes('COALESCE(SUM(gross_amount), 0)')) {
                        return { total_gross: paidTotal, total_net: paidTotal, slip_count: slipsCount };
                    }
                    if (sql.includes('FROM jobs')) {
                        return {
                            id: 'job_mp_1',
                            title: 'Web Platform Build',
                            company_name: 'Client Beta',
                            employment_type: 'freelance',
                            pay_schedule: 'multi_payment',
                            gross_salary: 50000,
                            salary_period: 'per_paycheck',
                            target_pocket_id: 'pock_1',
                            status: 'active'
                        };
                    }
                    return null;
                }),
                getAllAsync: vi.fn(async () => [])
            };

            const partialSummary = await getJobPaymentSummary(mockDb, 'job_mp_1');
            expect(partialSummary.totalAgreedGross).toBe(50000);
            expect(partialSummary.totalPaidNet).toBe(20000);
            expect(partialSummary.remainingNet).toBe(30000);
            expect(partialSummary.isFullyPaid).toBe(false);
            expect(partialSummary.slipCount).toBe(1);

            paidTotal = 55000;
            slipsCount = 3;
            const overpaidSummary = await getJobPaymentSummary(mockDb, 'job_mp_1');
            expect(overpaidSummary.remainingNet).toBe(0);
            expect(overpaidSummary.isFullyPaid).toBe(true);
            expect(overpaidSummary.slipCount).toBe(3);
        });

        it('getIncomeSummary excludes multi_payment jobs without a current-month target date and skips nextPayday without payout_date', async () => {
            const now = new Date();
            const currentYearMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
            const currentMonthDate = `${currentYearMonth}-28`;

            const mockDb: any = {
                getAllAsync: vi.fn(async (sql: string, params?: any[]) => {
                    if (sql.includes('FROM jobs') && params?.[0] === 'active') {
                        return [
                            {
                                id: 'job_mp_no_date',
                                title: 'Open Milestone Gig',
                                company_name: 'Client A',
                                employment_type: 'freelance',
                                pay_schedule: 'multi_payment',
                                pay_day_1: 1,
                                payout_date: null,
                                gross_salary: 30000,
                                salary_period: 'per_paycheck',
                                target_pocket_id: 'pock_1',
                                status: 'active'
                            },
                            {
                                id: 'job_mp_this_month',
                                title: 'Scheduled Milestone Gig',
                                company_name: 'Client B',
                                employment_type: 'contract',
                                pay_schedule: 'multi_payment',
                                pay_day_1: 28,
                                payout_date: currentMonthDate,
                                gross_salary: 40000,
                                salary_period: 'per_paycheck',
                                target_pocket_id: 'pock_1',
                                status: 'active'
                            }
                        ];
                    }
                    return [];
                }),
                getFirstAsync: vi.fn(async () => null)
            };

            const summary = await getIncomeSummary(mockDb);
            expect(summary.monthlyGross).toBe(40000);
            expect(summary.nextPayday?.jobId).toBe('job_mp_this_month');
        });

        it('getIncomeSummary reports remaining_balance as nextPayday.netAmount for partially paid multi_payment jobs', async () => {
            const now = new Date();
            const currentYearMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
            const currentMonthDate = `${currentYearMonth}-28`;

            const mockDb: any = {
                getAllAsync: vi.fn(async (sql: string, params?: any[]) => {
                    if (sql.includes('FROM jobs') && params?.[0] === 'active') {
                        return [
                            {
                                id: 'job_mp_partial_banner',
                                title: 'Design Retainer',
                                company_name: 'Client C',
                                employment_type: 'freelance',
                                pay_schedule: 'multi_payment',
                                pay_day_1: 28,
                                payout_date: currentMonthDate,
                                gross_salary: 50000,
                                salary_period: 'per_paycheck',
                                target_pocket_id: 'pock_1',
                                status: 'active'
                            }
                        ];
                    }
                    return [];
                }),
                getFirstAsync: vi.fn(async (sql: string) => {
                    if (sql.includes('COALESCE(SUM(gross_amount), 0)')) {
                        return { total_gross: 20000, total_net: 20000, slip_count: 1 };
                    }
                    return null;
                })
            };

            const summary = await getIncomeSummary(mockDb);
            expect(summary.nextPayday?.jobId).toBe('job_mp_partial_banner');
            expect(summary.nextPayday?.netAmount).toBe(30000);
        });
    });

    describe('semi-monthly cutoff consistency & recorded payday status', () => {
        it('getSemiMonthlyCutoffForDate identifies first_cutoff and second_cutoff regardless of pay_day order', () => {
            expect(getSemiMonthlyCutoffForDate('2026-11-13', 13, 28)).toBe('first_cutoff');
            expect(getSemiMonthlyCutoffForDate('2026-11-28', 13, 28)).toBe('second_cutoff');
            expect(getSemiMonthlyCutoffForDate('2026-11-13', 28, 13)).toBe('first_cutoff');
            expect(getSemiMonthlyCutoffForDate('2026-11-28', 28, 13)).toBe('second_cutoff');
        });

        it('getAllJobs, getJobById, and getIncomeSummary compute identical cutoff-specific net pay (10850 vs 10551.48 bug)', async () => {
            const refDate = new Date(2026, 10, 28, 12, 0, 0); // Nov 28, 2026 -> 2nd cutoff
            const jobRow = {
                id: 'job_java_dev',
                title: 'Junior Java Developer',
                company_name: 'CTSI/UES',
                employment_type: 'full_time',
                pay_schedule: 'semi_monthly',
                pay_day_1: 13,
                pay_day_2: 28,
                gross_salary: 12500,
                salary_period: 'per_paycheck',
                target_pocket_id: 'pock_ub',
                status: 'active',
                created_at: '2026-11-01',
                updated_at: '2026-11-01',
                pocket_name: 'Regular Savings'
            };
            const deductions = [
                { id: 'd1', job_id: 'job_java_dev', name: 'Income Tax', category: 'tax', amount: 98.52, pay_cutoff: 'first_cutoff' },
                { id: 'd2', job_id: 'job_java_dev', name: 'Pag-IBIG', category: 'statutory', amount: 200, pay_cutoff: 'first_cutoff' },
                { id: 'd3', job_id: 'job_java_dev', name: 'SSS', category: 'statutory', amount: 1125, pay_cutoff: 'second_cutoff' },
                { id: 'd4', job_id: 'job_java_dev', name: 'PhilHealth', category: 'statutory', amount: 525, pay_cutoff: 'second_cutoff' }
            ];

            const mockDb: any = {
                getAllAsync: vi.fn(async (sql: string, params?: any[]) => {
                    if (sql.includes('FROM jobs')) {
                        if (params?.[0] === 'archived') return [];
                        return [jobRow];
                    }
                    if (sql.includes('FROM job_deductions')) {
                        return deductions;
                    }
                    return [];
                }),
                getFirstAsync: vi.fn(async (sql: string) => {
                    if (sql.includes('FROM jobs')) return jobRow;
                    if (sql.includes('FROM pay_slips WHERE job_id = ? AND pay_date = ?')) {
                        return { id: 'ps_today', net_amount: 10850 };
                    }
                    return null;
                })
            };

            const jobs = await getAllJobs(mockDb, 'active', refDate);
            const single = await getJobById(mockDb, 'job_java_dev', refDate);
            const summary = await getIncomeSummary(mockDb, refDate);

            // Second cutoff deductions = 1125 + 525 = 1650 -> Net = 12500 - 1650 = 10850 (NOT 10551.48!)
            expect(jobs[0].net_take_home).toBe(10850);
            expect(jobs[0].total_deductions).toBe(1650);
            expect(jobs[0].deductions_count).toBe(2);
            expect(jobs[0].next_pay_cutoff).toBe('second_cutoff');
            expect(jobs[0].next_pay_date).toBe('2026-11-28');
            expect(jobs[0].next_pay_is_recorded).toBe(true);
            expect(jobs[0].next_pay_recorded_amount).toBe(10850);

            // Monthly totals still include all 4 deductions across both cutoffs: 25000 - 1948.52 = 23051.48
            expect(jobs[0].monthly_gross).toBe(25000);
            expect(jobs[0].monthly_deductions).toBe(1948.52);
            expect(jobs[0].monthly_net).toBe(23051.48);

            // getJobById matches getAllJobs
            expect(single?.net_take_home).toBe(10850);
            expect(single?.total_deductions).toBe(1650);
            expect(single?.next_pay_is_recorded).toBe(true);

            // getIncomeSummary matches JobCard & reports recorded status
            expect(summary.nextPayday?.netAmount).toBe(10850);
            expect(summary.nextPayday?.isRecorded).toBe(true);
            expect(summary.nextPayday?.recordedAmount).toBe(10850);
        });
    });
});
