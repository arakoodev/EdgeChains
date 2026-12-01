import { afterEach, describe, expect, it, vi } from "vitest";
import { Qdrant } from "../../lib/qdrant/qdrant.js";

describe("Qdrant REST", () => {
    afterEach(() => vi.unstubAllGlobals());

    it("keeps the proxy path and sends the filter and named vector to the query endpoint", async () => {
        const points = [{ id: 7, score: 0.75, payload: { lang: "en" } }];
        const fetch = vi.fn().mockResolvedValue(Response.json({ status: "ok", result: { points } }));
        vi.stubGlobal("fetch", fetch);
        const db = new Qdrant("https://vectors.example/proxy/", "my notes", "test-key");
        const filter = { must: [{ key: "lang", match: { value: "en" } }] };
        expect(await db.query([0.5, 1], { using: "body", filter, limit: 2 })).toEqual(points);
        const [url, init] = fetch.mock.calls[0];
        expect(url).toBe("https://vectors.example/proxy/collections/my%20notes/points/query");
        expect(init.headers["api-key"]).toBe("test-key");
        expect(init.redirect).toBe("error");
        expect(JSON.parse(init.body)).toEqual({ query: [0.5, 1], limit: 2, using: "body", filter, with_payload: true });
    });

    it("waits for writes and supports UUIDs", async () => {
        const fetch = vi.fn().mockResolvedValue(Response.json({ status: "ok", result: true }));
        vi.stubGlobal("fetch", fetch);
        const db = new Qdrant("http://localhost:6333", "notes");
        const id = "104e45b3-8096-446f-bfee-e950c112b45d";
        await db.upsert([{ id, vector: [1, 0] }]);
        expect(fetch.mock.calls[0][0]).toMatch(/\/points\?wait=true$/);
        expect(fetch.mock.calls[0][1].headers["api-key"]).toBeUndefined();
    });

    it("propagates Qdrant's status and refuses lossy point identifiers", async () => {
        const fetch = vi.fn().mockResolvedValue(Response.json({ status: { error: "collection missing" } }, { status: 404 }));
        vi.stubGlobal("fetch", fetch);
        const db = new Qdrant("http://localhost:6333", "notes");
        await expect(db.query([1, 0])).rejects.toThrow("Qdrant POST 404: collection missing");
        await expect(db.deletePoints([Number.MAX_SAFE_INTEGER + 1])).rejects.toThrow(RangeError);
        expect(fetch).toHaveBeenCalledTimes(1);
    });
});
