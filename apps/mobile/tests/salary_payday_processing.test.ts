import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as Notifications from 'expo-notifications';
import { processDuePaydays, recordPaydayManual } from '../src/services/salaryService';

describe('salary payday processing & ledger balance synchronization', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });
    it('processDuePaydays identifies due paydays, inserts income transaction, credits pocket, and records pay slip', async () => {
        const executed: { sql: string; params?: any[] }[] = [];
        const mockDb: any = {
            withTransactionAsync: vi.fn(async (cb: () => Promise<void>) => {
                await cb();
            }),
            runAsync: vi.fn(async (sql: string, params?: any[]) => {
                executed.push({ sql, params });
                return { changes: 1 };
            }),
            getAllAsync: vi.fn(async (sql: string, params?: any[]) => {
                if (sql.includes('FROM jobs')) {
                    // 1 active job with semi-monthly pay dates 15 and 30
                    return [
                        {
                            id: 'job_senior_dev',
                            title: 'Senior Developer',
                            company_name: 'Stripe PH',
                            employment_type: 'full_time',
                            pay_schedule: 'semi_monthly',
                            pay_day_1: 15,
                            pay_day_2: 30,
                            gross_salary: 60000,
                            salary_period: 'per_paycheck',
                            target_pocket_id: 'pocket_savings_1',
                            status: 'active',
                            created_at: '2026-01-01',
                            updated_at: '2026-01-01',
                            pocket_name: 'Savings Pocket'
                        }
                    ];
                }
                if (sql.includes('FROM job_deductions')) {
                    return [
                        { id: 'd1', job_id: 'job_senior_dev', name: 'Withholding Tax', category: 'tax', amount: 6000 },
                        { id: 'd2', job_id: 'job_senior_dev', name: 'SSS', category: 'statutory', amount: 1125 }
                    ];
                }
                return [];
            }),
            getFirstAsync: vi.fn(async (sql: string, params?: any[]) => {
                if (sql.includes('FROM pay_slips WHERE job_id = ? AND pay_date = ?')) {
                    // No pay slip recorded yet for this date
                    return null;
                }
                if (sql.includes('FROM account_pockets WHERE id = ?')) {
                    return { id: 'pocket_savings_1', current_balance: 25000, name: 'Savings Pocket' };
                }
                if (sql.includes('FROM pay_slips WHERE id = ?')) {
                    return {
                        id: params?.[0] || 'ps_1',
                        job_id: 'job_senior_dev',
                        pocket_id: 'pocket_savings_1',
                        pay_date: '2026-10-15',
                        gross_amount: 60000,
                        total_deductions: 7125,
                        net_amount: 52875,
                        deductions_snapshot: '[]',
                        status: 'paid'
                    };
                }
                return null;
            })
        };

        // Reference date: Oct 15, 2026
        const refDate = new Date(2026, 9, 15);
        const result = await processDuePaydays(mockDb, refDate);

        expect(result.processedCount).toBe(1);
        expect(result.totalCredited).toBe(52875); // 60,000 - 7,125 deductions = 52,875

        // Verify transaction insertion
        const insertTx = executed.find((e) => e.sql.includes('INSERT INTO transactions'));
        expect(insertTx).toBeDefined();
        expect(insertTx?.params).toContain('Salary: Senior Developer (Stripe PH)');
        expect(insertTx?.params).toContain(52875);
        expect(insertTx?.params).toContain('income');
        expect(insertTx?.params).toContain('Salary');
        expect(insertTx?.params).toContain('pocket_savings_1');

        // Verify pocket balance credit (25,000 + 52,875 = 77,875)
        const updatePocket = executed.find((e) => e.sql.includes('UPDATE account_pockets SET current_balance'));
        expect(updatePocket).toBeDefined();
        expect(updatePocket?.params?.[0]).toBe(77875);
        expect(updatePocket?.params?.[2]).toBe('pocket_savings_1');

        // Verify pay slip insertion with deductions snapshot
        const insertPaySlip = executed.find((e) => e.sql.includes('INSERT INTO pay_slips'));
        expect(insertPaySlip).toBeDefined();
        expect(insertPaySlip?.params).toContain('job_senior_dev');
        expect(insertPaySlip?.params).toContain(60000); // gross
        expect(insertPaySlip?.params).toContain(7125); // deductions
        expect(insertPaySlip?.params).toContain(52875); // net
        expect(insertPaySlip?.params).toContain('2026-10-15');

        // Deductions snapshot JSON string check
        const snapshotParam = insertPaySlip?.params?.find((p) => typeof p === 'string' && p.includes('Withholding Tax'));
        expect(snapshotParam).toBeDefined();
        const parsedSnapshot = JSON.parse(snapshotParam as string);
        expect(parsedSnapshot.length).toBe(2);
        expect(parsedSnapshot[0].name).toBe('Withholding Tax');

        // Verify in-app notification insertion
        const insertNotif = executed.find((e) => e.sql.includes('INSERT INTO app_notifications'));
        expect(insertNotif).toBeDefined();
        expect(insertNotif?.params).toContain('salary_deposit');

        // Verify local device push notification was also dispatched on salary-alerts channel
        expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledWith(
            expect.objectContaining({
                content: expect.objectContaining({
                    title: 'Payday Deposited: Stripe PH',
                    sound: true
                }),
                trigger: expect.objectContaining({
                    channelId: 'salary-alerts'
                })
            })
        );
    });

    it('processDuePaydays is idempotent and skips jobs already paid on reference pay date', async () => {
        const executed: { sql: string; params?: any[] }[] = [];
        const mockDb: any = {
            withTransactionAsync: vi.fn(async (cb: () => Promise<void>) => {
                await cb();
            }),
            runAsync: vi.fn(async (sql: string, params?: any[]) => {
                executed.push({ sql, params });
                return { changes: 1 };
            }),
            getAllAsync: vi.fn(async (sql: string) => {
                if (sql.includes('FROM jobs')) {
                    return [
                        {
                            id: 'job_already_paid',
                            title: 'Designer',
                            company_name: 'Studio',
                            employment_type: 'contract',
                            pay_schedule: 'monthly',
                            pay_day_1: 15,
                            gross_salary: 40000,
                            salary_period: 'per_paycheck',
                            target_pocket_id: 'pock_1',
                            status: 'active',
                            created_at: '2026-01-01',
                            updated_at: '2026-01-01'
                        }
                    ];
                }
                return [];
            }),
            getFirstAsync: vi.fn(async (sql: string) => {
                if (sql.includes('FROM pay_slips WHERE job_id = ? AND pay_date = ?')) {
                    // Already paid!
                    return { id: 'ps_existing', pay_date: '2026-10-15' };
                }
                return null;
            })
        };

        const refDate = new Date(2026, 9, 15);
        const result = await processDuePaydays(mockDb, refDate);

        expect(result.processedCount).toBe(0);
        expect(result.totalCredited).toBe(0);
        expect(executed.filter((e) => e.sql.includes('INSERT INTO transactions')).length).toBe(0);
    });

    it('recordPaydayManual manually triggers payday deposit for a specified date', async () => {
        const executed: { sql: string; params?: any[] }[] = [];
        const mockDb: any = {
            withTransactionAsync: vi.fn(async (cb: () => Promise<void>) => {
                await cb();
            }),
            runAsync: vi.fn(async (sql: string, params?: any[]) => {
                executed.push({ sql, params });
                return { changes: 1 };
            }),
            getFirstAsync: vi.fn(async (sql: string) => {
                if (sql.includes('FROM jobs')) {
                    return {
                        id: 'job_manual',
                        title: 'Consultant',
                        company_name: 'Global Advisory',
                        employment_type: 'contract',
                        pay_schedule: 'monthly',
                        pay_day_1: 30,
                        gross_salary: 100000,
                        salary_period: 'per_paycheck',
                        target_pocket_id: 'pock_bpi',
                        status: 'active',
                        created_at: '2026-01-01',
                        updated_at: '2026-01-01'
                    };
                }
                if (sql.includes('FROM account_pockets WHERE id = ?')) {
                    return { id: 'pock_bpi', current_balance: 50000 };
                }
                if (sql.includes('FROM pay_slips WHERE id = ?')) {
                    return {
                        id: 'ps_manual_123',
                        job_id: 'job_manual',
                        pocket_id: 'pock_bpi',
                        pay_date: '2026-10-28',
                        gross_amount: 100000,
                        total_deductions: 10000,
                        net_amount: 90000,
                        deductions_snapshot: '[]',
                        status: 'paid',
                        created_at: '2026-10-28',
                        updated_at: '2026-10-28'
                    };
                }
                return null;
            }),
            getAllAsync: vi.fn(async (sql: string) => {
                if (sql.includes('FROM job_deductions')) {
                    return [{ id: 'd1', job_id: 'job_manual', name: 'Tax', category: 'tax', amount: 10000 }];
                }
                return [];
            })
        };

        const paySlip = await recordPaydayManual(mockDb, 'job_manual', '2026-10-28', 'Early holiday payout');

        expect(paySlip.net_amount).toBe(90000);
        expect(executed.some((e) => e.sql.includes('INSERT INTO transactions'))).toBe(true);
        expect(executed.some((e) => e.sql.includes('UPDATE account_pockets'))).toBe(true);
        expect(executed.some((e) => e.sql.includes('INSERT INTO pay_slips'))).toBe(true);
    });

    it('processDuePaydays processes one_time job with explicit payout_date only once', async () => {
        const executed: { sql: string; params?: any[] }[] = [];
        let paySlipCreated = false;

        const mockDb: any = {
            withTransactionAsync: vi.fn(async (cb: () => Promise<void>) => {
                await cb();
            }),
            runAsync: vi.fn(async (sql: string, params?: any[]) => {
                executed.push({ sql, params });
                if (sql.includes('INSERT INTO pay_slips')) {
                    paySlipCreated = true;
                }
                return { changes: 1 };
            }),
            getAllAsync: vi.fn(async (sql: string) => {
                if (sql.includes('FROM jobs')) {
                    return [
                        {
                            id: 'job_freelance_1',
                            title: 'Website Redesign Gig',
                            company_name: 'Design Studio',
                            employment_type: 'freelance',
                            pay_schedule: 'one_time',
                            pay_day_1: 15,
                            payout_date: '2026-10-25',
                            gross_salary: 40000,
                            salary_period: 'per_paycheck',
                            target_pocket_id: 'pocket_gcash_wallet',
                            status: 'active',
                            created_at: '2026-10-01',
                            updated_at: '2026-10-01',
                            pocket_name: 'GCash Wallet'
                        }
                    ];
                }
                if (sql.includes('FROM job_deductions')) {
                    return [{ id: 'd1', job_id: 'job_freelance_1', name: 'Withholding Tax', category: 'tax', amount: 2000 }];
                }
                return [];
            }),
            getFirstAsync: vi.fn(async (sql: string, params?: any[]) => {
                if (sql.includes('FROM pay_slips WHERE job_id = ? AND pay_date = ?')) {
                    return paySlipCreated ? { id: 'existing_ps' } : null;
                }
                if (sql.includes('FROM account_pockets WHERE id = ?')) {
                    return { id: 'pocket_gcash_wallet', current_balance: 10000, name: 'GCash Wallet' };
                }
                if (sql.includes('FROM pay_slips WHERE id = ?')) {
                    return {
                        id: 'ps_one_time_1',
                        job_id: 'job_freelance_1',
                        pocket_id: 'pocket_gcash_wallet',
                        pay_date: '2026-10-25',
                        gross_amount: 40000,
                        total_deductions: 2000,
                        net_amount: 38000,
                        deductions_snapshot: '[]',
                        status: 'paid'
                    };
                }
                return null;
            })
        };

        // Before payout date: Oct 20 -> should not pay
        const resBefore = await processDuePaydays(mockDb, new Date(2026, 9, 20));
        expect(resBefore.processedCount).toBe(0);

        // On payout date: Oct 25 -> should pay
        const resOnDate = await processDuePaydays(mockDb, new Date(2026, 9, 25));
        expect(resOnDate.processedCount).toBe(1);
        expect(resOnDate.totalCredited).toBe(38000);

        // After payout date: Oct 30 -> should not pay again (already paid)
        const resAfter = await processDuePaydays(mockDb, new Date(2026, 9, 30));
        expect(resAfter.processedCount).toBe(0);
    });

    it('processDuePaydays applies first_cutoff deductions on 1st payday and second_cutoff deductions on 2nd payday', async () => {
        const executed: { sql: string; params?: any[] }[] = [];
        const recordedPaySlips: any[] = [];

        const mockDb: any = {
            withTransactionAsync: vi.fn(async (cb: () => Promise<void>) => {
                await cb();
            }),
            runAsync: vi.fn(async (sql: string, params?: any[]) => {
                executed.push({ sql, params });
                if (sql.includes('INSERT INTO pay_slips')) {
                    recordedPaySlips.push(params);
                }
                return { changes: 1 };
            }),
            getAllAsync: vi.fn(async (sql: string, params?: any[]) => {
                if (sql.includes('FROM jobs')) {
                    return [
                        {
                            id: 'job_semi_test',
                            title: 'QA Specialist',
                            company_name: 'Tech Inc',
                            employment_type: 'full_time',
                            pay_schedule: 'semi_monthly',
                            pay_day_1: 15,
                            pay_day_2: 30,
                            gross_salary: 30000,
                            salary_period: 'per_paycheck',
                            target_pocket_id: 'pocket_1',
                            status: 'active',
                            created_at: '2026-01-01',
                            updated_at: '2026-01-01'
                        }
                    ];
                }
                if (sql.includes('FROM job_deductions')) {
                    return [
                        { id: 'd_tax', job_id: 'job_semi_test', name: 'Tax', category: 'tax', amount: 2000, pay_cutoff: 'both' },
                        { id: 'd_sss', job_id: 'job_semi_test', name: 'SSS', category: 'statutory', amount: 1125, pay_cutoff: 'first_cutoff' },
                        { id: 'd_pi', job_id: 'job_semi_test', name: 'Pag-IBIG', category: 'statutory', amount: 200, pay_cutoff: 'second_cutoff' }
                    ];
                }
                return [];
            }),
            getFirstAsync: vi.fn(async (sql: string, params?: any[]) => {
                if (sql.includes('FROM pay_slips WHERE job_id = ? AND pay_date = ?')) {
                    return null;
                }
                if (sql.includes('FROM account_pockets WHERE id = ?')) {
                    return { id: 'pocket_1', current_balance: 5000, name: 'Main Pocket' };
                }
                if (sql.includes('FROM pay_slips WHERE id = ?')) {
                    return { id: 'ps_test', gross_amount: 30000, net_amount: 26875, status: 'paid' };
                }
                return null;
            })
        };

        // When reference date is Oct 15 (1st cutoff):
        // Only Tax (2000) and SSS (1125) apply -> Total deductions 3125, Net 26875
        await processDuePaydays(mockDb, new Date(2026, 9, 15));
        expect(recordedPaySlips.length).toBe(1);
        const slip1 = recordedPaySlips[0];
        // params: [id, job.id, pocket_id, txId, payDate, gross, total_deductions, net_amount, snapshotJson, ...]
        expect(slip1[4]).toBe('2026-10-15');
        expect(slip1[5]).toBe(30000); // gross
        expect(slip1[6]).toBe(3125); // deductions (tax + sss)
        expect(slip1[7]).toBe(26875); // net (30000 - 3125)
    });

    it('recordPaydayManual automatically archives and closes one_time job when payout is deposited earlier than scheduled payout', async () => {
        const executed: { sql: string; params?: any[] }[] = [];

        const mockDb: any = {
            withTransactionAsync: vi.fn(async (cb: () => Promise<void>) => {
                await cb();
            }),
            runAsync: vi.fn(async (sql: string, params?: any[]) => {
                executed.push({ sql, params });
                return { changes: 1 };
            }),
            getFirstAsync: vi.fn(async (sql: string, params?: any[]) => {
                if (sql.includes('FROM jobs')) {
                    return {
                        id: 'job_onetime_early',
                        title: 'Mobile App Freelance Project',
                        company_name: 'Client Alpha',
                        employment_type: 'freelance',
                        pay_schedule: 'one_time',
                        pay_day_1: 30,
                        payout_date: '2026-11-30',
                        gross_salary: 50000,
                        salary_period: 'per_paycheck',
                        target_pocket_id: 'pocket_gcash',
                        status: 'active',
                        created_at: '2026-11-01',
                        updated_at: '2026-11-01'
                    };
                }
                if (sql.includes('FROM pay_slips WHERE job_id = ? AND pay_date = ?')) {
                    return null; // No slip on this early date yet
                }
                if (sql.includes('FROM account_pockets WHERE id = ?')) {
                    return { id: 'pocket_gcash', current_balance: 10000, name: 'GCash' };
                }
                if (sql.includes('SELECT COALESCE(SUM(gross_amount), 0)')) {
                    return { total_gross: 50000, total_net: 50000 };
                }
                if (sql.includes('FROM pay_slips WHERE id = ?')) {
                    return {
                        id: 'ps_onetime_early',
                        job_id: 'job_onetime_early',
                        pocket_id: 'pocket_gcash',
                        pay_date: '2026-11-15',
                        gross_amount: 50000,
                        total_deductions: 0,
                        net_amount: 50000,
                        deductions_snapshot: '[]',
                        status: 'paid',
                        created_at: '2026-11-15',
                        updated_at: '2026-11-15'
                    };
                }
                return null;
            }),
            getAllAsync: vi.fn(async (sql: string) => {
                if (sql.includes('FROM job_deductions')) {
                    return [];
                }
                if (sql.includes('FROM pay_slips WHERE job_id = ?')) {
                    return [
                        {
                            id: 'ps_onetime_early',
                            job_id: 'job_onetime_early',
                            pocket_id: 'pocket_gcash',
                            pay_date: '2026-11-15',
                            gross_amount: 50000,
                            net_amount: 50000,
                            total_deductions: 0,
                            status: 'paid'
                        }
                    ];
                }
                return [];
            })
        };

        // User deposits full remaining balance on Nov 15, earlier than scheduled Nov 30 payout
        const paySlip = await recordPaydayManual(mockDb, {
            jobId: 'job_onetime_early',
            payDate: '2026-11-15',
            pocketId: 'pocket_gcash',
            netAmount: 50000,
            notes: 'Early client payout completion'
        });

        expect(paySlip.net_amount).toBe(50000);
        // Verify transaction logged
        const txInsert = executed.find((e) => e.sql.includes('INSERT INTO transactions'));
        expect(txInsert).toBeDefined();
        // Verify pocket updated
        const pocketUpdate = executed.find((e) => e.sql.includes('UPDATE account_pockets'));
        expect(pocketUpdate).toBeDefined();
        // Verify pay slip created
        const paySlipInsert = executed.find((e) => e.sql.includes('INSERT INTO pay_slips'));
        expect(paySlipInsert).toBeDefined();
        // Verify job was closed/archived because one-time payout was settled
        const jobArchiveUpdate = executed.find((e) => e.sql.includes('UPDATE jobs SET status =') && e.params?.includes('archived'));
        expect(jobArchiveUpdate).toBeDefined();
        expect(jobArchiveUpdate?.params).toContain('job_onetime_early');
    });

    it('processDuePaydays does not duplicate deposit on scheduled date if one_time job was already paid early', async () => {
        const executed: { sql: string; params?: any[] }[] = [];

        const mockDb: any = {
            withTransactionAsync: vi.fn(async (cb: () => Promise<void>) => {
                await cb();
            }),
            runAsync: vi.fn(async (sql: string, params?: any[]) => {
                executed.push({ sql, params });
                return { changes: 1 };
            }),
            getAllAsync: vi.fn(async (sql: string) => {
                if (sql.includes('FROM jobs')) {
                    return [
                        {
                            id: 'job_already_paid_early',
                            title: 'Consulting Gig',
                            company_name: 'Beta LLC',
                            employment_type: 'contract',
                            pay_schedule: 'one_time',
                            pay_day_1: 30,
                            payout_date: '2026-11-30',
                            gross_salary: 25000,
                            salary_period: 'per_paycheck',
                            target_pocket_id: 'pocket_1',
                            status: 'active', // lingering active in database
                            created_at: '2026-11-01',
                            updated_at: '2026-11-01'
                        }
                    ];
                }
                if (sql.includes('FROM job_deductions')) {
                    return [];
                }
                if (sql.includes('FROM pay_slips WHERE job_id = ?')) {
                    // Pay slip already exists from Nov 15
                    return [
                        {
                            id: 'ps_early_1',
                            job_id: 'job_already_paid_early',
                            pay_date: '2026-11-15',
                            gross_amount: 25000,
                            net_amount: 25000,
                            status: 'paid'
                        }
                    ];
                }
                return [];
            }),
            getFirstAsync: vi.fn(async (sql: string, params?: any[]) => {
                if (sql.includes('FROM pay_slips WHERE job_id = ?')) {
                    return { id: 'ps_early_1', gross_amount: 25000, net_amount: 25000 };
                }
                return null;
            })
        };

        // On Nov 30 (scheduled payout date): processDuePaydays should NOT deposit again
        const result = await processDuePaydays(mockDb, new Date(2026, 10, 30));
        expect(result.processedCount).toBe(0);
        expect(result.totalCredited).toBe(0);
        // Ensure no transaction was inserted
        expect(executed.some((e) => e.sql.includes('INSERT INTO transactions'))).toBe(false);
        // Job should be marked archived to close the lingering active status
        const archiveCall = executed.find((e) => e.sql.includes('UPDATE jobs SET status = ?') && e.params?.includes('archived'));
        expect(archiveCall).toBeDefined();
    });

    it('recordPaydayManual logs partial multi_payment without closing job and records actual amount in Quick Mode', async () => {
        const executed: { sql: string; params?: any[] }[] = [];
        const slips: { pay_date: string; gross_amount: number; net_amount: number }[] = [];

        const mockDb: any = {
            withTransactionAsync: vi.fn(async (cb: () => Promise<void>) => {
                await cb();
            }),
            runAsync: vi.fn(async (sql: string, params?: any[]) => {
                executed.push({ sql, params });
                if (sql.includes('INSERT INTO pay_slips') && params) {
                    slips.push({ pay_date: params[4], gross_amount: params[5], net_amount: params[7] });
                }
                return { changes: 1 };
            }),
            getFirstAsync: vi.fn(async (sql: string, params?: any[]) => {
                if (sql.includes('COALESCE(SUM(gross_amount), 0)')) {
                    const total_gross = slips.reduce((s, r) => s + r.gross_amount, 0);
                    const total_net = slips.reduce((s, r) => s + r.net_amount, 0);
                    return { total_gross, total_net, slip_count: slips.length };
                }
                if (sql.includes('FROM jobs')) {
                    return {
                        id: 'job_mp_partial',
                        title: 'E-Commerce Site',
                        company_name: 'Client Omega',
                        employment_type: 'freelance',
                        pay_schedule: 'multi_payment',
                        pay_day_1: 1,
                        payout_date: '2026-12-30',
                        gross_salary: 50000,
                        salary_period: 'per_paycheck',
                        target_pocket_id: 'pocket_gcash',
                        status: 'active',
                        created_at: '2026-11-01',
                        updated_at: '2026-11-01'
                    };
                }
                if (sql.includes('FROM account_pockets WHERE id = ?')) {
                    return { id: 'pocket_gcash', current_balance: 5000, name: 'GCash' };
                }
                if (sql.includes('FROM pay_slips WHERE id = ?')) {
                    const last = slips[slips.length - 1];
                    return {
                        id: 'ps_mp_1',
                        job_id: 'job_mp_partial',
                        pocket_id: 'pocket_gcash',
                        pay_date: last.pay_date,
                        gross_amount: last.gross_amount,
                        total_deductions: 0,
                        net_amount: last.net_amount,
                        deductions_snapshot: '[]',
                        status: 'paid'
                    };
                }
                return null;
            }),
            getAllAsync: vi.fn(async () => [])
        };

        // 1st partial payment of 20,000 on Nov 28
        const slip1 = await recordPaydayManual(mockDb, {
            jobId: 'job_mp_partial',
            payDate: '2026-11-28',
            pocketId: 'pocket_gcash',
            mode: 'quick',
            netAmount: 20000,
            notes: '40% Downpayment'
        });

        expect(slip1.gross_amount).toBe(20000);
        expect(slip1.net_amount).toBe(20000);
        expect(executed.some((e) => e.sql.includes('UPDATE jobs SET status ='))).toBe(false);

        // 2nd partial payment on the SAME DATE (Nov 28) for 10,000 -> total 30,000 < 50,000 (still active)
        const slip2 = await recordPaydayManual(mockDb, {
            jobId: 'job_mp_partial',
            payDate: '2026-11-28',
            pocketId: 'pocket_gcash',
            mode: 'quick',
            netAmount: 10000,
            notes: 'Second transfer same day'
        });

        expect(slip2.net_amount).toBe(10000);
        expect(slips.length).toBe(2);
        expect(executed.some((e) => e.sql.includes('UPDATE jobs SET status ='))).toBe(false);

        // 3rd payment of 25,000 -> total 55,000 >= 50,000 (exceeds total -> closes job!)
        const slip3 = await recordPaydayManual(mockDb, {
            jobId: 'job_mp_partial',
            payDate: '2026-12-05',
            pocketId: 'pocket_gcash',
            mode: 'quick',
            netAmount: 25000,
            notes: 'Final payment with tip'
        });

        expect(slip3.net_amount).toBe(25000);
        const archiveUpdate = executed.find((e) => e.sql.includes('UPDATE jobs SET status =') && e.params?.includes('archived'));
        expect(archiveUpdate).toBeDefined();
        expect(archiveUpdate?.params).toContain('job_mp_partial');
    });

    it('recordPaydayManual still rejects duplicate pay_date for recurring monthly jobs', async () => {
        const mockDb: any = {
            getFirstAsync: vi.fn(async (sql: string) => {
                if (sql.includes('FROM jobs')) {
                    return {
                        id: 'job_monthly_dup',
                        title: 'Engineer',
                        company_name: 'Corp',
                        employment_type: 'full_time',
                        pay_schedule: 'monthly',
                        pay_day_1: 30,
                        gross_salary: 60000,
                        salary_period: 'per_paycheck',
                        target_pocket_id: 'pocket_1',
                        status: 'active'
                    };
                }
                if (sql.includes('FROM pay_slips WHERE job_id = ? AND pay_date = ?')) {
                    return { id: 'existing_slip' };
                }
                return null;
            }),
            getAllAsync: vi.fn(async () => [])
        };

        await expect(
            recordPaydayManual(mockDb, {
                jobId: 'job_monthly_dup',
                payDate: '2026-11-30',
                netAmount: 60000
            })
        ).rejects.toThrow('already been recorded');
    });

    it('processDuePaydays skips multi_payment jobs even when payout_date has passed', async () => {
        const executed: { sql: string; params?: any[] }[] = [];
        const mockDb: any = {
            withTransactionAsync: vi.fn(async (cb: () => Promise<void>) => {
                await cb();
            }),
            runAsync: vi.fn(async (sql: string, params?: any[]) => {
                executed.push({ sql, params });
                return { changes: 1 };
            }),
            getAllAsync: vi.fn(async (sql: string) => {
                if (sql.includes('FROM jobs')) {
                    return [
                        {
                            id: 'job_mp_skip',
                            title: 'Milestone Project',
                            company_name: 'Studio',
                            employment_type: 'freelance',
                            pay_schedule: 'multi_payment',
                            pay_day_1: 15,
                            payout_date: '2026-11-15',
                            gross_salary: 80000,
                            salary_period: 'per_paycheck',
                            target_pocket_id: 'pocket_1',
                            status: 'active',
                            created_at: '2026-11-01',
                            updated_at: '2026-11-01'
                        }
                    ];
                }
                return [];
            }),
            getFirstAsync: vi.fn(async () => null)
        };

        const result = await processDuePaydays(mockDb, new Date(2026, 10, 28));
        expect(result.processedCount).toBe(0);
        expect(result.totalCredited).toBe(0);
        expect(executed.some((e) => e.sql.includes('INSERT INTO transactions'))).toBe(false);
        expect(executed.some((e) => e.sql.includes('INSERT INTO app_notifications'))).toBe(false);
    });

    it('recordPaydayManual closes multi_payment job with deductions only when total net paid meets expected net (not prematurely on gross)', async () => {
        const executed: { sql: string; params?: any[] }[] = [];
        const slips: { pay_date: string; gross_amount: number; net_amount: number }[] = [];

        const mockDb: any = {
            withTransactionAsync: vi.fn(async (cb: () => Promise<void>) => {
                await cb();
            }),
            runAsync: vi.fn(async (sql: string, params?: any[]) => {
                executed.push({ sql, params });
                if (sql.includes('INSERT INTO pay_slips') && params) {
                    slips.push({ pay_date: params[4], gross_amount: params[5], net_amount: params[7] });
                }
                return { changes: 1 };
            }),
            getFirstAsync: vi.fn(async (sql: string) => {
                if (sql.includes('COALESCE(SUM(gross_amount), 0)')) {
                    const total_gross = slips.reduce((s, r) => s + r.gross_amount, 0);
                    const total_net = slips.reduce((s, r) => s + r.net_amount, 0);
                    return { total_gross, total_net, slip_count: slips.length };
                }
                if (sql.includes('FROM jobs')) {
                    return {
                        id: 'job_mp_deductions',
                        title: 'Contract Build',
                        company_name: 'Client Delta',
                        employment_type: 'contract',
                        pay_schedule: 'multi_payment',
                        pay_day_1: 1,
                        payout_date: '2026-12-30',
                        gross_salary: 50000,
                        salary_period: 'per_paycheck',
                        target_pocket_id: 'pocket_1',
                        status: 'active',
                        created_at: '2026-11-01',
                        updated_at: '2026-11-01'
                    };
                }
                if (sql.includes('FROM account_pockets WHERE id = ?')) {
                    return { id: 'pocket_1', current_balance: 1000, name: 'Main' };
                }
                if (sql.includes('FROM pay_slips WHERE id = ?')) {
                    const last = slips[slips.length - 1];
                    return {
                        id: `ps_${slips.length}`,
                        job_id: 'job_mp_deductions',
                        pocket_id: 'pocket_1',
                        pay_date: last.pay_date,
                        gross_amount: last.gross_amount,
                        total_deductions: last.gross_amount - last.net_amount,
                        net_amount: last.net_amount,
                        deductions_snapshot: '[]',
                        status: 'paid'
                    };
                }
                return null;
            }),
            getAllAsync: vi.fn(async (sql: string) => {
                if (sql.includes('FROM job_deductions')) {
                    // Expected net = 50000 - 1325 = 48675
                    return [{ id: 'd1', job_id: 'job_mp_deductions', name: 'Tax', category: 'tax', amount: 1325 }];
                }
                return [];
            })
        };

        // Two Detailed Mode payments of gross 25,000 each (net 23,675 each) -> totalGross = 50,000, totalNet = 47,350 < 48,675
        await recordPaydayManual(mockDb, {
            jobId: 'job_mp_deductions',
            payDate: '2026-11-28',
            pocketId: 'pocket_1',
            mode: 'detailed',
            grossAmount: 25000,
            totalDeductions: 1325,
            netAmount: 23675,
            deductionsSnapshot: [{ name: 'Tax', category: 'tax', amount: 1325 }]
        });
        await recordPaydayManual(mockDb, {
            jobId: 'job_mp_deductions',
            payDate: '2026-11-29',
            pocketId: 'pocket_1',
            mode: 'detailed',
            grossAmount: 25000,
            totalDeductions: 1325,
            netAmount: 23675,
            deductionsSnapshot: [{ name: 'Tax', category: 'tax', amount: 1325 }]
        });

        // Must NOT prematurely archive since totalNet (47,350) < expectedNet (48,675)
        expect(executed.some((e) => e.sql.includes('UPDATE jobs SET status ='))).toBe(false);

        // Final payment covering the remaining 1,325 net -> totalNet = 48,675 >= 48,675 -> closes!
        await recordPaydayManual(mockDb, {
            jobId: 'job_mp_deductions',
            payDate: '2026-11-30',
            pocketId: 'pocket_1',
            mode: 'quick',
            netAmount: 1325
        });

        expect(executed.some((e) => e.sql.includes('UPDATE jobs SET status =') && e.params?.includes('archived'))).toBe(true);
    });
});
