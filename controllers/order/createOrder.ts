
import prisma from "@/lib/prisma";
import { OrderCreationRequest } from "@/types/dto/orderCreationRequest";
import { Prisma, ProductStatus } from "@/app/generated/prisma/client";
import { throws } from "assert";

class OrderError extends Error {
    constructor(
        message: string,
        public statusCode: number = 400
    ) {
        super(message);
        this.name = "OrderError";
    }
}

export async function createOrder (
    orderInfo: OrderCreationRequest,
    userId?: string
)  {
    return await prisma.$transaction(
        async (tx) => {
            if (userId) {
                const userExists = await tx.user.findUnique({
                    where: {
                        id: userId
                    },
                    select: {
                        id: true
                    }
                });

                if (!userExists) {
                    throw new OrderError(
                        "User account not found",
                        404
                    );
                }
            }



            const productIds = orderInfo.orderItems.map(
                item => item.id
            )

            const products = await tx.product.findMany({
                where: {
                    id: {
                        in: productIds
                    }
                },
                select: {
                    id: true,
                    name: true,
                    price: true,
                    compareAt: true,
                    stock: true,
                    status: true
                }
            });

            // Create a Map for O(1) product lookup.
            const productMap = new Map(
                products.map(product => [
                    product.id,
                    product
                ])
            );


            // -----------------------------------------
            // 3. CHECK PRODUCTS AND CALCULATE TOTAL
            // -----------------------------------------

            const validatedItems = orderInfo.orderItems.map(item => {

                const product = productMap.get(item.id);

                if (!product) {
                    throw new OrderError(
                        `Product with ID ${item.id} not found`,
                        404
                    );
                }

                if (product.status !== ProductStatus.ACTIVE) {
                    throw new OrderError(
                        `${product.name} is currently unavailable`
                    );
                }

                if (product.stock < item.qty) {
                    throw new OrderError(
                        `Insufficient stock for ${product.name}`,
                        409
                    );
                }

                // Always use the database price.
                const unitPrice = new Prisma.Decimal(product.price);

                const subtotal = unitPrice.mul(item.qty);

                return {
                    productId: product.id,
                    productName: product.name,
                    quantity: item.qty,
                    compareAtPrice: product.compareAt,
                    unitPrice,
                    subtotal
                };
            });

            // Calculate total using Decimal to avoid
            // JavaScript floating-point precision issues.
            const total = validatedItems.reduce(
                (sum, item) => sum.plus(item.subtotal),
                new Prisma.Decimal(0)
            );


            // -----------------------------------------
            // 4. DEDUCT PRODUCT STOCK
            // -----------------------------------------

            // Conditional atomic updates prevent overselling.
            for (const item of validatedItems) {

                const result = await tx.product.updateMany({
                    where: {
                        id: item.productId,
                        status: ProductStatus.ACTIVE,
                        stock: {
                            gte: item.quantity
                        }
                    },
                    data: {
                        stock: {
                            decrement: item.quantity
                        }
                    }
                });

                if (result.count !== 1) {
                    throw new OrderError(
                        `Stock changed for ${item.productName}. Please try again.`,
                        409
                    );
                }
            }


            // -----------------------------------------
            // 5. CREATE ORDER AND ORDER ITEMS
            // -----------------------------------------

            const order = await tx.order.create({
                data: {
                    customerName: orderInfo.name,
                    addressLine1: orderInfo.addressLine1,
                    addressLine2: orderInfo.addressLine2,
                    city: orderInfo.city,
                    phoneNumber: orderInfo.phoneNumber,
                    postalCode: orderInfo.postalCode,
                    notes: orderInfo.notes,

                    // Attach user only when authenticated.
                    ...(userId && {
                        placedBy: {
                            connect: {
                                id: userId
                            }
                        }
                    }),

                    totalAmount : total,

                    // Nested creation of order items.
                    orderItems: {
                        create: validatedItems.map(item => ({
                            productId: item.productId,
                            name: item.productName,
                            quantity: item.quantity,
                            price: item.unitPrice,
                            compareAt: item.compareAtPrice
                        }))
                    }
                },
                include: {
                    orderItems: true
                }
            });


            // -----------------------------------------
            // 6. RETURN CREATED ORDER
            // -----------------------------------------

            return {
                success: true,
                message: "Order created successfully",
                data: order
            };
        },
        {
            isolationLevel:
                Prisma.TransactionIsolationLevel.Serializable,
            maxWait: 5000,
            timeout: 10000
        }
    );
}
