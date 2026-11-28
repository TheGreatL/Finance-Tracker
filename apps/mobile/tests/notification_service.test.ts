import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as Notifications from 'expo-notifications';
import {
    NOTIFICATION_CHANNELS,
    calculateNotificationTrigger,
    formatReminderBody,
    calculateSubscriptionReminderTrigger,
    formatSubscriptionReminderBody,
    requestNotificationPermissions,
    sendLocalNotification,
    sendSubscriptionPaymentConfirmation,
    sendSalaryDepositNotification,
    sendSalaryDueNotification,
    resyncScheduledDeviceNotifications
} from '../src/services/notificationService';

describe('notificationService helper calculations', () => {
    it('calculateNotificationTrigger computes exactly 3 days prior at 9:00 AM', () => {
        // Due date: October 30, 2026
        const dueDateStr = '2026-10-30';
        const now = new Date('2026-10-24T08:00:00.000'); // Today is Oct 24

        const trigger = calculateNotificationTrigger(dueDateStr, now);

        expect(trigger).not.toBeNull();
        // 3 days before Oct 30 is Oct 27
        expect(trigger?.getFullYear()).toBe(2026);
        expect(trigger?.getMonth()).toBe(9); // 0-indexed: 9 = October
        expect(trigger?.getDate()).toBe(27);
        expect(trigger?.getHours()).toBe(9);
        expect(trigger?.getMinutes()).toBe(0);
    });

    it('calculateNotificationTrigger returns null if 3-day reminder is already in the past', () => {
        // Due date: Tomorrow (Oct 25), so 3 days prior was Oct 22 (in the past)
        const dueDateStr = '2026-10-25';
        const now = new Date('2026-10-24T08:00:00.000');

        const trigger = calculateNotificationTrigger(dueDateStr, now);
        expect(trigger).toBeNull();
    });

    it('formatReminderBody constructs clear, accurate message', () => {
        const body = formatReminderBody({
            title: 'GLoan',
            monthlyPayment: 2500,
            dueDate: '2026-10-30',
            institutionName: 'GCash'
        });

        expect(body).toContain('₱2,500');
        expect(body).toContain('3 days');
        expect(body).toContain('GCash');
        expect(body).toContain('2026-10-30');
    });

    it('calculateSubscriptionReminderTrigger schedules 1 day before next_billing_date at 9:00 AM', () => {
        const ref = new Date(2026, 10, 10, 8, 0, 0); // Nov 10, 2026
        const trigger = calculateSubscriptionReminderTrigger('2026-11-15', 1, ref);
        expect(trigger).not.toBeNull();
        expect(trigger?.getFullYear()).toBe(2026);
        expect(trigger?.getMonth()).toBe(10);
        expect(trigger?.getDate()).toBe(14);
        expect(trigger?.getHours()).toBe(9);
    });

    it('calculateSubscriptionReminderTrigger returns null when trigger time has already passed', () => {
        const ref = new Date(2026, 10, 14, 10, 0, 0); // Nov 14, 2026 10:00 AM
        const trigger = calculateSubscriptionReminderTrigger('2026-11-15', 1, ref);
        expect(trigger).toBeNull();
    });

    it('formatSubscriptionReminderBody includes amount, billing date, and pocket label', () => {
        const body = formatSubscriptionReminderBody({
            serviceName: 'Netflix',
            amount: 549,
            nextBillingDate: '2026-11-15',
            pocketLabel: 'GCash • Main Wallet',
            daysBefore: 1
        });
        expect(body).toContain('₱549');
        expect(body).toContain('2026-11-15');
        expect(body).toContain('GCash • Main Wallet');
    });
});

describe('notificationService permissions, channels, immediate delivery, and resync', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.useRealTimers();
    });

    afterEach(() => {
        vi.useRealTimers();
    });

    it('creates Android notification channels BEFORE calling requestPermissionsAsync', async () => {
        const callOrder: string[] = [];

        vi.mocked(Notifications.setNotificationChannelAsync).mockImplementation(async (channelId: string) => {
            callOrder.push(`channel:${channelId}`);
            return null as any;
        });
        vi.mocked(Notifications.getPermissionsAsync).mockResolvedValueOnce({
            status: 'undetermined' as any,
            expires: 'never',
            granted: false,
            canAskAgain: true
        });
        vi.mocked(Notifications.requestPermissionsAsync).mockImplementationOnce(async () => {
            callOrder.push('requestPermissions');
            return {
                status: 'granted' as any,
                expires: 'never',
                granted: true,
                canAskAgain: true
            };
        });

        const granted = await requestNotificationPermissions();

        expect(granted).toBe(true);
        const reqIndex = callOrder.indexOf('requestPermissions');
        expect(reqIndex).toBeGreaterThan(0);
        expect(callOrder.slice(0, reqIndex)).toEqual(
            expect.arrayContaining([
                `channel:${NOTIFICATION_CHANNELS.DEFAULT}`,
                `channel:${NOTIFICATION_CHANNELS.LOAN_REMINDERS}`,
                `channel:${NOTIFICATION_CHANNELS.SUBSCRIPTION_REMINDERS}`,
                `channel:${NOTIFICATION_CHANNELS.SALARY_ALERTS}`
            ])
        );
    });

    it('does not prematurely time out after 2000ms while waiting for user interaction on requestPermissionsAsync', async () => {
        vi.useFakeTimers();

        vi.mocked(Notifications.getPermissionsAsync).mockResolvedValueOnce({
            status: 'undetermined' as any,
            expires: 'never',
            granted: false,
            canAskAgain: true
        });

        let resolvePrompt!: (val: any) => void;
        vi.mocked(Notifications.requestPermissionsAsync).mockImplementationOnce(
            () =>
                new Promise((resolve) => {
                    resolvePrompt = resolve;
                })
        );

        const permissionPromise = requestNotificationPermissions();

        // Simulate user taking 4 seconds to read and tap "Allow" on the Android permission dialog
        await vi.advanceTimersByTimeAsync(4000);

        resolvePrompt({
            status: 'granted',
            expires: 'never',
            granted: true,
            canAskAgain: true
        });

        const granted = await permissionPromise;
        expect(granted).toBe(true);
    });

    it('sendSubscriptionPaymentConfirmation passes Android subscription-reminders channelId in trigger', async () => {
        vi.mocked(Notifications.getPermissionsAsync).mockResolvedValueOnce({
            status: 'granted' as any,
            expires: 'never',
            granted: true,
            canAskAgain: true
        });
        vi.mocked(Notifications.scheduleNotificationAsync).mockResolvedValueOnce('sub_confirm_1');

        const id = await sendSubscriptionPaymentConfirmation({
            service_name: 'Netflix',
            amount: 549,
            pocket_label: 'GCash • Balance'
        });

        expect(id).toBe('sub_confirm_1');
        expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledWith(
            expect.objectContaining({
                content: expect.objectContaining({
                    title: 'Subscription Paid: Netflix',
                    sound: true
                }),
                trigger: expect.objectContaining({
                    channelId: NOTIFICATION_CHANNELS.SUBSCRIPTION_REMINDERS
                })
            })
        );
    });

    it('sendLocalNotification, sendSalaryDepositNotification, and sendSalaryDueNotification route to HIGH channels on Android', async () => {
        vi.mocked(Notifications.getPermissionsAsync).mockResolvedValue({
            status: 'granted' as any,
            expires: 'never',
            granted: true,
            canAskAgain: true
        });

        await sendLocalNotification({
            title: 'Test Alert',
            body: 'Body copy'
        });
        expect(Notifications.scheduleNotificationAsync).toHaveBeenLastCalledWith(
            expect.objectContaining({
                content: expect.objectContaining({ title: 'Test Alert', body: 'Body copy', sound: true }),
                trigger: expect.objectContaining({ channelId: NOTIFICATION_CHANNELS.DEFAULT })
            })
        );

        await sendSalaryDepositNotification({
            jobId: 'job_1',
            jobTitle: 'Java Dev',
            companyName: 'CTSI',
            netAmount: 24701.48,
            pocketName: 'Regular Savings',
            payDate: '2026-11-30'
        });
        expect(Notifications.scheduleNotificationAsync).toHaveBeenLastCalledWith(
            expect.objectContaining({
                content: expect.objectContaining({
                    title: 'Payday Deposited: CTSI',
                    sound: true
                }),
                trigger: expect.objectContaining({ channelId: NOTIFICATION_CHANNELS.SALARY_ALERTS })
            })
        );

        await sendSalaryDueNotification({
            jobId: 'job_2',
            jobTitle: 'Freelance Dev',
            companyName: 'Client A',
            payDate: '2026-11-30',
            pocketId: 'pock_1'
        });
        expect(Notifications.scheduleNotificationAsync).toHaveBeenLastCalledWith(
            expect.objectContaining({
                content: expect.objectContaining({
                    title: 'Payday Due: Confirm Salary for Client A',
                    sound: true
                }),
                trigger: expect.objectContaining({ channelId: NOTIFICATION_CHANNELS.SALARY_ALERTS })
            })
        );
    });

    it('resyncScheduledDeviceNotifications schedules missing subscription and loan reminders and avoids duplicates', async () => {
        vi.mocked(Notifications.getPermissionsAsync).mockResolvedValue({
            status: 'granted' as any,
            expires: 'never',
            granted: true,
            canAskAgain: true
        });
        vi.mocked(Notifications.getAllScheduledNotificationsAsync).mockResolvedValueOnce([
            {
                identifier: 'existing_sub_notif',
                content: { title: 'Existing', body: '', data: { subscriptionId: 'sub_already_scheduled' } },
                trigger: null
            } as any,
            {
                identifier: 'existing_loan_notif',
                content: { title: 'Existing Loan', body: '', data: { loanId: 'loan_already_scheduled', dueDate: '2026-12-15' } },
                trigger: null
            } as any
        ]);

        let scheduleCounter = 0;
        vi.mocked(Notifications.scheduleNotificationAsync).mockImplementation(async () => `new_notif_${++scheduleCounter}`);

        const executed: { sql: string; params?: any[] }[] = [];
        const mockDb: any = {
            runAsync: vi.fn(async (sql: string, params?: any[]) => {
                executed.push({ sql, params });
                return { changes: 1 };
            }),
            getAllAsync: vi.fn(async (sql: string) => {
                if (sql.includes('FROM subscriptions')) {
                    return [
                        {
                            id: 'sub_missing',
                            service_name: 'Netflix',
                            amount: 549,
                            next_billing_date: '2026-12-10',
                            reminder_days_before: 1,
                            notification_id: '',
                            status: 'active',
                            pocket_name: 'GCash Balance',
                            institution_name: 'Main'
                        },
                        {
                            id: 'sub_already_scheduled',
                            service_name: 'Spotify',
                            amount: 169,
                            next_billing_date: '2026-12-12',
                            reminder_days_before: 1,
                            notification_id: 'existing_sub_notif',
                            status: 'active',
                            pocket_name: 'GCash Balance',
                            institution_name: 'Main'
                        }
                    ];
                }
                if (sql.includes('FROM loans')) {
                    return [
                        {
                            id: 'loan_missing',
                            title: 'PayLater',
                            monthly_payment: 1200,
                            due_date: '2026-12-15',
                            status: 'active',
                            institution_name: 'TikTok Shop'
                        },
                        {
                            id: 'loan_already_scheduled',
                            title: 'Car Loan',
                            monthly_payment: 15000,
                            due_date: '2026-12-15',
                            status: 'active',
                            institution_name: 'BPI'
                        }
                    ];
                }
                return [];
            })
        };

        const refDate = new Date(2026, 10, 28, 12, 0, 0); // Nov 28, 2026
        const res = await resyncScheduledDeviceNotifications(mockDb, refDate);

        expect(res).toEqual({
            subscriptionsScheduled: 1,
            loansScheduled: 1
        });
        expect(Notifications.scheduleNotificationAsync).toHaveBeenCalledTimes(2);
        // Persisted updated notification_id for Netflix
        const subUpdate = executed.find((e) => e.sql.includes('UPDATE subscriptions SET notification_id'));
        expect(subUpdate).toBeDefined();
        expect(subUpdate?.params).toEqual(['new_notif_1', 'sub_missing']);
    });
});
