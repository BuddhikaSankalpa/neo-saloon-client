import { readServiceForm, saveServiceUploads } from "@/lib/appointments/service-uploads";
import { requirePrivilege } from "@/lib/appointments/authorization";
import { NextRequest } from "next/server";
import { api, query } from "@/lib/appointments/http";
import { createService, listServices } from "@/lib/appointments/catalog";
import { serviceQuerySchema, serviceCreationSchema } from "@/types/dto/AppointmentRequests";

export async function GET(request: NextRequest) {
    return api(request, user => listServices(user, serviceQuerySchema.parse(query(request))));
}

export async function POST(request: NextRequest) {
    return api(request, async user => {
        requirePrivilege(user, "services:add");
        const { body, form } = await readServiceForm(request);
        const input = serviceCreationSchema.parse(body);
        if (input.variants?.length) requirePrivilege(user, "services:edit");
        return saveServiceUploads(form, input.variants?.length ?? 0, true, (media, variants) =>
            createService(user, input, media, variants));
    }, 201);
}
