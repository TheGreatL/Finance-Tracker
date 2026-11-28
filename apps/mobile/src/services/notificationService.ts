import * as Notifications from 'expo-notifications';
import type { SQLiteDatabase } from 'expo-sqlite';
import { Platform } from 'react-native';
import { getActiveLoans, getEffectiveNextDueDate } from './loanService';

export const NOTIFICATION_CHANNELS = {
    DEFAULT: 'default',
    LOAN_REMINDERS: 'loan-reminders',
    SUBSCRIPTION_REMINDERS: 'subscription-reminders',
    SALARY_ALERTS: 'salary-alerts'
} as const;

export type NotificationChannelId = (typeof NOTIFICATION_CHANNELS)[keyof typeof NOTIFICATION_CHANNELS];

// Set default notification behavior when app is in foreground
try {
    Notifications.setNotificationHandler({
        handleNotification: async () => ({
            shouldShowAlert: true,
            shouldPlaySound: true,
            shouldSetBadge: false,
            shouldShowBanner: true,
            shouldShowList: true,
            priority: Notifications.AndroidNotificationPriority?.HIGH ?? 4
        })
    });
} catch (handlerErr) {
    console.warn('Could not initialize foreground notification handler:', handlerErr);
}

/**
 * Calculates a reminder trigger 3 days before the due date at 9:00 AM.
 * Returns null if the trigger timestamp is already in the past.
 */
export function calculateNotificationTrigger(dueDateStr: string, referenceDate: Date = new Date()): Date | null {
    if (!dueDateStr) return null;

    // Parse YYYY-MM-DD
    const parts = dueDateStr.split('-').map((p) => parseInt(p, 10));
    if (parts.length < 3 || isNaN(parts[0]) || isNaN(parts[1]) || isNaN(parts[2])) {
        return null;
    }

    // year, monthIndex (0-based), day
    const due = new Date(parts[0], parts[1] - 1, parts[2], 9, 0, 0, 0);

    // 3 days before
    const trigger = new Date(due);
    trigger.setDate(trigger.getDate() - 3);

    if (trigger.getTime() <= referenceDate.getTime()) {
        return null;
    }

    return trigger;
}

export function formatReminderBody(details: { title: string; monthlyPayment: number; dueDate: string; institutionName: string }): string {
    return `₱${details.monthlyPayment.toLocaleString()} is due in 3 days (${details.dueDate}) on ${details.institutionName}.`;
}

/**
 * Calculates a reminder trigger N days (default 1 day) before a subscription's next_billing_date at 9:00 AM.
 * Returns null if the trigger timestamp is already in the past.
 */
export function calculateSubscriptionReminderTrigger(
    nextBillingDateStr: string,
    daysBefore: number = 1,
    referenceDate: Date = new Date()
): Date | null {
    if (!nextBillingDateStr) return null;

    const parts = nextBillingDateStr.split('-').map((p) => parseInt(p, 10));
    if (parts.length < 3 || isNaN(parts[0]) || isNaN(parts[1]) || isNaN(parts[2])) {
        return null;
    }

    const due = new Date(parts[0], parts[1] - 1, parts[2], 9, 0, 0, 0);
    const trigger = new Date(due);
    trigger.setDate(trigger.getDate() - Math.max(0, daysBefore));

    if (trigger.getTime() <= referenceDate.getTime()) {
        return null;
    }

    return trigger;
}

export function formatSubscriptionReminderBody(details: {
    serviceName: string;
    amount: number;
    nextBillingDate: string;
    pocketLabel: string;
    daysBefore?: number;
}): string {
    const days = details.daysBefore ?? 1;
    const whenLabel = days === 1 ? 'tomorrow' : `in ${days} days`;
    return `₱${details.amount.toLocaleString()} for ${details.serviceName} will be charged ${whenLabel} (${details.nextBillingDate}) from ${details.pocketLabel}.`;
}

/**
 * Safely bounds any non-interactive async promise with a timeout so native device calls never hang indefinitely.
 */
export async function withTimeout<T>(promise: Promise<T>, ms: number = 5000, fallback: T): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([
            promise,
            new Promise<T>((resolve) => {
                timer = setTimeout(() => resolve(fallback), ms);
            })
        ]);
    } finally {
        if (timer !== undefined) {
            clearTimeout(timer);
        }
    }
}

/**
 * Ensures all HIGH-importance Android notification channels exist.
 * Must be called BEFORE requesting POST_NOTIFICATIONS on Android 13+ so the OS dialog is shown.
 */
export async function ensureAndroidNotificationChannels(): Promise<void> {
    if (Platform.OS !== 'android') return;

    const importance = Notifications.AndroidImportance?.HIGH ?? 4;
    const baseConfig = {
        importance,
        vibrationPattern: [0, 250, 250, 250],
        lightColor: '#18342B',
        enableVibrate: true,
        showBadge: true
    };

    try {
        await withTimeout(
            Promise.all([
                Notifications.setNotificationChannelAsync(NOTIFICATION_CHANNELS.DEFAULT, {
                    name: 'General Alerts',
                    ...baseConfig
                }),
                Notifications.setNotificationChannelAsync(NOTIFICATION_CHANNELS.LOAN_REMINDERS, {
                    name: 'Loan Payment Reminders',
                    ...baseConfig
                }),
                Notifications.setNotificationChannelAsync(NOTIFICATION_CHANNELS.SUBSCRIPTION_REMINDERS, {
                    name: 'Subscription Billing Alerts',
                    ...baseConfig
                }),
                Notifications.setNotificationChannelAsync(NOTIFICATION_CHANNELS.SALARY_ALERTS, {
                    name: 'Payday & Income Alerts',
                    ...baseConfig
                })
            ]),
            5000,
            undefined
        );
    } catch (err) {
        console.warn('Failed to configure Android notification channels:', err);
    }
}

/**
 * Builds the immediate notification trigger for the current platform.
 * On Android, passing { channelId } routes immediate notifications through the target HIGH-importance channel.
 */
function getImmediateTrigger(channelId: NotificationChannelId = NOTIFICATION_CHANNELS.DEFAULT): Notifications.NotificationTriggerInput {
    return Platform.OS === 'android' ? ({ channelId } as any) : null;
}

/**
 * Requests local notification permissions from the user.
 * Creates Android channels first (required on Android 13+) and never times out while awaiting user interaction on the OS prompt.
 */
export async function requestNotificationPermissions(): Promise<boolean> {
    if (Platform.OS === 'web') return false;

    try {
        await ensureAndroidNotificationChannels();

        const existing = await withTimeout(Notifications.getPermissionsAsync(), 5000, null);
        let finalStatus = existing?.status;

        if (finalStatus !== 'granted') {
            const requested = await Notifications.requestPermissionsAsync();
            finalStatus = requested?.status;
        }

        return finalStatus === 'granted';
    } catch (err) {
        console.warn('Failed to request notification permissions:', err);
        return false;
    }
}

/**
 * Dispatches an immediate local push notification to the device tray.
 */
export async function sendLocalNotification(input: {
    title: string;
    body: string;
    data?: Record<string, any>;
    channelId?: NotificationChannelId;
}): Promise<string | null> {
    const hasPermission = await requestNotificationPermissions();
    if (!hasPermission) {
        return null;
    }

    try {
        const channelId = input.channelId ?? NOTIFICATION_CHANNELS.DEFAULT;
        const dispatchPromise = Notifications.scheduleNotificationAsync({
            content: {
                title: input.title,
                body: input.body,
                data: input.data ?? {},
                sound: true
            },
            trigger: getImmediateTrigger(channelId)
        });

        return await withTimeout(dispatchPromise, 5000, null);
    } catch (err) {
        console.warn('Failed to send local notification:', err);
        return null;
    }
}

/**
 * Schedules a local notification 3 days before the loan payment due date at 9:00 AM.
 * Returns the notification identifier string, or null if permissions were denied or due date is too soon.
 */
export async function scheduleLoanReminder(
    loan: {
        id: string;
        title: string;
        monthly_payment: number;
        due_date: string;
        institution_name: string;
    },
    referenceDate: Date = new Date()
): Promise<string | null> {
    const triggerDate = calculateNotificationTrigger(loan.due_date, referenceDate);
    if (!triggerDate) {
        return null;
    }

    const hasPermission = await requestNotificationPermissions();
    if (!hasPermission) {
        return null;
    }

    try {
        const schedulingPromise = Notifications.scheduleNotificationAsync({
            content: {
                title: `Loan Payment Due Soon: ${loan.title}`,
                body: formatReminderBody({
                    title: loan.title,
                    monthlyPayment: loan.monthly_payment,
                    dueDate: loan.due_date,
                    institutionName: loan.institution_name
                }),
                data: { loanId: loan.id, dueDate: loan.due_date },
                sound: true
            },
            trigger: {
                type: Notifications.SchedulableTriggerInputTypes?.DATE ?? 'date',
                date: triggerDate,
                channelId: Platform.OS === 'android' ? NOTIFICATION_CHANNELS.LOAN_REMINDERS : undefined
            } as any
        });

        return await withTimeout(schedulingPromise, 5000, null);
    } catch (err) {
        console.warn('Failed to schedule local notification for loan:', err);
        return null;
    }
}

/**
 * Schedules a local reminder 1 day (or days_before) prior to a subscription's next billing date.
 */
export async function scheduleSubscriptionReminder(
    sub: {
        id: string;
        service_name: string;
        amount: number;
        next_billing_date: string;
        pocket_label: string;
        days_before?: number;
    },
    referenceDate: Date = new Date()
): Promise<string | null> {
    const triggerDate = calculateSubscriptionReminderTrigger(sub.next_billing_date, sub.days_before ?? 1, referenceDate);
    if (!triggerDate) {
        return null;
    }

    const hasPermission = await requestNotificationPermissions();
    if (!hasPermission) {
        return null;
    }

    try {
        const schedulingPromise = Notifications.scheduleNotificationAsync({
            content: {
                title: `Upcoming Subscription: ${sub.service_name}`,
                body: formatSubscriptionReminderBody({
                    serviceName: sub.service_name,
                    amount: sub.amount,
                    nextBillingDate: sub.next_billing_date,
                    pocketLabel: sub.pocket_label,
                    daysBefore: sub.days_before ?? 1
                }),
                data: { subscriptionId: sub.id, nextBillingDate: sub.next_billing_date },
                sound: true
            },
            trigger: {
                type: Notifications.SchedulableTriggerInputTypes?.DATE ?? 'date',
                date: triggerDate,
                channelId: Platform.OS === 'android' ? NOTIFICATION_CHANNELS.SUBSCRIPTION_REMINDERS : undefined
            } as any
        });

        return await withTimeout(schedulingPromise, 5000, null);
    } catch (err) {
        console.warn('Failed to schedule subscription reminder:', err);
        return null;
    }
}

/**
 * Fires an immediate payment confirmation alert right after a subscription is automatically deducted.
 */
export async function sendSubscriptionPaymentConfirmation(charge: {
    service_name: string;
    amount: number;
    pocket_label: string;
    cycles?: number;
}): Promise<string | null> {
    const cycleSuffix = charge.cycles && charge.cycles > 1 ? ` (${charge.cycles} cycles caught up)` : '';

    return sendLocalNotification({
        title: `Subscription Paid: ${charge.service_name}`,
        body: `₱${charge.amount.toLocaleString()} was automatically deducted from ${charge.pocket_label}${cycleSuffix}.`,
        data: { type: 'subscription_paid', serviceName: charge.service_name },
        channelId: NOTIFICATION_CHANNELS.SUBSCRIPTION_REMINDERS
    });
}

/**
 * Fires an immediate alert when a paycheck is deposited.
 */
export async function sendSalaryDepositNotification(details: {
    jobId: string;
    jobTitle: string;
    companyName: string;
    netAmount: number;
    pocketName: string;
    payDate: string;
}): Promise<string | null> {
    const formattedNet = details.netAmount.toLocaleString('en-US', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    });

    return sendLocalNotification({
        title: `Payday Deposited: ${details.companyName}`,
        body: `Net salary of ₱${formattedNet} for ${details.jobTitle} has been deposited to ${details.pocketName}.`,
        data: { type: 'salary_deposit', jobId: details.jobId, payDate: details.payDate },
        channelId: NOTIFICATION_CHANNELS.SALARY_ALERTS
    });
}

/**
 * Fires an immediate alert when a variable-salary payday is ready for confirmation.
 */
export async function sendSalaryDueNotification(details: {
    jobId: string;
    jobTitle: string;
    companyName: string;
    payDate: string;
    pocketId: string;
}): Promise<string | null> {
    return sendLocalNotification({
        title: `Payday Due: Confirm Salary for ${details.companyName}`,
        body: `Your paycheck for ${details.jobTitle} is ready. Record your actual earnings and attendance adjustments.`,
        data: { type: 'salary_due', jobId: details.jobId, payDate: details.payDate, pocketId: details.pocketId },
        channelId: NOTIFICATION_CHANNELS.SALARY_ALERTS
    });
}

/**
 * Re-synchronizes OS scheduled reminders for all active subscriptions and active loans.
 * Repairs missing notification IDs (e.g., after permission grant or database restore) while skipping already-scheduled alerts.
 */
export async function resyncScheduledDeviceNotifications(
    db: SQLiteDatabase,
    referenceDate: Date = new Date()
): Promise<{ subscriptionsScheduled: number; loansScheduled: number }> {
    const hasPermission = await requestNotificationPermissions();
    if (!hasPermission) {
        return { subscriptionsScheduled: 0, loansScheduled: 0 };
    }

    const scheduledIds = new Set<string>();
    const scheduledLoanKeys = new Set<string>();

    try {
        if (typeof Notifications.getAllScheduledNotificationsAsync === 'function') {
            const existing = await withTimeout(Notifications.getAllScheduledNotificationsAsync(), 5000, []);
            for (const req of existing || []) {
                if (req.identifier) {
                    scheduledIds.add(req.identifier);
                }
                const data = req.content?.data as Record<string, any> | undefined;
                if (data?.loanId) {
                    const key = data.dueDate ? `${data.loanId}:${data.dueDate}` : String(data.loanId);
                    scheduledLoanKeys.add(key);
                }
            }
        }
    } catch (err) {
        console.warn('Could not read existing scheduled notifications:', err);
    }

    let subscriptionsScheduled = 0;
    let loansScheduled = 0;

    // 1. Ensure active subscriptions have valid OS reminders
    try {
        const activeSubs = await db.getAllAsync<{
            id: string;
            service_name: string;
            amount: number;
            next_billing_date: string;
            reminder_days_before?: number;
            notification_id?: string;
            pocket_name?: string;
            institution_name?: string;
        }>(
            `SELECT s.id, s.service_name, s.amount, s.next_billing_date, s.reminder_days_before,
                    s.notification_id, p.name AS pocket_name, i.name AS institution_name
             FROM subscriptions s
             LEFT JOIN account_pockets p ON s.pocket_id = p.id
             LEFT JOIN institutions i ON p.institution_id = i.id
             WHERE s.status = 'active';`
        );

        for (const sub of activeSubs || []) {
            const alreadyScheduled = Boolean(sub.notification_id && scheduledIds.has(sub.notification_id));
            if (alreadyScheduled) continue;

            const pocketLabel = sub.institution_name ? `${sub.institution_name} • ${sub.pocket_name || 'Wallet'}` : sub.pocket_name || 'Account';

            const notifId = await scheduleSubscriptionReminder(
                {
                    id: sub.id,
                    service_name: sub.service_name,
                    amount: sub.amount,
                    next_billing_date: sub.next_billing_date,
                    pocket_label: pocketLabel,
                    days_before: sub.reminder_days_before ?? 1
                },
                referenceDate
            );

            if (notifId) {
                await db.runAsync('UPDATE subscriptions SET notification_id = ? WHERE id = ?', [notifId, sub.id]);
                scheduledIds.add(notifId);
                subscriptionsScheduled++;
            }
        }
    } catch (err) {
        console.warn('Failed to resync subscription reminders:', err);
    }

    // 2. Ensure active loans have valid OS reminders for their effective next due date
    try {
        const activeLoans = await getActiveLoans(db);
        for (const loan of activeLoans || []) {
            const effectiveDueDate = getEffectiveNextDueDate(loan, referenceDate) || loan.due_date;
            if (!effectiveDueDate) continue;

            const loanKey = `${loan.id}:${effectiveDueDate}`;
            if (scheduledLoanKeys.has(loanKey) || scheduledLoanKeys.has(loan.id)) {
                continue;
            }

            const notifId = await scheduleLoanReminder(
                {
                    id: loan.id,
                    title: loan.title,
                    monthly_payment: loan.monthly_payment,
                    due_date: effectiveDueDate,
                    institution_name: loan.institution_name || loan.lender_name || 'Lending Provider'
                },
                referenceDate
            );

            if (notifId) {
                scheduledLoanKeys.add(loanKey);
                loansScheduled++;
            }
        }
    } catch (err) {
        console.warn('Failed to resync loan reminders:', err);
    }

    return { subscriptionsScheduled, loansScheduled };
}

/**
 * Cancels a scheduled local notification reminder by its ID.
 */
export async function cancelLoanReminder(notificationId: string): Promise<void> {
    if (!notificationId) return;
    try {
        await withTimeout(Notifications.cancelScheduledNotificationAsync(notificationId), 3000, undefined);
    } catch (err) {
        console.warn('Failed to cancel scheduled notification:', notificationId, err);
    }
}
