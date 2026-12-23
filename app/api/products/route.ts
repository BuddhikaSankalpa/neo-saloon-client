import { NextRequest, NextResponse } from "next/server";
import { isPrivileged } from "@/utils/authentication";
import ProductCreationRequestSchema from "@/types/dto/ProductCreationRequest";
import z from "zod";
import prisma from "@/lib/prisma";
import getPaginationInfo from "@/utils/pageInfoRetrieval";
import { ProductStatus } from "@/app/generated/prisma/enums";
import { Prisma } from "@/app/generated/prisma/client";
import ProductUpdateRequestSchema from "@/types/dto/ProductUpdateRequest";


function mediaUrl(request: NextRequest, id: string) {
    return new URL("/api/media?id=" + encodeURIComponent(id), request.nextUrl.origin).href;
}

function productWithMediaUrls<T extends { media: { id: string; location: string; url: string }[] }>(
    request: NextRequest, product: T
) {
    return { ...product, media: product.media.map(item => item.location === "SUPABASE"
        ? { ...item, url: mediaUrl(request, item.id) }
        : item) };
}

//RETREAVE PRODUCTS ----------------------------------------------------------------------
export async function GET(request : NextRequest){

    const params = getPaginationInfo(request)

    const hasPrivilege = await isPrivileged(request , "products:read")

    if(hasPrivilege){
        //All products except DELETED
        const totalProducts = await prisma.product.count(
            {
                where : {
                    NOT : {
                        status : ProductStatus.DELETED
                    }
                }
            }
        )

        const totalPages = Math.ceil( totalProducts / params.pageSize )

        const products = await prisma.product.findMany({
            skip : (params.pageNumber - 1) * params.pageSize,
            take : params.pageSize,
            include : {
                media: { orderBy: [{ position: "asc" }, { id: "asc" }] }
            },
            where : {
                NOT : {
                    status : ProductStatus.DELETED
                }
            }
        })

        return NextResponse.json(
            {
                message : "Products fetched successfully",
                products : products.map(product => productWithMediaUrls(request, product)),
                pagination : {
                    pageNumber : params.pageNumber,
                    pageSize : params.pageSize,
                    totalPages : totalPages,
                    totalCount : totalProducts
                }
            }
        )
    }else{

        const totalProducts = await prisma.product.count(
            {
                where : {
                    status : ProductStatus.ACTIVE
                }
            }
        )
        const totalPages = Math.ceil( totalProducts / params.pageSize )

        const products = await prisma.product.findMany({
            skip : (params.pageNumber - 1) * params.pageSize,
            take : params.pageSize,
            include : {
                media: { orderBy: [{ position: "asc" }, { id: "asc" }] }
            },
            where : {
                status : ProductStatus.ACTIVE
            }
        })

        return NextResponse.json(
            {
                message : "Products fetched successfully",
                products : products.map(product => productWithMediaUrls(request, product)),
                pagination : {
                    pageNumber : params.pageNumber,
                    pageSize : params.pageSize,
                    totalPages : totalPages,
                    totalCount : totalProducts
                }
            }
        )
    }
}




async function readProductRequest(request: NextRequest) {
    if (!request.headers.get("content-type")?.startsWith("multipart/form-data")) {
        return { body: await request.json(), files: [], positions: [] };
    }
    const form = await request.formData();
    const body = JSON.parse(z.string().parse(form.get("product")));
    const files = z.array(z.instanceof(File)).refine(items =>
        items.every(file => file.size > 0 && /^(image|video)\//.test(file.type)) &&
        items.reduce((sum, file) => sum + file.size, 0) <= 50 * 1024 * 1024,
        "Select images and videos up to 50 MB in total."
    ).parse(form.getAll("files"));
    const positions = z.array(z.coerce.number().int().nonnegative()).parse(form.getAll("filePosition"));
    return { body, files, positions };
}

function mediaPositions(count: number, files: File[], positions: number[]) {
    const total = count + files.length;
    const uploads = positions.length ? positions : files.map((_, i) => count + i);
    const taken = new Set(uploads);
    if (uploads.length !== files.length || taken.size !== files.length || uploads.some(p => p >= total)) {
        throw new SyntaxError("Invalid file positions");
    }
    const saved = Array.from({ length: total }, (_, i) => i).filter(i => !taken.has(i));
    return { uploads, saved };
}
async function uploadProductFiles(files: File[], uploaded: string[]) {
    const records: Prisma.MediaCreateWithoutProductInput[] = [];
    if (!files.length) return records;
    const { uploadObject } = await import("@/utils/fileHandling");
    for (const file of files) {
        const record = await uploadObject(file);
        uploaded.push(record.url);
        records.push(record);
    }
    return records;
}

async function handleUploadFailure(error: unknown, uploaded: string[]) {
    if (uploaded.length) {
        const { removeUploads } = await import("@/utils/fileHandling");
        await removeUploads(uploaded);
    }
    if (error instanceof Error && error.name === "FileUploadError") {
        return NextResponse.json({ message: error.message }, { status: 502 });
    }
}
// CREATE PRODUCT ----------------------------------------------------------------------

export async function POST(request : NextRequest){

    const hasPrivilege = await isPrivileged(request , "products:add") 

    if(hasPrivilege){


        const uploaded: string[] = [];
        try {
            const { body, files, positions } = await readProductRequest(request);
            const { media, ...details } = ProductCreationRequestSchema.parse(body);
            const order = mediaPositions(media.length, files, positions);
            const records = [
                ...media.map((item, i) => ({ ...item, position: order.saved[i] })),
                ...(await uploadProductFiles(files, uploaded)).map((item, i) => ({ ...item, position: order.uploads[i] })),
            ];
            await prisma.product.create({ data: { ...details, media: { create: records } } });
            return NextResponse.json({ message: "Product created successfully" }, { status: 201 });
        } catch (error) {
            const failure = await handleUploadFailure(error, uploaded);
            if (failure) return failure;
            if (error instanceof SyntaxError || error instanceof TypeError) {
                return NextResponse.json({ message: "Invalid product or upload data" }, { status: 400 });
            }
            if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
                return NextResponse.json({ message: "Product SKU already exists" }, { status: 409 });
            }
            if(error instanceof z.ZodError){

                return NextResponse.json(
                    {
                        message : error.issues[0]?.message ?? "Invalid input",
                    },
                    {
                        status : 400
                    }
                )

            }

            return NextResponse.json({
                message : "Internal server error",
            },
            {
                status : 500
            })
        }        


        

    }else{        
        return NextResponse.json({message : "You do not have the required privilege to add a product"} , {status : 403})
    }
}




//DELETE PRODUCT ----------------------------------------------------------------------

export async function DELETE(request : NextRequest){

    const hasPrivilege = await isPrivileged(request , "products:delete")

    if(!hasPrivilege){
        return NextResponse.json({message : "You do not have the required privilege to delete a product"} , {status : 403})
    }

    const id = request.nextUrl.searchParams.get("id")

    if(id == null){
        return NextResponse.json({message : "Product id is required"} , {status : 400})
    }
    try{    
        const existingProduct = await prisma.product.findUnique({
            where : {
                id : id
            }
        })

        if(existingProduct == null){
            return NextResponse.json({message : "Product not found"} , {status : 404})
        }

        await prisma.product.update(
            {
                where : {
                    id : id
                },
                data : {
                    status : ProductStatus.DELETED
                }
            }
        )

        return NextResponse.json(
            {
                message : "Product deleted successfully"
            },
            {
                status : 200
            }
        )
    }catch(error){
        return NextResponse.json(
            {
                message : "Internal server error"
            },
            {
                status : 500
            }
        )
    }
}




// UPDATE PRODUCT ----------------------------------------------------------------------

export async function PUT(request : NextRequest){

    const hasPrivilege = await isPrivileged(request , "products:edit")

    if(!hasPrivilege){
        return NextResponse.json({message : "You do not have the required privilege to update a product"} , {status : 403})
    }

    const id = request.nextUrl.searchParams.get("id")

    if(id == null){
        return NextResponse.json({message : "Product id is required"} , {status : 400})
    }

    const uploaded: string[] = [];
    try {
        const { body, files, positions } = await readProductRequest(request);
        const parsedBody = ProductUpdateRequestSchema.parse(body);
        const existingProduct = await prisma.product.findUnique({
            include: { media: true },
            where : {
                id : id
            }
        })

        if(existingProduct == null){
            return NextResponse.json({message : "Product not found"} , {status : 404})
        }

        if(existingProduct.status == ProductStatus.DELETED){
            return NextResponse.json({message : "Product not found"} , {status : 404})
        }

        // Undefined fields are left untouched. Nested media replacement is atomic,
        // including an empty array, and null explicitly clears nullable columns.
        const { media, ...details } = parsedBody;
        const order = mediaPositions(media?.length ?? existingProduct.media.length, files, positions);
        const retained: { where: { id: string }; data: { position: number } }[] = [];
        const additions: Prisma.MediaCreateWithoutProductInput[] = [];
        const available = new Set(existingProduct.media);
        media?.forEach((entry, index) => {
            const position = order.saved[index];
            const match = [...available].find(item => item.type === entry.type &&
                entry.url === (item.location === "SUPABASE" ? mediaUrl(request, item.id) : item.url));
            if (match) {
                available.delete(match);
                retained.push({ where: { id: match.id }, data: { position } });
            } else {
                additions.push({ ...entry, position });
            }
        });
        const newMedia = await uploadProductFiles(files, uploaded);
        const appendAt = existingProduct.media.reduce((next, item) => Math.max(next, item.position + 1), 0);
        newMedia.forEach((item, i) => additions.push({
            ...item, position: media === undefined ? appendAt + i : order.uploads[i],
        }));
        await prisma.product.update({
            where: { id },
            data: {
                ...details,
                media: {
                    deleteMany: media === undefined ? undefined : { id: { in: [...available].map(item => item.id) } },
                    update: retained,
                    create: additions,
                },
            },
        });
        return NextResponse.json(
            {
                message : "Product updated successfully"
            },
            {
                status : 200
            }
        )

    }catch(error){

        const failure = await handleUploadFailure(error, uploaded);
        if (failure) return failure;
        if(error instanceof z.ZodError){
            return NextResponse.json(
                {
                    message : error.issues[0]?.message ?? "Invalid input",
                    issues: error.issues,
                },
                {
                    status : 400
                }
            )
        }

        if (error instanceof SyntaxError) {
            return NextResponse.json({ message: "Invalid JSON request" }, { status: 400 });
        }
        if (error instanceof Prisma.PrismaClientKnownRequestError) {
            if (error.code === "P2002") {
                return NextResponse.json({ message: "A product with this SKU already exists", issues: [{ path: ["sku"], message: "This SKU is already in use" }] }, { status: 409 });
            }
            if (error.code === "P2025") {
                return NextResponse.json({ message: "Product not found" }, { status: 404 });
            }
        }

        console.error(error)

        return NextResponse.json(
            {
                message : "Internal server error"
            },
            {
                status : 500
            }
        )
    }

}
