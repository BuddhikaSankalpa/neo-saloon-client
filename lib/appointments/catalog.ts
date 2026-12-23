import prisma from "@/lib/prisma";
import type { RequestUserType } from "@/types/requestUser";
import { serviceQuerySchema, serviceCreationSchema, serviceUpdateSchema, variantSchema, variantUpdateSchema } from "@/types/dto/AppointmentRequests";
import z from "zod";
import { requirePrivilege } from "./authorization";
import { write } from "./database";
import type { ServiceUpload } from "./service-uploads";
import { ensure } from "./errors";

export async function listServices(user: RequestUserType, input: z.infer<typeof serviceQuerySchema>, id?: string) {
    requirePrivilege(user, input.scope === "all" ? "services:read:all" : "services:read");
    const where = {
        id,
        ...(input.scope === "listed" ? { status: "ACTIVE" as const, listed: true } : {}),
        ...(input.search ? { name: { contains: input.search, mode: "insensitive" as const } } : {}),
    };
    const previewMedia = {
        where: { type: { in: ["IMAGE", "VIDEO"] as ("IMAGE" | "VIDEO")[] } },
        orderBy: [{ position: "asc" as const }, { id: "asc" as const }],
        select: { id: true, type: true, url: true, location: true },
    };
    const [totalCount, services] = await prisma.$transaction([
        prisma.service.count({ where }),
        prisma.service.findMany({
            where,
            include: {
                media: previewMedia,
                variants: {
                    where: input.scope === "listed" ? { active: true } : {},
                    orderBy: { name: "asc" },
                    include: { media: previewMedia },
                },
            },
            orderBy: [{ name: "asc" }, { id: "asc" }],
            take: input.pageSize,
            skip: (input.pageNumber - 1) * input.pageSize,
        }),
    ], { isolationLevel: "RepeatableRead" });
    if (id) { ensure(services[0], 404, "Service not found"); return services[0]; }
    return { services, pagination: { pageNumber: input.pageNumber, pageSize: input.pageSize, totalCount, totalPages: Math.ceil(totalCount / input.pageSize) } };
}

export async function createService(user: RequestUserType, input: z.infer<typeof serviceCreationSchema>, media: ServiceUpload[] = [], variantMedia: ServiceUpload[][] = []) {
    return write(user, async (tx, actor) => {
        requirePrivilege(actor, "services:add");
        const { variants, ...details } = input;
        if (variants?.length) requirePrivilege(actor, "services:edit");
        return tx.service.create({ data: {
            ...details,
            variants: { create: variants?.map((variant, index) => ({
                ...variant, media: { create: variantMedia[index] ?? [] },
            })) },
            media: { create: media },
        } });
    });
}

export async function updateService(user: RequestUserType, id: string, input: z.infer<typeof serviceUpdateSchema>, variantMedia: ServiceUpload[][] = []) {
    return write(user, async (tx, actor) => {
        requirePrivilege(actor, "services:edit");
        const { variants, ...details } = input;
        const changes = variants?.map(({ id, removeMediaIds, mediaOrder, ...details }, index) => ({
            id, removeMediaIds, mediaOrder, details, images: variantMedia[index] ?? [],
        }));
        const existing = changes?.filter(change => change.id) ?? [];
        const existingMedia = existing.some(change => change.images.length || change.mediaOrder)
            ? await tx.media.findMany({
                where: {
                    variantId: { in: existing.flatMap(change => change.id ? [change.id] : []) },
                    type: { in: ["IMAGE", "VIDEO"] },
                    variant: { serviceId: id },
                },
                select: { id: true, variantId: true, position: true },
            })
            : [];
        const create = changes?.filter(change => !change.id).map(({ details, images }) => ({
            ...details, media: { create: images },
        }));
        const update = existing.flatMap(({ id, removeMediaIds, mediaOrder, details, images }) => {
            if (!id) return [];
            const current = existingMedia.filter(item => item.variantId === id);
            const start = current.reduce((next, item) => Math.max(next, item.position + 1), 0);
            let create = images.map((image, index) => ({ ...image, position: start + index }));
            const reorder: { where: { id: string }; data: { position: number } }[] = [];
            if (mediaOrder) {
                const saved = mediaOrder.filter(item => item !== null);
                const expected = current.filter(item => !removeMediaIds?.includes(item.id));
                ensure(mediaOrder.length - saved.length === images.length, 400, "Image order does not match the uploads");
                ensure(saved.length === expected.length && new Set(saved).size === saved.length &&
                    expected.every(item => saved.includes(item.id)), 409, "Variant media changed. Refresh and try again.");
                let nextUpload = 0;
                create = [];
                mediaOrder.forEach((imageId, position) => {
                    if (imageId === null) create.push({ ...images[nextUpload++], position });
                    else reorder.push({ where: { id: imageId }, data: { position } });
                });
            }
            return [{ where: { id }, data: {
                ...details,
                media: {
                    ...(removeMediaIds?.length && { deleteMany: { id: { in: removeMediaIds } } }),
                    create,
                    update: reorder,
                },
            } }];
        });
        return tx.service.update({
            where: { id },
            data: { ...details, ...(variants && { variants: { create, update } }) },
        });
    });
}

export async function createVariant(user: RequestUserType, serviceId: string, input: z.infer<typeof variantSchema>) {
    return write(user, async (tx, actor) => {
        requirePrivilege(actor, "services:edit");
        ensure(await tx.service.findUnique({ where: { id: serviceId } }), 404, "Service not found");
        return tx.serviceVariant.create({ data: { ...input, serviceId } });
    });
}

export async function updateVariant(user: RequestUserType, serviceId: string, id: string, input: z.infer<typeof variantUpdateSchema>) {
    return write(user, async (tx, actor) => {
        requirePrivilege(actor, "services:edit");
        return tx.serviceVariant.update({ where: { id, serviceId }, data: input });
    });
}
