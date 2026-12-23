// Read-only database inspection. Prints aggregate fingerprints, never record contents.
require("dotenv").config({ quiet: true });
const { Client } = require("pg");
const { readFileSync, readdirSync } = require("node:fs");
const { createHash } = require("node:crypto");

async function main() {
    const client = new Client({ connectionString: process.env.DATABASE_URL, connectionTimeoutMillis:5000 });
    try {
        await client.connect();
        await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
        const report = {};
        const queries = {
            migrations: `SELECT migration_name, finished_at, rolled_back_at, applied_steps_count, checksum FROM _prisma_migrations ORDER BY started_at`,
            enums: `SELECT t.typname, array_agg(e.enumlabel::text ORDER BY e.enumsortorder) labels FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace JOIN pg_enum e ON e.enumtypid=t.oid WHERE n.nspname='public' GROUP BY 1 ORDER BY 1`,
            dependencies: `SELECT t.typname, pg_describe_object(d.classid,d.objid,d.objsubid) dependent FROM pg_depend d JOIN pg_type t ON d.refclassid='pg_type'::regclass AND d.refobjid=t.oid WHERE t.typname IN ('AppointmentStatus','AppointmentStatus_new','AppointmentStatus_old','ServiceStatus') ORDER BY 1,2`,
            indexes: `SELECT tablename,indexname,indexdef FROM pg_indexes WHERE schemaname='public' ORDER BY 1,2`,
            checks: `SELECT conrelid::regclass::text AS table_name,conname,pg_get_constraintdef(oid) definition FROM pg_constraint WHERE connamespace='public'::regnamespace AND contype='c' ORDER BY 1,2`,
        };
        for (const [name, sql] of Object.entries(queries)) report[name] = (await client.query(sql)).rows;
        report.successfulMigrationFilesMatch = report.migrations.filter(m => m.finished_at && !m.rolled_back_at).every(m =>
            createHash("sha256").update(readFileSync(`prisma/migrations/${m.migration_name}/migration.sql`)).digest("hex") === m.checksum);
        report.existingRecords = {};
        const tables = ['User','Product','Media','Service','ServiceVariant','StaffService','Schedule','StaffTimeOff','ConsultationRecord','ConsultationClearance','Appointment','AppointmentService','AppointmentHistory'];
        for (const table of tables) {
            // Exclude only newly added columns to compare all pre-existing data before/after.
            const exclude = table === 'Media' ? ['location','serviceId','variantId'] : table === 'Service' ? ['categories'] : table === 'Appointment' ? ['paymentId'] : [];
            const row = `to_jsonb(t) - ARRAY[${exclude.map(x => `'${x}'`).join(',')}]::text[]`;
            report.existingRecords[table] = (await client.query(`SELECT count(*)::int AS count, md5(coalesce(string_agg((${row})::text, '' ORDER BY (${row})::text),'')) AS fingerprint FROM "${table}" t`)).rows[0];
        }
        const hasPayment = (await client.query(`SELECT 1 FROM information_schema.columns WHERE table_schema='public' AND table_name='Appointment' AND column_name='paymentId'`)).rowCount > 0;
        report.paymentId = hasPayment
            ? { exists: true, duplicateGroups: (await client.query(`SELECT count(*)::int n FROM (SELECT "paymentId" FROM "Appointment" WHERE "paymentId" IS NOT NULL GROUP BY "paymentId" HAVING count(*)>1) d`)).rows[0].n }
            : { exists: false, duplicateGroups: 0 };
        report.migrationFiles = readdirSync('prisma/migrations').filter(n => /^\d/.test(n));
        await client.query("ROLLBACK");
        console.log(JSON.stringify(report, null, 2));
    } finally { await client.end(); }
}
main().catch(error => { console.error(error.code || '', error.message); process.exitCode = 1; });
