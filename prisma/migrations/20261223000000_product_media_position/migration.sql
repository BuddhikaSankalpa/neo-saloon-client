ALTER TABLE "Media" ADD COLUMN "position" INTEGER NOT NULL DEFAULT 0;

-- Existing rows have no creation timestamp. Preserve their current physical order.
WITH ranked AS (
    SELECT id, row_number() OVER (PARTITION BY "productId" ORDER BY ctid) - 1 AS ordinal
    FROM "Media" WHERE "productId" IS NOT NULL
)
UPDATE "Media" SET "position" = ranked.ordinal FROM ranked WHERE "Media".id = ranked.id;
