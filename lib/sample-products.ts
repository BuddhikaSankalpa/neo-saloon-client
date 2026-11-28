import type { PrismaClient } from "../app/generated/prisma/client";
import ProductCreationRequestSchema from "../types/dto/ProductCreationRequest";

export const sampleProducts = [
  { sku: "SN-SAMPLE-DAILY-SHAMPOO", name: "Daily Shampoo", description: "A gentle shampoo for everyday cleansing.", stock: 40, price: 1800, brand: "Neo Care", model: "Daily Care, 250 ml" },
  { sku: "SN-SAMPLE-HAIR-CONDITIONER", name: "Hair Conditioner", description: "A rinse-out conditioner for soft, manageable hair.", stock: 35, price: 1950, brand: "Neo Care", model: "Smooth Care, 250 ml" },
  { sku: "SN-SAMPLE-FACE-CLEANSER", name: "Face Cleanser", description: "A mild facial wash that removes daily dirt and excess oil.", stock: 30, price: 1600, brand: "Neo Care", model: "Gentle Clean, 150 ml" },
  { sku: "SN-SAMPLE-HAIR-SERUM", name: "Hair Serum", description: "A lightweight finishing serum for shine and frizz control.", stock: 25, price: 2400, brand: "Neo Care", model: "Shine Finish, 50 ml" },
  { sku: "SN-SAMPLE-STYLING-GEL", name: "Styling Gel", description: "A styling gel for flexible hold and everyday definition.", stock: 45, price: 1250, brand: "Neo Care", model: "Flexible Hold, 100 ml" },
].map(product => ProductCreationRequestSchema.parse({ ...product, status: "ACTIVE", media: [] }));

// This operator-run seed uses existing account privileges, never role labels.
// Run only with an account the operator is authorized to act for.
export async function seedSampleProducts(db: Pick<PrismaClient, "$transaction">, actorEmail: string) {
  return db.$transaction(async tx => {
    const actor = await tx.user.findUnique({
      where: { email: actorEmail },
      select: { status: true, privileges: true },
    });
    if (actor?.status !== "ACTIVE" || !actor.privileges.includes("products:add")) {
      throw new Error("Sample seeding requires an active account with products:add.");
    }

    // Skip unique SKUs, including soft-deleted samples. Never reset edits or media.
    const { count } = await tx.product.createMany({
      data: sampleProducts.map(({ media: _media, ...product }) => product),
      skipDuplicates: true,
    });
    const products = await tx.product.findMany({
      where: { sku: { in: sampleProducts.map(product => product.sku) } },
      select: { sku: true, name: true, status: true },
      orderBy: { sku: "asc" },
    });
    return { created: count, skipped: sampleProducts.length - count, products };
  });
}
