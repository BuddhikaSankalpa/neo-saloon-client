import prisma from "@/lib/prisma";
import { ServiceCreationRequest } from "@/types/dto/serviceCreationRequest";

export async function createService(body: ServiceCreationRequest) {

    const service = await prisma.service.create({
        data: {
            name: body.name,
            description: body.description,
            price: body.price,
            estimatedTimeInMinutes: body.estimatedTimeInMinutes,
            categories: body.categories,
            status: body.status,
            priorConsultationRequired: body.priorConsultationRequired,

            // Service media
            media: {
                create: body.media.map((media) => ({
                    url: media.url,
                    type: media.type
                }))
            },

            // Service variants
            variants: {
                create: body.variants.map((variant) => ({
                    name: variant.name,
                    price: variant.price,
                    priorConsultationRequired:
                        variant.priorConsultationRequired,

                    // Variant media
                    media: {
                        create: variant.media.map((media) => ({
                            url: media.url,
                            type: media.type
                        }))
                    }
                }))
            }
        },

        // Return created service with relationships
        include: {
            media: true,
            variants: {
                include: {
                    media: true
                }
            }
        }
    });

    return service;
}