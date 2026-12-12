import { ProductStatus, ServiceStatus } from "@/app/generated/prisma/enums";
import prisma from "@/lib/prisma";

export async function retrieveServices(params: any, isPrivileged: boolean) {
	if (isPrivileged) {
		const totalServices = await prisma.service.count({
			where: {
				NOT: {
					status: ServiceStatus.DELETED,
				},
			},
		});
		const totalPages = Math.ceil(totalServices / params.pageSize);

        const services = await prisma.service.findMany({
            skip : (params.pageNumber - 1) * params.pageSize,
            take : params.pageSize,
            include : {
                media : true
            },
            where : {
                NOT : {
                    status : ServiceStatus.DELETED
                }
            }
        })

        return {
            services : services,
            pagination : {
                pageNumber : params.pageNumber,
                pageSize : params.pageSize,
                totalPages : totalPages,
                totalCount : totalServices
            }
        }

	} else {

        const totalServices = await prisma.service.count({
            where : {
                status : ServiceStatus.ACTIVE
            }
        })
        const totalPages = Math.ceil( totalServices / params.pageSize )

        const services = await prisma.service.findMany({
            skip : (params.pageNumber - 1) * params.pageSize,
            take : params.pageSize,
            include : {
                media : true
            },
            where : {
                status : ServiceStatus.ACTIVE
            }
        })

        return {
            services : services,
            pagination : {
                pageNumber : params.pageNumber,
                pageSize : params.pageSize,
                totalPages : totalPages,
                totalCount : totalServices
            }
        }

	}
}
