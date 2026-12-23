import test from "node:test";
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

// Real PostgreSQL semantics in memory; never loads .env or DATABASE_URL.
const root = "prisma/migrations";
const failed = "20261212144717_media_location_type_update";
const repair = () => readFile(`${root}/${failed}/migration.sql`, "utf8");

async function beforeRepair() {
    const db = await PGlite.create();
    for (const name of (await readdir(root)).filter(n => /^\d/.test(n)).sort()) {
        if (name === failed) break;
        await db.exec(await readFile(`${root}/${name}/migration.sql`, "utf8"));
    }
    await db.exec(`
        INSERT INTO "User" (id,email,"firstName","lastName",password) VALUES ('u','test@example.com','Test','User','unused');
        INSERT INTO "Product" (id,sku,name,description,price) VALUES ('p','sku','Product','',100);
        INSERT INTO "Media" (id,url,type,"productId") VALUES ('m','https://example.com/image.jpg','IMAGE','p');
        INSERT INTO "Service" (id,name,"durationMinutes","feeMinor",status,"updatedAt") VALUES ('s','Service',30,12345,'ARCHIVED',now());
        INSERT INTO "ServiceVariant" (id,"serviceId",name) VALUES ('v','s','Variant');
        INSERT INTO "StaffService" ("staffId","serviceId") VALUES ('u','s');
        INSERT INTO "Schedule" (key,weekly,exceptions,"updatedAt") VALUES ('business','[]','[]',now());
        INSERT INTO "StaffTimeOff" (id,"staffId","startsAt","endsAt",reason) VALUES ('t','u',now(),now()+interval '1 hour','Leave');
        INSERT INTO "ConsultationRecord" (id,"customerId","recordedById","completedAt","validUntil",approved) VALUES ('c','u','u',now(),now()+interval '1 day',true);
        INSERT INTO "ConsultationClearance" ("consultationId","serviceId") VALUES ('c','s');
        INSERT INTO "Appointment" (id,"customerId","staffId","startsAt","endsAt","reservedUntil",status,"actualStartedAt","actualEndedAt","cancellationReason","idempotencyKey","requestHash","updatedAt")
        SELECT status,'u','u',now(),now()+interval '30 minutes',now()+interval '35 minutes',status::"AppointmentStatus",
            CASE WHEN status IN ('IN_PROGRESS','COMPLETED') THEN now() END,
            CASE WHEN status='COMPLETED' THEN now()+interval '30 minutes' END,
            CASE WHEN status='CANCELLED' THEN 'CUSTOMER_ABSENT' END,status,'hash',now()
        FROM unnest(ARRAY['BOOKED','IN_PROGRESS','COMPLETED','CANCELLED']) AS x(status);
        INSERT INTO "AppointmentService" (id,"appointmentId","serviceId","variantId","consultationId",position,name,"durationMinutes","feeMinor",currency)
            VALUES ('as','BOOKED','s','v','c',0,'Snapshot',30,12345,'LKR');
        INSERT INTO "AppointmentHistory" (id,"appointmentId","actorId",action,after) VALUES ('h','BOOKED','u','BOOKED','{"preserved":true}');
    `);
    return db;
}

const tables = ["User", "Product", "Media", "Service", "ServiceVariant", "StaffService", "Schedule", "StaffTimeOff", "ConsultationRecord", "ConsultationClearance", "Appointment", "AppointmentService", "AppointmentHistory"];
async function snapshot(db: PGlite) {
    const result: Record<string, unknown> = {};
    for (const table of tables) {
        result[table] = (await db.query(`SELECT to_jsonb(t) AS row FROM "${table}" t ORDER BY to_jsonb(t)::text`)).rows;
    }
    return result;
}

test("reproduce 42883 from the old enum-dependent execution check", async () => {
    const db = await beforeRepair();
    try {
        await db.exec(`BEGIN; CREATE TYPE "AppointmentStatus_new" AS ENUM ('PENDING','CANCELLED','COMPLETED','NO_SHOW'); ALTER TABLE "Appointment" ALTER COLUMN status DROP DEFAULT;`);
        await assert.rejects(db.exec(`ALTER TABLE "Appointment" ALTER COLUMN status TYPE "AppointmentStatus_new" USING ('PENDING'::"AppointmentStatus_new")`), { code: "42883" });
        await db.exec("ROLLBACK");
    } finally { await db.close(); }
});

test("full history replays and the repair preserves every original column and workflow check", async () => {
    const db = await beforeRepair();
    try {
        const before = await snapshot(db);
        const constraints = (await db.query(`SELECT conname, pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE connamespace='public'::regnamespace ORDER BY conname`)).rows;
        // Include an enum-dependent partial index absent from the actual database.
        // Keeping the enum identity also preserves custom dependencies unchanged.
        await db.exec(`CREATE INDEX active_appointments_test ON "Appointment" ("staffId") WHERE status IN ('BOOKED','IN_PROGRESS')`);
        await db.exec(await repair());
        const after = await snapshot(db);
        for (const table of tables) {
            const original = before[table] as { row: Record<string, unknown> }[];
            const actual = after[table] as { row: Record<string, unknown> }[];
            const columns = Object.keys(original[0]?.row ?? {});
            assert.deepEqual(actual.map(({ row }) => Object.fromEntries(columns.map(k => [k, row[k]]))), original.map(({ row }) => row), table);
        }
        const afterConstraints = (await db.query(`SELECT conname, pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE connamespace='public'::regnamespace ORDER BY conname`)).rows;
        for (const constraint of constraints) assert.ok(afterConstraints.some(c => JSON.stringify(c) === JSON.stringify(constraint)));
        assert.equal((await db.query<{ n: number }>(`SELECT count(*)::int n FROM pg_indexes WHERE indexname='active_appointments_test'`)).rows[0].n, 1);
        await assert.rejects(db.exec(`UPDATE "Appointment" SET status='IN_PROGRESS' WHERE id='BOOKED'`), { code: "23514" });
        await db.exec(`INSERT INTO "Media" (id,url,type,location) VALUES ('pdf','uploaded.pdf','PDF','SUPABASE')`);
        await db.exec(`UPDATE "Appointment" SET "paymentId"='payment' WHERE id='BOOKED'`);
        await assert.rejects(db.exec(`UPDATE "Appointment" SET "paymentId"='payment' WHERE id='IN_PROGRESS'`), { code: "23505" });
        await db.exec(`INSERT INTO "Payment" (id,amount,"appointmentId") VALUES ('payment',123.45,'BOOKED')`);
        assert.equal((await db.query<{ location: string }>(`SELECT location FROM "Media" WHERE id='m'`)).rows[0].location, "URL");
    } finally { await db.close(); }
});

test("repair accepts the six exact enum types left by the failed attempt", async () => {
    const db = await beforeRepair();
    try {
        const sql = await repair();
        // Execute only enum initialization to reproduce the observed partial state.
        await db.exec(sql.slice(0, sql.indexOf('-- Existing values')) + "COMMIT;");
        await db.exec(`DROP TYPE "MediaLocation"`);
        await db.exec(sql);
        assert.equal((await db.query<{ n: number }>(`SELECT count(*)::int n FROM "Appointment"`)).rows[0].n, 4);
    } finally { await db.close(); }
});

test("duplicate paymentId aborts atomically without deleting or changing records", async () => {
    const db = await beforeRepair();
    try {
        await db.exec(`ALTER TABLE "Appointment" ADD COLUMN "paymentId" TEXT; UPDATE "Appointment" SET "paymentId"='duplicate'`);
        const before = await snapshot(db);
        await assert.rejects(db.exec(await repair()), { code: "23505" });
        await db.exec("ROLLBACK");
        assert.deepEqual(await snapshot(db), before);
        assert.equal((await db.query<{ table_name: string | null }>(`SELECT to_regclass('public."Payment"') AS table_name`)).rows[0].table_name, null);
        assert.equal((await db.query<{ type_name: string | null }>(`SELECT to_regtype('public."MediaLocation"') AS type_name`)).rows[0].type_name, null);
        assert.equal((await db.query<{ n: number }>(`SELECT count(*)::int n FROM pg_enum WHERE enumtypid='"MediaType"'::regtype AND enumlabel='PDF'`)).rows[0].n, 0);
    } finally { await db.close(); }
});

test("unexpected leftover enum definitions fail closed", async () => {
    const db = await beforeRepair();
    try {
        await db.exec(`CREATE TYPE "PaymentStatus" AS ENUM ('UNKNOWN')`);
        await assert.rejects(db.exec(await repair()), /Unexpected existing enum PaymentStatus/);
        await db.exec("ROLLBACK");
        assert.equal((await db.query<{ type_name: string | null }>(`SELECT to_regtype('public."OrderDeliveryStatus"') AS type_name`)).rows[0].type_name, null);
    } finally { await db.close(); }
});
