# Migration repair: 20261212144717_media_location_type_update

The corrected migration was applied successfully to the configured local PostgreSQL database (`test`, schema `public`). Prisma reports all 10 migrations applied and no difference between the database and `schema.prisma`.

## Cause and inspected dependencies

All 10 migration SQL files and the current Prisma schema were inspected. The successful `20261013000000_appointment_management` migration creates `Appointment_execution`. PostgreSQL stores its status literals as enum-typed constants, for example:

```sql
status = 'BOOKED'::"AppointmentStatus"
```

The failed migration tried to change the column to a distinct enum type, `AppointmentStatus_new`, while the execution check still referred to the original enum. PostgreSQL reparses dependent constraints when changing a column's type. It could not resolve equality between the new column type and an old-enum constant, producing SQLSTATE `42883`. This was reproduced against isolated PostgreSQL. P3018 reports migration application failure; P3006 reports migration replay failure in the shadow database.

Live catalog inspection confirmed the appointment enum dependencies were its array type, the `Appointment.status` column, its default, and the `Appointment_execution` check. The service enum was used by its array type, `Service.status`, and its default. There were no partial indexes, expression indexes, or user triggers on Appointment or Service. Existing appointment indexes enforce idempotency and support staff/customer/time/history queries; all were preserved.

A type replacement would require dropping enum-dependent checks and partial/expression indexes, dropping the default, converting the values and column type, replacing the enum, restoring the default, and recreating the checks/indexes against the new type inside one transaction. Merely moving or casting the column conversion would not fix the destructive table changes later in the original migration.

## Approved additive approach

The user selected preservation of the current appointment workflow. The repair therefore removes the enum replacement operations altogether. No dependent expression needs to be dropped or recreated: the enum identities, defaults, checks, and indexes remain valid and unchanged. In particular:

- `BOOKED`, `IN_PROGRESS`, and `ARCHIVED` remain valid with their existing meanings. They are not collapsed into `PENDING` or `DISCONTINUED`; the backend still depends on these distinctions. New replacement statuses are not introduced.
- Appointment IDs and every referencing appointment ID remain strings. No primary key is dropped or regenerated.
- Execution timestamps, cancellation reasons, reservation buffers, request hashes, idempotency keys, fee snapshots, service durations, consultation clearances, staff qualifications, schedules, time off, variants, and history remain intact.
- `schema.prisma` restores the appointment models and relations consumed by `lib/appointments`, while retaining the independent order/payment/cart/leave/OTP additions from the originally generated migration. Media variants refer to the existing `ServiceVariant` model rather than introducing a competing Variant table.

## Changes in the corrected SQL

1. A single `BEGIN`/`COMMIT` transaction and a 10-second lock timeout replace separately committed enum sections. Failures roll back the complete attempt; no data-deleting SQL remains.
2. Each expected new enum is created if absent. If a type already exists, its ordered labels must match exactly or the migration aborts. This accommodates the partial changes described below without dropping any types or concealing incompatible definitions.
3. `MediaType.PDF` and `MediaLocation` (`URL`, `SUPABASE`) support the existing upload code. Existing media default to `URL`, preserving their full URLs. Supabase object keys opt in to `SUPABASE`. PDF is first used only after the transaction commits.
4. Media ownership becomes optional and gains nullable service/variant foreign keys. Existing product deletion behavior remains `RESTRICT`; new optional relations use `SET NULL`. Existing media rows and URLs are preserved.
5. Services gain categories with an empty-array default, preserving existing service creation behavior.
6. Appointments gain nullable `paymentId`. The table is locked before a duplicate non-null payment ID check and unique-index creation, preventing a concurrent writer from invalidating the check. Duplicates raise SQLSTATE `23505` and roll back the migration; no payment ownership is guessed and no records are deleted. Multiple null values remain allowed.
7. The independent Order, OrderItem, OrderTotalAdjustment, Payment, AppointmentTotalAdjustment, Leave, Holiday, emailOTP, Cart, and CartItem tables, their indexes, and foreign keys are created. Payment and adjustment appointment references use existing string IDs. As in the incoming schema, `Appointment.paymentId` is a unique scalar; the actual appointment/payment relation is backed by `Payment.appointmentId`.

## Partial database changes found before repair

The failed migration was already marked rolled back in `_prisma_migrations`. Marking it rolled back changed migration metadata, not the physical schema. These six enum types had survived because their `CREATE TYPE` statements ran before the failing enum transaction:

- OrderDeliveryStatus
- PaymentStatus
- PaymentMethod
- ServiceCategory
- LeaveStatus
- OTPType

Their labels matched the expected definitions. No `AppointmentStatus_new` or `AppointmentStatus_old` remained. The original appointment/service columns, primary keys, defaults, indexes, and execution checks were intact. None of the later table rebuilds or drops had occurred. The original `Appointment.paymentId` column did not exist, so there were no pre-existing payment ID duplicates.

## Validation and deployment

- `prisma format`, `prisma validate`, and `prisma generate` succeeded.
- Five isolated migration tests passed: reproduction of 42883; complete successful-history replay with populated legacy data; recovery with the six leftover enums; duplicate-payment rejection with complete rollback; rejection of an unexpected enum definition.
- Preservation testing includes every old appointment status, an archived service, history, consultations, variants, schedules, staff qualifications, fee snapshots, and a custom enum-dependent partial index. It verifies the execution check still rejects an invalid transition.
- Appointment and product integration tests now build their ephemeral databases from the complete migration history instead of outdated handwritten table definitions. All 18 checks passed.
- Four appointment unit tests also passed, for 27 passing checks across the migration, integration, and unit test runs.
- Before deployment, Prisma's live schema diff showed only additive changes and relaxed media ownership.
- `prisma migrate deploy` successfully applied the corrected migration. The previously rolled-back record remains in migration history alongside the new successful attempt.
- `prisma migrate status` reports up to date. `prisma migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code` reports no differences (exit code 0).
- Read-only aggregate fingerprints of all original columns and row counts match before and after deployment: 4 users, 8 products, 6 media records; all appointment-related tables were empty on this database. Every pre-existing CHECK definition is identical. All successfully applied migration file checksums match `_prisma_migrations`, including the corrected migration after deployment. No previously successful migration was edited.
- A post-deployment check found zero duplicate non-null `Appointment.paymentId` groups.

The full TypeScript check still fails in older `controllers/order` and `controllers/services` code: missing order/service DTO modules and incompatible fields such as `customerName`, `price`, and `ServiceStatus.DELETED`. The active appointment backend and new migration tests no longer report schema type errors. These older controllers were not rewritten as part of the migration repair.

Re-run the aggregate, read-only database inspection with:

```powershell
node scripts/inspect-migration-repair.cjs
```

No database reset, data deletion, enum-value remapping, or destructive database change was performed.

The recovery follows [Prisma's failed-migration guidance](https://www.prisma.io/docs/orm/v7/prisma-migrate/workflows/patching-and-hotfixing): inspect partially applied steps, correct the failed migration, and redeploy after it has been marked rolled back.
