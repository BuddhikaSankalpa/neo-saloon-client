import { ZodError } from "zod";

export function getFirstError(error: ZodError): string {
    return error.issues[0]?.message ?? "Invalid request data";
}