import test from "node:test";
import assert from "node:assert/strict";
import { PGlite } from "@electric-sql/pglite";
import { PGLiteSocketServer } from "@electric-sql/pglite-socket";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../app/generated/prisma/client";
import { NextRequest } from "next/server";
import { SignJWT } from "jose";
import { applyMigrations } from "./helpers/migrations";
import { productChanges, productForm, type Product } from "../../neo-saloon-admin/lib/product-edit";

test("product form preserves untouched values and sends explicit clears", () => {
    const product: Product = { id: "one", sku: "SKU", name: "Name", description: "Description", altNames: ["Alias", ""], stock: 10, status: "ACTIVE", price: 100, compareAt: 120, brand: null, model: "Model", media: [{ url: "https://example.com/a.jpg", type: "IMAGE" }] };
    const form = productForm(product);
    assert.deepEqual(productChanges(product, form), { errors: {}, changes: {} });
    assert.deepEqual(productChanges(product, { ...form, stock: "0", price: "0", compareAt: "", description: "", altNames: "", model: "", media: [] }), {
        errors: {}, changes: { altNames: [], description: "", stock: 0, price: 0, compareAt: null, model: null, media: [] },
    });
    const invalid = productChanges(product, { ...form, stock: "1.5", price: "", compareAt: "-1", media: [{ url: "invalid", type: "IMAGE" }] });
    assert.deepEqual(Object.keys(invalid.errors).sort(), ["compareAt", "media.0.url", "price", "stock"]);
});

// Ephemeral PostgreSQL only; never reads .env or connects to the application database.
test("product update authorization, validation, atomic media and persistence", { timeout: 120000 }, async t => {
    process.env.JOSE_SECRET = "isolated-product-tests-only";
    const db = await PGlite.create();
    const server = new PGLiteSocketServer({ db, host: "127.0.0.1", port: 0, maxConnections: 1 });
    await server.start();
    const client = new PrismaClient({ adapter: new PrismaPg({ connectionString: `postgresql://postgres:postgres@${server.getServerConn()}/postgres`, max: 1 }) });
    (globalThis as unknown as { prisma: PrismaClient }).prisma = client;
    t.after(async () => { await client.$disconnect(); await server.stop(); await db.close(); });
    await applyMigrations(db);
    const { POST, PUT, GET, DELETE } = await import("../app/api/products/route");
    const { GET: permissions } = await import("../app/api/auth/route");
    const makeUser = (role: string, privileges: string[]) => client.user.create({ data: { email: `${role}@example.com`, firstName: "Test", lastName: "User", password: "unused", role, privileges } });
    const editor = await makeUser("CUSTOMER", ["products:edit", "products:read"]);
    const admin = await makeUser("ADMIN", []);
    const staff = await makeUser("STAFF", []);
    async function request(actor: {id: string} | null, body?: unknown, id?: string, method?: string) {
        const token = actor ? await new SignJWT({ id: actor.id }).setProtectedHeader({ alg: "HS256" }).setExpirationTime("1h").sign(new TextEncoder().encode(process.env.JOSE_SECRET)) : "";
        return new NextRequest(`http://localhost/api/products${id ? `?id=${id}` : ""}`, { method: method ?? (body === undefined ? "GET" : "PUT"), headers: { cookie: `login-token=${token}`, "Content-Type": "application/json" }, ...(body === undefined ? {} : {body: JSON.stringify(body)}) });
    }
    const product = await client.product.create({ data: { sku: "SKU-1", name: "First", description: "Original", altNames: ["Alias"], stock: 5, price: 100, compareAt: 120, brand: "Brand", model: "Model", media: { create: { url: "https://example.com/image.jpg", type: "IMAGE" } } } });
    for (const actor of [null, admin, staff]) {
        assert.equal((await PUT(await request(actor, { price: 0 }, product.id))).status, 403);
        assert.deepEqual((await (await permissions(await request(actor))).json()).privileges, []);
    }
    assert.deepEqual((await (await permissions(await request(editor))).json()).privileges, editor.privileges);
    assert.equal((await PUT(await request(editor, {price: 0}))).status, 400);
    assert.equal((await PUT(await request(editor, {}, "missing"))).status, 404);
    for (const body of [{stock: -1}, {stock: 1.5}, {price: -1}, {status: "DISCONTINUED"}, {sku: "x".repeat(51)}, {media: [{url: "bad", type: "IMAGE"}]}]) {
        assert.equal((await PUT(await request(editor, body, product.id))).status, 400);
    }
    assert.equal((await PUT(await request(editor, {stock: 0, price: 0, compareAt: null, brand: null, model: null, description: "", altNames: [], media: []}, product.id))).status, 200);
    let saved = await client.product.findUniqueOrThrow({where: {id: product.id}, include: {media: true}});
    assert.equal(saved.stock, 0); assert.equal(saved.price, 0); assert.equal(saved.compareAt, null);
    assert.equal(saved.brand, null); assert.equal(saved.model, null); assert.equal(saved.description, "");
    assert.deepEqual(saved.altNames, []); assert.deepEqual(saved.media, []); assert.equal(saved.name, "First");
    const media = [{url: "https://example.com/video.mp4", type: "VIDEO"}, {url: "https://example.com/new.jpg", type: "IMAGE"}];
    assert.equal((await PUT(await request(editor, {media, compareAt: 0}, product.id))).status, 200);
    assert.equal((await PUT(await request(editor, {name: "Updated", status: "INACTIVE"}, product.id))).status, 200);
    const list = await (await GET(await request(editor))).json();
    const refreshed = list.products.find((item: {id: string}) => item.id === product.id);
    assert.equal(refreshed.name, "Updated"); assert.equal(refreshed.compareAt, 0); assert.equal(refreshed.media.length, 2);
    await client.product.create({data: {sku: "TAKEN", name: "Other", description: "", price: 1}});
    assert.equal((await PUT(await request(editor, {sku: "TAKEN", media: []}, product.id))).status, 409);
    saved = await client.product.findUniqueOrThrow({where: {id: product.id}, include: {media: true}});
    assert.equal(saved.media.length, 2); assert.equal(saved.sku, "SKU-1");
    await client.user.update({where: {id: editor.id}, data: {privileges: []}});
    assert.equal((await PUT(await request(editor, {price: 20}, product.id))).status, 403);
    await client.user.update({where: {id: editor.id}, data: {privileges: ["products:edit"]}});
    assert.equal((await PUT(await request(editor, {status: "DELETED"}, product.id))).status, 200);
    assert.equal((await PUT(await request(editor, {name: "Cannot restore"}, product.id))).status, 404);

    await t.test("delete requires its own privilege and soft deletion refreshes rows and counts", async () => {
        const target = await client.product.create({ data: {
            sku: "DELETE-TEST", name: "Delete test", description: "Keep all stored details", price: 25,
            media: { create: { url: "https://example.com/keep.jpg", type: "IMAGE" } },
        } });
        for (const actor of [null, admin, staff, editor]) {
            assert.equal((await DELETE(await request(actor, undefined, target.id, "DELETE"))).status, 403);
        }
        await client.user.update({where: {id: editor.id}, data: {privileges: ["products:delete", "products:read"]}});
        assert.equal((await DELETE(await request(editor, undefined, undefined, "DELETE"))).status, 400);
        assert.equal((await DELETE(await request(editor, undefined, "missing", "DELETE"))).status, 404);
        const before = await (await GET(await request(editor))).json();
        assert.equal((await DELETE(await request(editor, undefined, target.id, "DELETE"))).status, 200);
        const retained = await client.product.findUniqueOrThrow({where: {id: target.id}, include: {media: true}});
        assert.equal(retained.status, "DELETED");
        assert.equal(retained.description, "Keep all stored details");
        assert.equal(retained.media.length, 1);
        const after = await (await GET(await request(editor))).json();
        assert.equal(after.pagination.totalCount, before.pagination.totalCount - 1);
        assert.equal(after.products.some((item: {id: string}) => item.id === target.id), false);
        await client.user.update({where: {id: editor.id}, data: {privileges: []}});
        assert.equal((await DELETE(await request(editor, undefined, target.id, "DELETE"))).status, 403);
    });

    await t.test("create with Supabase images and videos, preserve links and roll back failed saves", async t => {
        process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.invalid";
        process.env.SUPABASE_SECRET_KEY = "test-only";
        const { supabase } = await import("../utils/fileHandling");
        t.after(async () => {
            await client.user.update({ where: { id: editor.id }, data: { privileges: [] } });
        });
        const keys = new Set<string>();
        t.mock.method(supabase.storage, "from", () => ({
            createSignedUrl: async (key: string) => ({
                data: { signedUrl: "https://example.invalid/" + key }, error: keys.has(key) ? null : new Error(),
            }),
            upload: async (key: string) => {
                if (key.endsWith("fail.mp4")) return { error: new Error("upload failed") };
                keys.add(key);
                return { error: null };
            },
            remove: async (paths: string[]) => {
                paths.forEach(path => keys.delete(path));
                return { error: null };
            },
        }));
        await client.user.update({ where: { id: editor.id }, data: { privileges: ["products:add", "products:edit", "products:read"] } });
        async function create(sku: string, video = "demo.mp4", type = "video/mp4") {
            const form = new FormData();
            form.append("product", JSON.stringify({sku, name: "Cream", price: 5, stock: 2, description: "", media: []}));
            form.append("files", new File(["image"], "cream.jpg", { type: "image/jpeg" }));
            form.append("files", new File(["video"], video, { type }));
            const auth = await request(editor);
            return POST(new NextRequest(auth.url, { method: "POST", headers: { cookie: auth.headers.get("cookie")! }, body: form }));
        }
        assert.equal((await create("INVALID", "doc.pdf", "application/pdf")).status, 400);
        assert.equal((await create("FAIL", "fail.mp4")).status, 502);
        assert.equal(keys.size, 0);
        assert.equal((await create("MEDIA")).status, 201);
        assert.equal((await create("MEDIA")).status, 409);
        assert.equal(keys.size, 2);
        const list = await (await GET(await request(editor))).json();
        const item: Product = list.products.find((p: Product) => p.sku === "MEDIA");
        assert.deepEqual(item.media.map(m => m.type).sort(), ["IMAGE", "VIDEO"]);
        assert.ok(item.media.every(m => m.url.startsWith("http://localhost/api/media?id=")));
        assert.equal((await PUT(await request(editor, { media: item.media.slice(0, 1) }, item.id))).status, 200);
        const rows = await client.media.findMany({ where: { productId: item.id } });
        assert.equal(rows.length, 1);
        assert.equal(rows[0].id, new URL(item.media[0].url).searchParams.get("id"));
        assert.ok(keys.has(rows[0].url));
        const { GET: getMedia } = await import("../app/api/media/route");
        const response = await getMedia(new NextRequest(item.media[0].url));
        assert.equal(response?.headers.get("location"), "https://example.invalid/" + rows[0].url);
        async function editWithFile(details: object, position?: number) {
            const auth = await request(editor, {}, item.id);
            const form = new FormData();
            form.append("product", JSON.stringify(details));
            if (position !== undefined) form.append("filePosition", String(position));
            form.append("files", new File(["video"], "second.mp4", { type: "video/mp4" }));
            return PUT(new NextRequest(auth.url, { method: "PUT", headers: { cookie: auth.headers.get("cookie")! }, body: form }));
        }
        assert.equal((await editWithFile({ sku: "TAKEN" })).status, 409);
        assert.equal(keys.size, 2);
        assert.equal((await editWithFile({})).status, 200);
        const appended = await client.media.findMany({ where: { productId: item.id } });
        assert.equal(appended.length, 2);
        assert.ok(appended.some(row => row.id === rows[0].id));
        async function reloadMedia() {
            const refreshed = await (await GET(await request(editor))).json();
            return (refreshed.products as Product[]).find(p => p.id === item.id)!.media;
        }
        const reversed = (await reloadMedia()).reverse();
        assert.equal((await PUT(await request(editor, { media: reversed }, item.id))).status, 200);
        assert.deepEqual(await reloadMedia(), reversed.map((m, position) => ({ ...m, position })));
        assert.equal((await editWithFile({ media: reversed }, 1)).status, 200);
        const mixed = await reloadMedia();
        assert.equal(mixed.length, 3);
        assert.equal(mixed[0].url, reversed[0].url);
        assert.equal(mixed[2].url, reversed[1].url);
        assert.equal(mixed[1].type, "VIDEO");
        assert.equal((await editWithFile({ media: [] })).status, 200);
        const replaced = await client.media.findMany({ where: { productId: item.id } });
        assert.equal(replaced.length, 1);
        assert.equal(replaced[0].type, "VIDEO");
        assert.ok(!appended.some(row => row.id === replaced[0].id));
    });

    await t.test("sample seed validates privileges and is repeatable without resetting data", async () => {
        const { seedSampleProducts, sampleProducts } = await import("../lib/sample-products");
        for (const actorEmail of [admin.email, staff.email, editor.email, "missing@example.com"]) {
            await assert.rejects(seedSampleProducts(client, actorEmail), /products:add/);
        }
        await client.user.update({where: {id: editor.id}, data: {privileges: ["products:add"]}});
        const before = await client.product.count();
        const first = await seedSampleProducts(client, editor.email);
        assert.equal(first.created, 5);
        assert.equal(first.skipped, 0);
        assert.equal(first.products.length, 5);
        assert.ok(first.products.every(product => product.status === "ACTIVE"));
        assert.equal(await client.product.count(), before + 5);
        const editedSku = sampleProducts[0].sku;
        await client.product.update({where: {sku: editedSku}, data: {stock: 0, media: {create: {url: "https://example.com/real.jpg", type: "IMAGE"}}}});
        await client.product.update({where: {sku: sampleProducts[1].sku}, data: {status: "DELETED"}});
        const second = await seedSampleProducts(client, editor.email);
        assert.equal(second.created, 0);
        assert.equal(second.skipped, 5);
        assert.equal(await client.product.count(), before + 5);
        const preserved = await client.product.findUniqueOrThrow({where: {sku: editedSku}, include: {media: true}});
        assert.equal(preserved.stock, 0);
        assert.equal(preserved.media[0].url, "https://example.com/real.jpg");
        assert.equal((await client.product.findUniqueOrThrow({where: {sku: sampleProducts[1].sku}})).status, "DELETED");
        await client.user.update({where: {id: editor.id}, data: {status: "BANNED"}});
        await assert.rejects(seedSampleProducts(client, editor.email), /products:add/);
    });
});
