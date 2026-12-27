import assert from "node:assert/strict";
import test from "node:test";
import { Qdrant, QdrantError } from "../../lib/qdrant/qdrant.ts";

interface CapturedCall {
    method: string;
    url: string;
    headers: Record<string, string>;
    body: any;
}

function createMockFetch(responder: (call: CapturedCall, index: number) => Response) {
    const calls: CapturedCall[] = [];
    const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
        const call: CapturedCall = {
            method: init?.method ?? "GET",
            url: String(url),
            headers: (init?.headers ?? {}) as Record<string, string>,
            body: init?.body ? JSON.parse(String(init.body)) : undefined,
        };
        calls.push(call);
        return responder(call, calls.length - 1);
    }) as typeof fetch;
    return { fetchImpl, calls };
}

test("createCollection and insertVectorData send proper Qdrant REST payloads with api-key", async () => {
    const { fetchImpl, calls } = createMockFetch(() =>
        new Response(JSON.stringify({ status: "ok", result: true }), { status: 200 })
    );
    const qdrant = new Qdrant("http://localhost:6333/", "secret-key", { fetchImpl });

    await qdrant.createCollection({ collectionName: "docs", vectorSize: 3, distance: "Cosine" });
    await qdrant.insertVectorData({
        collectionName: "docs",
        points: [{ id: 1, vector: [0.1, 0.2, 0.3], payload: { title: "hello" } }],
    });

    assert.equal(calls.length, 2);
    assert.equal(calls[0].method, "PUT");
    assert.equal(calls[0].url, "http://localhost:6333/collections/docs");
    assert.equal(calls[0].headers["api-key"], "secret-key");
    assert.deepEqual(calls[0].body, { vectors: { size: 3, distance: "Cosine" } });

    assert.equal(calls[1].url, "http://localhost:6333/collections/docs/points?wait=true");
    assert.equal(calls[1].body.points[0].id, 1);
});

test("getDataFromQuery performs vector similarity search with score threshold and filter", async () => {
    const { fetchImpl, calls } = createMockFetch(() =>
        new Response(
            JSON.stringify({
                status: "ok",
                result: [{ id: 1, score: 0.94, payload: { text: "matched doc" } }],
            }),
            { status: 200 }
        )
    );
    const qdrant = new Qdrant("http://localhost:6333", "", { fetchImpl });
    const hits = await qdrant.getDataFromQuery({
        collectionName: "docs",
        vector: [0.1, 0.2, 0.3],
        limit: 3,
        scoreThreshold: 0.7,
        filter: { must: [{ key: "lang", match: { value: "en" } }] },
    });

    assert.equal(hits.length, 1);
    assert.equal(hits[0].score, 0.94);
    assert.equal(calls[0].url, "http://localhost:6333/collections/docs/points/search");
    assert.equal(calls[0].body.score_threshold, 0.7);
});

test("getData scrolls points and getDataById retrieves specific IDs", async () => {
    const { fetchImpl, calls } = createMockFetch((call) => {
        if (call.url.endsWith("/scroll")) {
            return new Response(JSON.stringify({ result: { points: [{ id: 1 }, { id: 2 }] } }), { status: 200 });
        }
        return new Response(JSON.stringify({ result: [{ id: 2, payload: { ok: true } }] }), { status: 200 });
    });
    const qdrant = new Qdrant("http://localhost:6333", "", { fetchImpl });

    const all = await qdrant.getData({ collectionName: "docs", limit: 10 });
    const byId = await qdrant.getDataById({ collectionName: "docs", ids: [2] });

    assert.equal(all.length, 2);
    assert.equal(byId[0].id, 2);
    assert.equal(calls[0].url, "http://localhost:6333/collections/docs/points/scroll");
    assert.equal(calls[1].url, "http://localhost:6333/collections/docs/points");
});

test("updateById handles payload-only update and vector+payload upsert, and deleteById deletes cleanly", async () => {
    const { fetchImpl, calls } = createMockFetch(() =>
        new Response(JSON.stringify({ status: "ok", result: { status: "completed" } }), { status: 200 })
    );
    const qdrant = new Qdrant("http://localhost:6333", "", { fetchImpl });

    await qdrant.updateById({ collectionName: "docs", id: 1, payload: { tag: "v2" } });
    await qdrant.updateById({ collectionName: "docs", id: 1, vector: [0.9, 0.1, 0.0], payload: { tag: "v3" } });
    await qdrant.deleteById({ collectionName: "docs", ids: [1] });

    assert.equal(calls[0].url, "http://localhost:6333/collections/docs/points/payload?wait=true");
    assert.equal(calls[1].url, "http://localhost:6333/collections/docs/points?wait=true");
    assert.equal(calls[2].url, "http://localhost:6333/collections/docs/points/delete?wait=true");
});

test("retries transient 503 responses and throws QdrantError immediately on 404", async () => {
    const { fetchImpl, calls } = createMockFetch((call, idx) => {
        if (call.url.includes("flaky") && idx === 0) {
            return new Response("Service Unavailable", { status: 503 });
        }
        if (call.url.includes("missing")) {
            return new Response("Collection not found", { status: 404 });
        }
        return new Response(JSON.stringify({ status: "ok", result: [] }), { status: 200 });
    });
    const qdrant = new Qdrant("http://localhost:6333", "", { fetchImpl, retries: 2, retryDelayMs: 5 });

    const res = await qdrant.getDataById({ collectionName: "flaky", ids: [1] });
    assert.deepEqual(res, []);
    assert.equal(calls.length, 2);

    await assert.rejects(
        () => qdrant.getDataById({ collectionName: "missing", ids: [1] }),
        (err: unknown) => err instanceof QdrantError && err.status === 404
    );
    // 404 must not retry -> total calls = 3
    assert.equal(calls.length, 3);
});
