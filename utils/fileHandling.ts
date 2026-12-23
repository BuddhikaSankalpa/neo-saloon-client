import { MediaLocation, MediaType } from "@/app/generated/prisma/enums";
import prisma from "@/lib/prisma";
import { createClient } from "@supabase/supabase-js";
import { randomUUID } from "crypto";

export function isValidFile(file: FormDataEntryValue | null): boolean {
	if (!file || !(file instanceof File)) {
		return false;
	}

	//check file size is less than 50MB
	if (!file.size || file.size > 50 * 1024 * 1024) {
		return false;
	}

	const isImage = file.type.startsWith("image/");
	const isPdf = file.type === "application/pdf";

	return isImage || isPdf || file.type.startsWith("video/");
}

export const supabase = createClient(
	process.env.NEXT_PUBLIC_SUPABASE_URL || "",
	process.env.SUPABASE_SECRET_KEY || "",
	{
		auth: {
			autoRefreshToken: false,
			persistSession: false,
		},
	},
);

export function getMediaType(file: File): MediaType {
	if (file.type.startsWith("image/")) {
		return MediaType.IMAGE;
	} else if (file.type === "application/pdf") {
		return MediaType.PDF;
	} else if (file.type.startsWith("video/")) {
		return MediaType.VIDEO;
	} else {
		throw new Error("Unknown media type");
	}
}

export class FileUploadError extends Error { name = "FileUploadError"; }

export async function uploadObject(file: File) {
    if (!isValidFile(file)) throw new FileUploadError("Invalid file type or size.");
    const url = randomUUID() + "-" + file.name.replace(/[^a-zA-Z0-9._-]/g, "_");
    const { error } = await supabase.storage.from("media").upload(url, file, {
        contentType: file.type,
        upsert: false,
    });
    if (error) throw new FileUploadError("Could not upload " + file.name);
    return { url, location: MediaLocation.SUPABASE, type: getMediaType(file) };
}

export async function removeUploads(keys: string[]) {
    if (!keys.length) return;
    try {
        const { error } = await supabase.storage.from("media").remove(keys);
        if (error) console.error("Media cleanup failed", error.message);
    } catch {
        console.error("Media cleanup failed");
    }
}

export async function uploadFileToSupabase(file: File) {
    const data = await uploadObject(file);
    try {
        return await prisma.media.create({ data });
    } catch (error) {
        await removeUploads([data.url]);
        throw error;
    }
}
