import { readServiceForm, saveServiceUploads } from "@/lib/appointments/service-uploads";
import { requirePrivilege } from "@/lib/appointments/authorization";
import { NextRequest } from "next/server";
import { api, query, type IdContext } from "@/lib/appointments/http";
import { listServices, updateService } from "@/lib/appointments/catalog";
import { idSchema, serviceQuerySchema, serviceUpdateSchema } from "@/types/dto/AppointmentRequests";

export async function GET(request: NextRequest, context: IdContext) {
    return api(request, async user => listServices(user, serviceQuerySchema.parse(query(request)), idSchema.parse((await context.params).id)));
}

export async function PATCH(request: NextRequest, context: IdContext) {
    return api(request, async user => {
        requirePrivilege(user, "services:edit");
        const id = idSchema.parse((await context.params).id);
        const { body, form } = await readServiceForm(request);
        const input = serviceUpdateSchema.parse(body);
        return saveServiceUploads(form, input.variants?.length ?? 0, false, (_, variants) =>
            updateService(user, id, input, variants));
    });
}

export async function DELETE(request: NextRequest, context: IdContext) {
    return api(request, async user => updateService(user, idSchema.parse((await context.params).id), { status: "ARCHIVED", listed: false }));
}
