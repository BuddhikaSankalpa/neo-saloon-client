import { ServiceStatus } from "@/app/generated/prisma/enums";
import prisma from "@/lib/prisma";

export default async function deleteService( serviceId : string ) {

    const existingService = await prisma.service.findUnique({
        where : {
            id : serviceId
        }
    })

    if(!existingService){
        throw new Error("Service not found")
    }

    await prisma.service.update({
        where : {
            id : serviceId
        },
        data : {
            status : ServiceStatus.DELETED
        }
    })
}