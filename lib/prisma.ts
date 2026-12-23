import { PrismaClient } from "../app/generated/prisma/client";
import { PrismaPg } from "@prisma/adapter-pg";

const globalForPrisma = globalThis as typeof globalThis & {
  prisma?: PrismaClient;
};

function createClient() {
  const adapter = new PrismaPg({ connectionString: process.env.DATABASE_URL });
  return new PrismaClient({ adapter });
}

// Next.js can retain a client from before the media ordering migration across hot reloads.
const cached = globalForPrisma.prisma;
const prisma = cached?.media.fields.position ? cached : createClient();

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.prisma = prisma;
  if (cached && cached !== prisma) void cached.$disconnect();
}

export default prisma;
