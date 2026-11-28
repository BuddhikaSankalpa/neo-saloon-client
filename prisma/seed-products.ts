import "dotenv/config";
import { parseArgs } from "node:util";
import prisma from "../lib/prisma";
import { seedSampleProducts } from "../lib/sample-products";

async function main() {
  const { values } = parseArgs({ options: { "actor-email": { type: "string" } } });
  const actorEmail = values["actor-email"];
  if (!actorEmail) throw new Error("Usage: npm run seed:products -- --actor-email=YOUR_AUTHORIZED_ACCOUNT_EMAIL");
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is not configured. No products were inserted.");
  const result = await seedSampleProducts(prisma, actorEmail);
  console.log(`Sample products: ${result.created} created, ${result.skipped} existing SKUs preserved.`);
  console.table(result.products);
}

main().catch(error => {
  // Do not print connection strings, credentials, or Prisma query details.
  const message = error instanceof Error && !error.name.startsWith("Prisma") ? error.message : "Database operation failed. Check database access and configuration.";
  console.error(message);
  process.exitCode = 1;
}).finally(async () => { await prisma.$disconnect(); });
