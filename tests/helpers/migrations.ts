import { readFile, readdir } from "node:fs/promises";
import type { PGlite } from "@electric-sql/pglite";

export async function applyMigrations(db: PGlite) {
    const root = "prisma/migrations";
    for (const name of (await readdir(root)).filter(n => /^\d/.test(n)).sort()) {
        await db.exec(await readFile(`${root}/${name}/migration.sql`, "utf8"));
    }
}
