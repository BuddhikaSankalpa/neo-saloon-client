import type { NextRequest } from "next/server";
import z from "zod";
import { ApiError } from "./errors";

export type ServiceUpload = { url: string; location: "SUPABASE"; type: "IMAGE" | "VIDEO"; position: number };

export async function readServiceForm(request: NextRequest) {
    const form = request.headers.get("content-type")?.startsWith("multipart/form-data")
        ? await request.formData() : null;
    const body: unknown = form ? JSON.parse(z.string().parse(form.get("service"))) : await request.json();
    return { form, body };
}

export async function saveServiceUploads<T>(
    form: FormData | null, variantCount: number, allowServiceMedia: boolean,
    save: (media: ServiceUpload[], variantMedia: ServiceUpload[][]) => Promise<T>,
) {
    const fileArray = z.array(z.instanceof(File));
    const files = fileArray.parse(form?.getAll("files") ?? []);
    const variants = Array.from({ length: variantCount }, (_, index) =>
        fileArray.parse(form?.getAll("variantFiles:" + index) ?? []));
    const fields = new Set(variants.map((_, index) => "variantFiles:" + index));
    for (const key of form?.keys() ?? []) {
        if (key !== "service" && !(key === "files" && allowServiceMedia) && !fields.has(key)) {
            throw new ApiError(400, "Invalid service upload field.");
        }
    }
    const allFiles = [...files, ...variants.flat()];
    if (allFiles.some(file => !file.size) ||
        files.some(file => !/^(image|video)\//.test(file.type)) ||
        variants.some(group => group.some(file => !file.type.startsWith("image/"))) ||
        allFiles.reduce((bytes, file) => bytes + file.size, 0) > 50 * 1024 * 1024) {
        throw new ApiError(400, "Choose images for variants and keep total uploads within 50 MB.");
    }
    if (!allFiles.length) return save([], []);

    const { uploadObject, removeUploads, FileUploadError } = await import("@/utils/fileHandling");
    const uploaded: string[] = [];
    async function upload(group: File[]) {
        const media: ServiceUpload[] = [];
        for (const file of group) {
            const record = await uploadObject(file);
            uploaded.push(record.url);
            media.push({
                url: record.url,
                location: "SUPABASE",
                type: file.type.startsWith("image/") ? "IMAGE" : "VIDEO",
                position: media.length,
            });
        }
        return media;
    }

    try {
        const media = await upload(files);
        const variantMedia = [];
        for (const group of variants) variantMedia.push(await upload(group));
        return await save(media, variantMedia);
    } catch (error) {
        await removeUploads(uploaded);
        if (error instanceof FileUploadError) throw new ApiError(502, error.message);
        throw error;
    }
}
