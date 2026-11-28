import * as SQLite from 'expo-sqlite';
import { SCHEMA_SQL } from './schema';
import { backfillInitialBalanceTransactions } from '../services/accountService';

let dbInstance: SQLite.SQLiteDatabase | null = null;
let initPromise: Promise<SQLite.SQLiteDatabase> | null = null;

async function runSchemaSetup(db: SQLite.SQLiteDatabase): Promise<void> {
    let needsRebuild = false;

    // 1. Probe if transactions table exists with the required pocket_id column
    try {
        await db.getFirstAsync('SELECT pocket_id FROM transactions LIMIT 1;');
    } catch (err: any) {
        const msg = String(err?.message || err);
        if (msg.includes('no such column')) {
            needsRebuild = true;
        }
    }

    // 2. Probe if account_pockets table exists with the required institution_id column
    try {
        await db.getFirstAsync('SELECT institution_id FROM account_pockets LIMIT 1;');
    } catch (err: any) {
        const msg = String(err?.message || err);
        if (msg.includes('no such column')) {
            needsRebuild = true;
        }
    }

    // 3. Probe if legacy loans table exists without institution_id column
    try {
        await db.getFirstAsync('SELECT institution_id FROM loans LIMIT 1;');
    } catch (err: any) {
        const msg = String(err?.message || err);
        if (msg.includes('no such column')) {
            console.log('[SQLite] Legacy loans table detected without institution_id column. Dropping old table...');
            await db.execAsync(`
        DROP INDEX IF EXISTS idx_loans_institution;
        DROP INDEX IF EXISTS idx_loans_status;
        DROP TABLE IF EXISTS loans;
      `);
        }
    }

    // 4. Check PRAGMA user_version
    try {
        const vResult = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version;');
        if (!vResult || (vResult.user_version ?? 0) < 2) {
            needsRebuild = true;
        }
    } catch {
        // Ignore version read failures
    }

    if (needsRebuild) {
        console.log('[SQLite] Upgrading database to Philippine Banking & Nested Pockets schema (v2)...');
        await db.execAsync(`
      PRAGMA foreign_keys = OFF;
      DROP TABLE IF EXISTS pay_slips;
      DROP TABLE IF EXISTS job_deductions;
      DROP TABLE IF EXISTS jobs;
      DROP TABLE IF EXISTS transactions;
      DROP TABLE IF EXISTS subscriptions;
      DROP TABLE IF EXISTS account_pockets;
      DROP TABLE IF EXISTS institutions;
      DROP TABLE IF EXISTS accounts;
      DROP TABLE IF EXISTS categories;
      DROP TABLE IF EXISTS loans;
      DROP TABLE IF EXISTS chat_messages;
      DROP TABLE IF EXISTS app_notifications;
      DROP TABLE IF EXISTS transaction_deductions;
      DROP TABLE IF EXISTS recurring_rules;
      DROP TABLE IF EXISTS savings_goals;
      DROP TABLE IF EXISTS wishlist_items;
      DROP TABLE IF EXISTS cash_flow_snapshots;
      DROP TABLE IF EXISTS app_settings;
      PRAGMA user_version = 2;
      PRAGMA foreign_keys = ON;
    `);
    }

    await db.execAsync(SCHEMA_SQL);

    // 4. Ensure notes column exists in institutions table without wiping user data
    try {
        await db.getFirstAsync('SELECT notes FROM institutions LIMIT 1;');
    } catch (err: any) {
        const msg = String(err?.message || err);
        if (msg.includes('no such column')) {
            await db.execAsync("ALTER TABLE institutions ADD COLUMN notes TEXT DEFAULT '';");
        }
    }

    // 5. Ensure loans table exists
    try {
        await db.getFirstAsync('SELECT id FROM loans LIMIT 1;');
    } catch (err: any) {
        const msg = String(err?.message || err);
        if (msg.includes('no such table')) {
            await db.execAsync(`
        CREATE TABLE IF NOT EXISTS loans (
          id TEXT PRIMARY KEY,
          lender_type TEXT NOT NULL DEFAULT 'institution' CHECK(lender_type IN ('institution', 'person')),
          lender_name TEXT DEFAULT '',
          institution_id TEXT DEFAULT NULL,
          title TEXT NOT NULL,
          principal_amount REAL DEFAULT NULL,
          processing_fee REAL NOT NULL DEFAULT 0.0,
          total_amount REAL NOT NULL,
          remaining_balance REAL NOT NULL,
          monthly_payment REAL NOT NULL,
          start_date TEXT DEFAULT NULL,
          due_date TEXT NOT NULL,
          term_months INTEGER DEFAULT NULL,
          interest_rate REAL DEFAULT NULL,
          has_interest_cashback INTEGER NOT NULL DEFAULT 0,
          interest_cashback_received REAL NOT NULL DEFAULT 0.0,
          attachment_path TEXT DEFAULT '',
          attachment_name TEXT DEFAULT '',
          status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'paid', 'defaulted')),
          notes TEXT DEFAULT '',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (institution_id) REFERENCES institutions(id) ON DELETE RESTRICT
        );
        CREATE INDEX IF NOT EXISTS idx_loans_institution ON loans(institution_id);
        CREATE INDEX IF NOT EXISTS idx_loans_status ON loans(status);
      `);
        }
    }

    // 5.1 Ensure all comprehensive loan columns exist for existing tables
    try {
        const columns = await db.getAllAsync<{ name: string }>('PRAGMA table_info(loans);');
        const colNames = new Set(columns.map((c) => c.name));

        if (!colNames.has('lender_type')) {
            await db.execAsync("ALTER TABLE loans ADD COLUMN lender_type TEXT NOT NULL DEFAULT 'institution';");
        }
        if (!colNames.has('lender_name')) {
            await db.execAsync("ALTER TABLE loans ADD COLUMN lender_name TEXT DEFAULT '';");
        }
        if (!colNames.has('principal_amount')) {
            await db.execAsync('ALTER TABLE loans ADD COLUMN principal_amount REAL DEFAULT NULL;');
            await db.execAsync('UPDATE loans SET principal_amount = total_amount WHERE principal_amount IS NULL;');
        }
        if (!colNames.has('processing_fee')) {
            await db.execAsync('ALTER TABLE loans ADD COLUMN processing_fee REAL NOT NULL DEFAULT 0.0;');
        }
        if (!colNames.has('start_date')) {
            await db.execAsync('ALTER TABLE loans ADD COLUMN start_date TEXT DEFAULT NULL;');
        }
        if (!colNames.has('term_months')) {
            await db.execAsync('ALTER TABLE loans ADD COLUMN term_months INTEGER DEFAULT NULL;');
        }
        if (!colNames.has('has_interest_cashback')) {
            await db.execAsync('ALTER TABLE loans ADD COLUMN has_interest_cashback INTEGER NOT NULL DEFAULT 0;');
        }
        if (!colNames.has('interest_cashback_received')) {
            await db.execAsync('ALTER TABLE loans ADD COLUMN interest_cashback_received REAL NOT NULL DEFAULT 0.0;');
        }
    } catch (err) {
        console.warn('[SQLite] Error checking/migrating loan columns:', err);
    }

    // 6. Ensure subscriptions table exists
    try {
        await db.getFirstAsync('SELECT id FROM subscriptions LIMIT 1;');
    } catch (err: any) {
        const msg = String(err?.message || err);
        if (msg.includes('no such table')) {
            await db.execAsync(`
        CREATE TABLE IF NOT EXISTS subscriptions (
          id TEXT PRIMARY KEY,
          service_name TEXT NOT NULL,
          service_code TEXT NOT NULL DEFAULT 'custom',
          pocket_id TEXT NOT NULL,
          amount REAL NOT NULL,
          frequency TEXT NOT NULL CHECK(frequency IN ('weekly', 'monthly', 'yearly')),
          start_date TEXT NOT NULL,
          next_billing_date TEXT NOT NULL,
          category TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'paused', 'cancelled')),
          reminder_days_before INTEGER NOT NULL DEFAULT 1,
          notification_id TEXT DEFAULT '',
          notes TEXT DEFAULT '',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (pocket_id) REFERENCES account_pockets(id) ON DELETE RESTRICT
        );
        CREATE INDEX IF NOT EXISTS idx_subscriptions_pocket ON subscriptions(pocket_id);
        CREATE INDEX IF NOT EXISTS idx_subscriptions_status ON subscriptions(status);
        CREATE INDEX IF NOT EXISTS idx_subscriptions_next_billing ON subscriptions(next_billing_date);
      `);
        }
    }

    // 7. Ensure chat_messages table exists
    try {
        await db.getFirstAsync('SELECT id FROM chat_messages LIMIT 1;');
    } catch (err: any) {
        const msg = String(err?.message || err);
        if (msg.includes('no such table')) {
            await db.execAsync(`
        CREATE TABLE IF NOT EXISTS chat_messages (
          id TEXT PRIMARY KEY,
          sender TEXT NOT NULL CHECK(sender IN ('user', 'bot')),
          text TEXT NOT NULL,
          status TEXT DEFAULT 'info',
          source TEXT DEFAULT 'offline' CHECK(source IN ('gemini', 'offline')),
          timestamp TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_chat_messages_created ON chat_messages(created_at);
      `);
        }
    }

    // 8. Ensure app_notifications table exists
    try {
        await db.getFirstAsync('SELECT id FROM app_notifications LIMIT 1;');
    } catch (err: any) {
        const msg = String(err?.message || err);
        if (msg.includes('no such table')) {
            await db.execAsync(`
        CREATE TABLE IF NOT EXISTS app_notifications (
          id TEXT PRIMARY KEY,
          type TEXT NOT NULL,
          title TEXT NOT NULL,
          body TEXT NOT NULL,
          data TEXT DEFAULT '',
          is_read INTEGER NOT NULL DEFAULT 0,
          created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_notifications_created ON app_notifications(created_at DESC);
      `);
        }
    }

    // 9. Ensure jobs table exists
    try {
        await db.getFirstAsync('SELECT id FROM jobs LIMIT 1;');
    } catch (err: any) {
        const msg = String(err?.message || err);
        if (msg.includes('no such table')) {
            await db.execAsync(`
        CREATE TABLE IF NOT EXISTS jobs (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          company_name TEXT NOT NULL,
          employment_type TEXT NOT NULL CHECK(employment_type IN ('full_time', 'part_time', 'freelance', 'contract', 'other')),
          pay_schedule TEXT NOT NULL CHECK(pay_schedule IN ('monthly', 'semi_monthly', 'biweekly', 'weekly', 'one_time', 'multi_payment')),
          pay_day_1 INTEGER NOT NULL,
          pay_day_2 INTEGER DEFAULT NULL,
          payout_date TEXT DEFAULT NULL,
          gross_salary REAL NOT NULL,
          salary_period TEXT NOT NULL DEFAULT 'per_paycheck' CHECK(salary_period IN ('monthly', 'per_paycheck')),
          target_pocket_id TEXT NOT NULL,
          is_variable_salary INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'archived')),
          color TEXT DEFAULT '#4F46E5',
          notes TEXT DEFAULT '',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (target_pocket_id) REFERENCES account_pockets(id) ON DELETE RESTRICT
        );
        CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status);
        CREATE INDEX IF NOT EXISTS idx_jobs_target_pocket ON jobs(target_pocket_id);
      `);
        }
    }

    // 9b. Check if jobs table needs migration for one_time, multi_payment, and payout_date
    try {
        const tableInfo = await db.getFirstAsync<{ sql: string }>("SELECT sql FROM sqlite_master WHERE type='table' AND name='jobs';");
        if (
            tableInfo &&
            (!tableInfo.sql.includes('one_time') || !tableInfo.sql.includes('multi_payment') || !tableInfo.sql.includes('payout_date'))
        ) {
            const jobCols = await db.getAllAsync<{ name: string }>("PRAGMA table_info('jobs');");
            const jobColNames = new Set(jobCols.map((c) => c.name));
            const selectPayoutDate = jobColNames.has('payout_date') ? 'payout_date' : 'NULL';
            const selectIsVariable = jobColNames.has('is_variable_salary') ? 'is_variable_salary' : '0';

            await db.execAsync(`
                PRAGMA foreign_keys = OFF;
                CREATE TABLE IF NOT EXISTS jobs_migration (
                  id TEXT PRIMARY KEY,
                  title TEXT NOT NULL,
                  company_name TEXT NOT NULL,
                  employment_type TEXT NOT NULL CHECK(employment_type IN ('full_time', 'part_time', 'freelance', 'contract', 'other')),
                  pay_schedule TEXT NOT NULL CHECK(pay_schedule IN ('monthly', 'semi_monthly', 'biweekly', 'weekly', 'one_time', 'multi_payment')),
                  pay_day_1 INTEGER NOT NULL,
                  pay_day_2 INTEGER DEFAULT NULL,
                  payout_date TEXT DEFAULT NULL,
                  gross_salary REAL NOT NULL,
                  salary_period TEXT NOT NULL DEFAULT 'per_paycheck' CHECK(salary_period IN ('monthly', 'per_paycheck')),
                  target_pocket_id TEXT NOT NULL,
                  is_variable_salary INTEGER NOT NULL DEFAULT 0,
                  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active', 'archived')),
                  color TEXT DEFAULT '#4F46E5',
                  notes TEXT DEFAULT '',
                  created_at TEXT NOT NULL,
                  updated_at TEXT NOT NULL,
                  FOREIGN KEY (target_pocket_id) REFERENCES account_pockets(id) ON DELETE RESTRICT
                );
                INSERT INTO jobs_migration (id, title, company_name, employment_type, pay_schedule, pay_day_1, pay_day_2, payout_date, gross_salary, salary_period, target_pocket_id, is_variable_salary, status, color, notes, created_at, updated_at)
                  SELECT id, title, company_name, employment_type, pay_schedule, pay_day_1, pay_day_2, ${selectPayoutDate}, gross_salary, salary_period, target_pocket_id, ${selectIsVariable}, status, color, notes, created_at, updated_at FROM jobs;
                DROP TABLE jobs;
                ALTER TABLE jobs_migration RENAME TO jobs;
                CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status);
                CREATE INDEX IF NOT EXISTS idx_jobs_target_pocket ON jobs(target_pocket_id);
                PRAGMA foreign_keys = ON;
            `);
        }
    } catch {
        // Ignore table migration check failure
    }

    // 9c. Ensure jobs table has is_variable_salary column
    try {
        await db.getFirstAsync('SELECT is_variable_salary FROM jobs LIMIT 1;');
    } catch {
        try {
            await db.execAsync('ALTER TABLE jobs ADD COLUMN is_variable_salary INTEGER NOT NULL DEFAULT 0;');
        } catch {
            // Column may already exist
        }
    }

    // 10. Ensure job_deductions table exists
    try {
        await db.getFirstAsync('SELECT id FROM job_deductions LIMIT 1;');
    } catch (err: any) {
        const msg = String(err?.message || err);
        if (msg.includes('no such table')) {
            await db.execAsync(`
        CREATE TABLE IF NOT EXISTS job_deductions (
          id TEXT PRIMARY KEY,
          job_id TEXT NOT NULL,
          name TEXT NOT NULL,
          category TEXT NOT NULL CHECK(category IN ('tax', 'statutory', 'workplace', 'other')),
          amount REAL NOT NULL,
          is_percentage INTEGER NOT NULL DEFAULT 0,
          percentage_rate REAL DEFAULT NULL,
          pay_cutoff TEXT NOT NULL DEFAULT 'both' CHECK(pay_cutoff IN ('both', 'first_cutoff', 'second_cutoff')),
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE
        );
        CREATE INDEX IF NOT EXISTS idx_job_deductions_job ON job_deductions(job_id);
        CREATE INDEX IF NOT EXISTS idx_job_deductions_category ON job_deductions(category);
      `);
        }
    }

    // 10b. Ensure job_deductions has pay_cutoff column
    try {
        await db.getFirstAsync('SELECT pay_cutoff FROM job_deductions LIMIT 1;');
    } catch {
        try {
            await db.execAsync("ALTER TABLE job_deductions ADD COLUMN pay_cutoff TEXT NOT NULL DEFAULT 'both';");
        } catch {
            // Column may already exist or table was just created
        }
    }

    // 11. Ensure pay_slips table exists
    try {
        await db.getFirstAsync('SELECT id FROM pay_slips LIMIT 1;');
    } catch (err: any) {
        const msg = String(err?.message || err);
        if (msg.includes('no such table')) {
            await db.execAsync(`
        CREATE TABLE IF NOT EXISTS pay_slips (
          id TEXT PRIMARY KEY,
          job_id TEXT NOT NULL,
          pocket_id TEXT NOT NULL,
          transaction_id TEXT DEFAULT NULL,
          pay_date TEXT NOT NULL,
          gross_amount REAL NOT NULL,
          total_deductions REAL NOT NULL,
          net_amount REAL NOT NULL,
          deductions_snapshot TEXT NOT NULL DEFAULT '[]',
          basic_pay REAL DEFAULT 0.0,
          overtime_pay REAL DEFAULT 0.0,
          holiday_pay REAL DEFAULT 0.0,
          allowances REAL DEFAULT 0.0,
          undertime_deduction REAL DEFAULT 0.0,
          absence_deduction REAL DEFAULT 0.0,
          earnings_snapshot TEXT DEFAULT NULL,
          status TEXT NOT NULL DEFAULT 'paid' CHECK(status IN ('paid', 'pending', 'skipped')),
          notes TEXT DEFAULT '',
          created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL,
          FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE,
          FOREIGN KEY (pocket_id) REFERENCES account_pockets(id) ON DELETE RESTRICT,
          FOREIGN KEY (transaction_id) REFERENCES transactions(id) ON DELETE SET NULL
        );
        CREATE INDEX IF NOT EXISTS idx_pay_slips_job ON pay_slips(job_id);
        CREATE INDEX IF NOT EXISTS idx_pay_slips_pay_date ON pay_slips(pay_date DESC);
        CREATE INDEX IF NOT EXISTS idx_pay_slips_pocket ON pay_slips(pocket_id);
      `);
        }
    }

    // 11b. Ensure pay_slips has attendance and earnings snapshot columns
    try {
        const slipCols = await db.getAllAsync<{ name: string }>("PRAGMA table_info('pay_slips');");
        const slipColNames = new Set(slipCols.map((c) => c.name));
        if (!slipColNames.has('basic_pay')) {
            await db.execAsync('ALTER TABLE pay_slips ADD COLUMN basic_pay REAL DEFAULT 0.0;');
        }
        if (!slipColNames.has('overtime_pay')) {
            await db.execAsync('ALTER TABLE pay_slips ADD COLUMN overtime_pay REAL DEFAULT 0.0;');
        }
        if (!slipColNames.has('holiday_pay')) {
            await db.execAsync('ALTER TABLE pay_slips ADD COLUMN holiday_pay REAL DEFAULT 0.0;');
        }
        if (!slipColNames.has('allowances')) {
            await db.execAsync('ALTER TABLE pay_slips ADD COLUMN allowances REAL DEFAULT 0.0;');
        }
        if (!slipColNames.has('undertime_deduction')) {
            await db.execAsync('ALTER TABLE pay_slips ADD COLUMN undertime_deduction REAL DEFAULT 0.0;');
        }
        if (!slipColNames.has('absence_deduction')) {
            await db.execAsync('ALTER TABLE pay_slips ADD COLUMN absence_deduction REAL DEFAULT 0.0;');
        }
        if (!slipColNames.has('earnings_snapshot')) {
            await db.execAsync('ALTER TABLE pay_slips ADD COLUMN earnings_snapshot TEXT DEFAULT NULL;');
        }
    } catch (err) {
        console.warn('[SQLite] Error migrating pay_slips columns:', err);
    }

    // 11c. Lift UNIQUE(job_id, pay_date) from pay_slips so multi_payment jobs can log multiple payments per day
    try {
        const paySlipInfo = await db.getFirstAsync<{ sql: string }>("SELECT sql FROM sqlite_master WHERE type='table' AND name='pay_slips';");
        if (paySlipInfo && paySlipInfo.sql.includes('UNIQUE(job_id, pay_date)')) {
            await db.execAsync(`
                PRAGMA foreign_keys = OFF;
                CREATE TABLE IF NOT EXISTS pay_slips_migration (
                  id TEXT PRIMARY KEY,
                  job_id TEXT NOT NULL,
                  pocket_id TEXT NOT NULL,
                  transaction_id TEXT DEFAULT NULL,
                  pay_date TEXT NOT NULL,
                  gross_amount REAL NOT NULL,
                  total_deductions REAL NOT NULL,
                  net_amount REAL NOT NULL,
                  deductions_snapshot TEXT NOT NULL DEFAULT '[]',
                  basic_pay REAL DEFAULT 0.0,
                  overtime_pay REAL DEFAULT 0.0,
                  holiday_pay REAL DEFAULT 0.0,
                  allowances REAL DEFAULT 0.0,
                  undertime_deduction REAL DEFAULT 0.0,
                  absence_deduction REAL DEFAULT 0.0,
                  earnings_snapshot TEXT DEFAULT NULL,
                  status TEXT NOT NULL DEFAULT 'paid' CHECK(status IN ('paid', 'pending', 'skipped')),
                  notes TEXT DEFAULT '',
                  created_at TEXT NOT NULL,
                  updated_at TEXT NOT NULL,
                  FOREIGN KEY (job_id) REFERENCES jobs(id) ON DELETE CASCADE,
                  FOREIGN KEY (pocket_id) REFERENCES account_pockets(id) ON DELETE RESTRICT,
                  FOREIGN KEY (transaction_id) REFERENCES transactions(id) ON DELETE SET NULL
                );
                INSERT INTO pay_slips_migration (
                  id, job_id, pocket_id, transaction_id, pay_date, gross_amount,
                  total_deductions, net_amount, deductions_snapshot, basic_pay,
                  overtime_pay, holiday_pay, allowances, undertime_deduction,
                  absence_deduction, earnings_snapshot, status, notes, created_at, updated_at
                )
                  SELECT
                    id, job_id, pocket_id, transaction_id, pay_date, gross_amount,
                    total_deductions, net_amount, deductions_snapshot, basic_pay,
                    overtime_pay, holiday_pay, allowances, undertime_deduction,
                    absence_deduction, earnings_snapshot, status, notes, created_at, updated_at
                  FROM pay_slips;
                DROP TABLE pay_slips;
                ALTER TABLE pay_slips_migration RENAME TO pay_slips;
                CREATE INDEX IF NOT EXISTS idx_pay_slips_job ON pay_slips(job_id);
                CREATE INDEX IF NOT EXISTS idx_pay_slips_pay_date ON pay_slips(pay_date DESC);
                CREATE INDEX IF NOT EXISTS idx_pay_slips_pocket ON pay_slips(pocket_id);
                PRAGMA foreign_keys = ON;
            `);
        }
    } catch (err) {
        console.warn('[SQLite] Error migrating pay_slips unique constraint:', err);
    }
}

export async function getDatabase(): Promise<SQLite.SQLiteDatabase> {
    if (dbInstance) {
        return dbInstance;
    }

    if (initPromise) {
        return initPromise;
    }

    initPromise = (async () => {
        const db = await SQLite.openDatabaseAsync('finance_tracker.db');
        await runSchemaSetup(db);
        try {
            await backfillInitialBalanceTransactions(db);
        } catch (err) {
            console.warn('[SQLite] Error during backfillInitialBalanceTransactions:', err);
        }
        try {
            await db.runAsync("UPDATE loans SET status = 'paid' WHERE remaining_balance <= 0.009 AND status != 'paid';");
        } catch (err) {
            console.warn('[SQLite] Error healing loan statuses:', err);
        }
        try {
            await db.runAsync(
                `UPDATE jobs 
                 SET status = 'archived', updated_at = ?
                 WHERE status = 'active' 
                   AND pay_schedule = 'one_time'
                   AND id IN (
                       SELECT j.id 
                       FROM jobs j
                       JOIN pay_slips ps ON j.id = ps.job_id
                       WHERE j.status = 'active' AND j.pay_schedule = 'one_time'
                       GROUP BY j.id
                       HAVING COALESCE(SUM(ps.gross_amount), 0) >= (j.gross_salary - 0.01)
                          OR COALESCE(SUM(ps.net_amount), 0) > 0
                   );`,
                [new Date().toISOString()]
            );
        } catch (err) {
            console.warn('[SQLite] Error healing one-time job statuses:', err);
        }
        dbInstance = db;
        return db;
    })();

    return initPromise;
}

export async function closeDatabase(): Promise<void> {
    if (dbInstance) {
        try {
            await dbInstance.closeAsync();
        } catch {
            // Ignore close errors
        }
        dbInstance = null;
        initPromise = null;
    }
}
