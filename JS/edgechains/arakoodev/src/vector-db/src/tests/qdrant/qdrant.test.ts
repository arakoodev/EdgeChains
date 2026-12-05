import { Qdrant, QdrantError } from "../../../../../dist/vector-db/src/index.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";

interface Recorded {
    method?: string;
    url?: string;
    headers: http.IncomingHttpHeaders;
    body: any;
}

// A local stand-in for the Qdrant REST API: records each request and answers
// with whatever the current test queued.
let server: http.Server;
let baseUrl: string;
let requests: Recorded[] = [];
let nextResponse: { status: number; body: any } = { status: 200, body: { result: true } };

beforeAll(async () => {
    server = http.createServer((req, res) => {
        let raw = "";
        req.on("data", (c) => (raw += c));
        req.on("end", () => {
            requests.push({
                method: req.method,
                url: req.url,
                headers: req.headers,
                body: raw ? JSON.parse(raw) : undefined,
            });
            res.writeHead(nextResponse.status, { "Content-Type": "application/json" });
            res.end(JSON.stringify(nextResponse.body));
        });
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => {
    server.close();
});

beforeEach(() => {
    requests = [];
    nextResponse = { status: 200, body: { result: true, status: "ok" } };
});

describe("Qdrant client (REST requests)", () => {
    it("creates a collection with the vector size and distance", async () => {
        const qdrant = new Qdrant({ url: baseUrl + "/" });
        const res = await qdrant.createCollection({
            collectionName: "docs",
            vectorSize: 4,
            distance: "Dot",
        });
        expect(res).toBe(true);
        expect(requests[0].method).toBe("PUT");
        expect(requests[0].url).toBe("/collections/docs");
        expect(requests[0].body).toEqual({ vectors: { size: 4, distance: "Dot" } });
    });

    it("sends the api-key header when an API key is set", async () => {
        const qdrant = new Qdrant({ url: baseUrl, apiKey: "secret" });
        await qdrant.deleteCollection("docs");
        expect(requests[0].method).toBe("DELETE");
        expect(requests[0].headers["api-key"]).toBe("secret");
    });

    it("does not send an api-key header without an API key", async () => {
        const previous = process.env.QDRANT_API_KEY;
        delete process.env.QDRANT_API_KEY;
        const qdrant = new Qdrant({ url: baseUrl });
        await qdrant.deleteCollection("docs");
        expect(requests[0].headers["api-key"]).toBeUndefined();
        if (previous !== undefined) process.env.QDRANT_API_KEY = previous;
    });

    it("encodes the collection name in the path", async () => {
        nextResponse = { status: 200, body: { result: { exists: false } } };
        const qdrant = new Qdrant({ url: baseUrl });
        expect(await qdrant.collectionExists("my docs/v1")).toBe(false);
        expect(requests[0].url).toBe("/collections/my%20docs%2Fv1/exists");
    });

    it("upserts points and waits for the write by default", async () => {
        nextResponse = { status: 200, body: { result: { operation_id: 1, status: "completed" } } };
        const qdrant = new Qdrant({ url: baseUrl });
        const points = [{ id: 1, vector: [0.1, 0.2], payload: { content: "hello" } }];
        const res = await qdrant.upsertPoints({ collectionName: "docs", points });
        expect(res).toEqual({ operation_id: 1, status: "completed" });
        expect(requests[0].method).toBe("PUT");
        expect(requests[0].url).toBe("/collections/docs/points?wait=true");
        expect(requests[0].body).toEqual({ points });
    });

    it("maps search options to the Qdrant request body", async () => {
        nextResponse = {
            status: 200,
            body: { result: [{ id: 2, version: 0, score: 0.9, payload: { content: "x" } }] },
        };
        const qdrant = new Qdrant({ url: baseUrl });
        const filter = { must: [{ key: "lang", match: { value: "en" } }] };
        const hits = await qdrant.search({
            collectionName: "docs",
            vector: [1, 0],
            limit: 3,
            filter,
            scoreThreshold: 0.5,
        });
        expect(hits[0].id).toBe(2);
        expect(requests[0].method).toBe("POST");
        expect(requests[0].url).toBe("/collections/docs/points/search");
        expect(requests[0].body).toEqual({
            vector: [1, 0],
            limit: 3,
            with_payload: true,
            with_vector: false,
            filter,
            score_threshold: 0.5,
        });
    });

    it("gets, deletes and counts points", async () => {
        const qdrant = new Qdrant({ url: baseUrl });
        nextResponse = { status: 200, body: { result: [{ id: 1, payload: {} }] } };
        await qdrant.getPoints({ collectionName: "docs", ids: [1] });
        nextResponse = { status: 200, body: { result: { status: "completed" } } };
        await qdrant.deletePoints({ collectionName: "docs", ids: [1], wait: false });
        nextResponse = { status: 200, body: { result: { count: 7 } } };
        expect(await qdrant.count({ collectionName: "docs" })).toBe(7);

        expect(requests.map((r) => `${r.method} ${r.url}`)).toEqual([
            "POST /collections/docs/points",
            "POST /collections/docs/points/delete?wait=false",
            "POST /collections/docs/points/count",
        ]);
        expect(requests[0].body).toEqual({ ids: [1], with_payload: true, with_vector: false });
        expect(requests[1].body).toEqual({ points: [1] });
        expect(requests[2].body).toEqual({ exact: true });
    });

    it("throws a QdrantError with the status and Qdrant's message", async () => {
        nextResponse = {
            status: 404,
            body: { status: { error: "Not found: Collection `nope` doesn't exist!" } },
        };
        const qdrant = new Qdrant({ url: baseUrl });
        const err = await qdrant.count({ collectionName: "nope" }).catch((e) => e);
        expect(err).toBeInstanceOf(QdrantError);
        expect(err.status).toBe(404);
        expect(err.message).toContain("doesn't exist");
    });

    it("validates arguments before sending a request", async () => {
        const qdrant = new Qdrant({ url: baseUrl });
        await expect(
            qdrant.createCollection({ collectionName: "docs", vectorSize: 0 })
        ).rejects.toThrow("vectorSize");
        await expect(qdrant.upsertPoints({ collectionName: "docs", points: [] })).rejects.toThrow(
            "points"
        );
        await expect(qdrant.deleteCollection("")).rejects.toThrow("collectionName");
        expect(requests).toHaveLength(0);
    });
});

// Runs against a real Qdrant server when QDRANT_URL is set, e.g.
// docker run -p 6333:6333 qdrant/qdrant && QDRANT_URL=http://localhost:6333 npx vitest run qdrant
describe.skipIf(!process.env.QDRANT_URL)("Qdrant client (live server)", () => {
    const collectionName = `edgechains_test_${Date.now()}`;
    const qdrant = new Qdrant();

    afterAll(async () => {
        if (await qdrant.collectionExists(collectionName)) {
            await qdrant.deleteCollection(collectionName);
        }
    });

    it("stores, searches, fetches and deletes vectors", async () => {
        await qdrant.createCollection({ collectionName, vectorSize: 3, distance: "Cosine" });
        expect(await qdrant.collectionExists(collectionName)).toBe(true);

        await qdrant.upsertPoints({
            collectionName,
            points: [
                { id: 1, vector: [1, 0, 0], payload: { content: "apples", lang: "en" } },
                { id: 2, vector: [0, 1, 0], payload: { content: "bananas", lang: "en" } },
                { id: 3, vector: [0.9, 0.1, 0], payload: { content: "mele", lang: "it" } },
            ],
        });
        expect(await qdrant.count({ collectionName })).toBe(3);

        const hits = await qdrant.search({ collectionName, vector: [1, 0, 0], limit: 2 });
        expect(hits.map((h) => h.id)).toEqual([1, 3]);
        expect(hits[0].payload?.content).toBe("apples");

        const english = await qdrant.search({
            collectionName,
            vector: [1, 0, 0],
            limit: 5,
            filter: { must: [{ key: "lang", match: { value: "en" } }] },
        });
        expect(english.map((h) => h.id)).toEqual([1, 2]);

        const records = await qdrant.getPoints({ collectionName, ids: [2, 99] });
        expect(records.map((r) => r.id)).toEqual([2]);

        await qdrant.deletePoints({ collectionName, ids: [1] });
        expect(await qdrant.count({ collectionName })).toBe(2);

        await qdrant.deleteCollection(collectionName);
        expect(await qdrant.collectionExists(collectionName)).toBe(false);
    });
});
