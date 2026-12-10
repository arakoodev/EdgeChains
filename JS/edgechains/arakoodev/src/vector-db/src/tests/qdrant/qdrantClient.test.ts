import { afterEach, describe, expect, test, vi } from "vitest";
import {
    QdrantClient,
    QdrantDistance,
    QdrantError,
    type QdrantClientConfig,
    type QdrantPoint,
} from "../../lib/qdrant/QdrantClient.js";

const MOCK_HOST = "qdrant.example.com";
const MOCK_PORT = 6333;
const MOCK_API_KEY = "mock-qdrant-api-key";
const BASE_URL = `http://${MOCK_HOST}:${MOCK_PORT}`;

let fetchMock: ReturnType<typeof vi.fn>;

/** Build a minimal Response-like object for the mocked fetch. */
function jsonResponse(body: unknown, status = 200): Response {
    return {
        ok: status >= 200 && status < 300,
        status,
        statusText: status < 300 ? "OK" : "ERROR",
        text: async () => (typeof body === "string" ? body : JSON.stringify(body)),
    } as unknown as Response;
}

function makeClient(overrides: Partial<QdrantClientConfig> = {}): QdrantClient {
    return new QdrantClient({
        host: MOCK_HOST,
        port: MOCK_PORT,
        apiKey: MOCK_API_KEY,
        ...overrides,
    });
}

function lastCall(): { url: string; init: RequestInit; headers: Record<string, string> } {
    const [url, init] = fetchMock.mock.calls[fetchMock.mock.calls.length - 1] as [
        string,
        RequestInit,
    ];
    return { url, init, headers: init.headers as Record<string, string> };
}

describe("QdrantClient", () => {
    afterEach(() => {
        vi.unstubAllGlobals();
        delete process.env.QDRANT_HOST;
        delete process.env.QDRANT_PORT;
        delete process.env.QDRANT_API_KEY;
    });

    describe("constructor", () => {
        test("uses the provided config and builds an http base url", () => {
            const client = makeClient();
            expect(client.host).toBe(MOCK_HOST);
            expect(client.port).toBe(MOCK_PORT);
            expect(client.apiKey).toBe(MOCK_API_KEY);
            expect(client.getBaseUrl()).toBe(BASE_URL);
        });

        test("supports https instances", () => {
            const client = makeClient({ https: true });
            expect(client.getBaseUrl()).toBe(`https://${MOCK_HOST}:${MOCK_PORT}`);
        });

        test("falls back to QDRANT_* environment variables", () => {
            process.env.QDRANT_HOST = "env-host";
            process.env.QDRANT_PORT = "7777";
            process.env.QDRANT_API_KEY = "env-key";
            const client = new QdrantClient();
            expect(client.getBaseUrl()).toBe("http://env-host:7777");
            expect(client.apiKey).toBe("env-key");
        });

        test("defaults to http://localhost:6333 without an api key", () => {
            const client = new QdrantClient();
            expect(client.getBaseUrl()).toBe("http://localhost:6333");
            expect(client.apiKey).toBeUndefined();
        });
    });

    describe("ping", () => {
        test("GETs the server root and returns title and version", async () => {
            fetchMock = vi
                .fn()
                .mockResolvedValue(
                    jsonResponse({ title: "qdrant - vector search engine", version: "1.12.0" })
                );
            vi.stubGlobal("fetch", fetchMock);

            const info = await makeClient().ping();

            expect(info).toEqual({ title: "qdrant - vector search engine", version: "1.12.0" });
            expect(fetchMock).toHaveBeenCalledTimes(1);
            const { url, init, headers } = lastCall();
            expect(url).toBe(`${BASE_URL}/`);
            expect(init.method).toBe("GET");
            expect(headers["api-key"]).toBe(MOCK_API_KEY);
        });
    });

    describe("createCollection", () => {
        test("PUTs the collection with vector size and distance", async () => {
            fetchMock = vi
                .fn()
                .mockResolvedValue(
                    jsonResponse({ result: { status: "acknowledged" }, time: 0.001 })
                );
            vi.stubGlobal("fetch", fetchMock);

            const res = await makeClient().createCollection("docs", 1536, QdrantDistance.COSINE);

            expect(res.result.status).toBe("acknowledged");
            const { url, init, headers } = lastCall();
            expect(url).toBe(`${BASE_URL}/collections/docs`);
            expect(init.method).toBe("PUT");
            expect(headers["api-key"]).toBe(MOCK_API_KEY);
            expect(JSON.parse(init.body as string)).toEqual({
                vectors: { size: 1536, distance: "Cosine" },
            });
        });

        test("defaults to the Cosine distance", async () => {
            fetchMock = vi
                .fn()
                .mockResolvedValue(
                    jsonResponse({ result: { status: "acknowledged" }, time: 0.001 })
                );
            vi.stubGlobal("fetch", fetchMock);

            await makeClient().createCollection("docs", 4);

            const { init } = lastCall();
            expect(JSON.parse(init.body as string)).toEqual({
                vectors: { size: 4, distance: "Cosine" },
            });
        });

        test("supports other distance metrics", async () => {
            fetchMock = vi
                .fn()
                .mockResolvedValue(
                    jsonResponse({ result: { status: "acknowledged" }, time: 0.001 })
                );
            vi.stubGlobal("fetch", fetchMock);

            await makeClient().createCollection("docs", 4, QdrantDistance.DOT);

            const { init } = lastCall();
            expect(JSON.parse(init.body as string)).toEqual({
                vectors: { size: 4, distance: "Dot" },
            });
        });

        test("rejects invalid vector sizes without calling fetch", async () => {
            fetchMock = vi.fn();
            vi.stubGlobal("fetch", fetchMock);

            await expect(makeClient().createCollection("docs", 0)).rejects.toThrow(QdrantError);
            await expect(makeClient().createCollection("docs", -3)).rejects.toThrow(
                "positive integer vector size"
            );
            expect(fetchMock).not.toHaveBeenCalled();
        });
    });

    describe("getCollection", () => {
        test("GETs the collection info", async () => {
            const body = {
                result: {
                    collection_name: "docs",
                    status: "green",
                    vectors_count: 5,
                    points_count: 5,
                    config: { parameters: { vectors: { size: 4, distance: "Cosine" } } },
                },
                time: 0.0001,
            };
            fetchMock = vi.fn().mockResolvedValue(jsonResponse(body));
            vi.stubGlobal("fetch", fetchMock);

            const info = await makeClient().getCollection("docs");

            expect(info.result.status).toBe("green");
            expect(info.result.vectors_count).toBe(5);
            const { url, init } = lastCall();
            expect(url).toBe(`${BASE_URL}/collections/docs`);
            expect(init.method).toBe("GET");
        });
    });

    describe("listCollections", () => {
        test("GETs the collections listing", async () => {
            const body = {
                result: {
                    collections: [
                        {
                            collection_name: "docs",
                            status: "green",
                            points_count: 3,
                            vectors_count: 3,
                        },
                    ],
                },
                time: 0.0001,
            };
            fetchMock = vi.fn().mockResolvedValue(jsonResponse(body));
            vi.stubGlobal("fetch", fetchMock);

            const res = await makeClient().listCollections();

            expect(res.result.collections[0].collection_name).toBe("docs");
            const { url, init } = lastCall();
            expect(url).toBe(`${BASE_URL}/collections`);
            expect(init.method).toBe("GET");
        });
    });

    describe("collectionHealthCheck", () => {
        test("reports an existing collection with its status and counts", async () => {
            fetchMock = vi.fn().mockResolvedValue(
                jsonResponse({
                    result: {
                        collection_name: "docs",
                        status: "green",
                        optimizer_status: "ok",
                        points_count: 2,
                        vectors_count: 2,
                    },
                    time: 0.0001,
                })
            );
            vi.stubGlobal("fetch", fetchMock);

            const health = await makeClient().collectionHealthCheck("docs");

            expect(health).toEqual({
                collection: "docs",
                exists: true,
                status: "green",
                optimizerStatus: "ok",
                pointsCount: 2,
                vectorsCount: 2,
            });
        });

        test("reports a missing collection as exists=false instead of throwing", async () => {
            fetchMock = vi
                .fn()
                .mockResolvedValue(
                    jsonResponse(
                        {
                            status: { error: "Collection `ghost` doesn't exist!", code: 30404 },
                            time: 0.0001,
                        },
                        404
                    )
                );
            vi.stubGlobal("fetch", fetchMock);

            const health = await makeClient().collectionHealthCheck("ghost");

            expect(health).toEqual({ collection: "ghost", exists: false });
        });

        test("still throws for non-404 errors", async () => {
            fetchMock = vi
                .fn()
                .mockResolvedValue(
                    jsonResponse(
                        { status: { error: "internal failure", code: 500 }, time: 0.0001 },
                        500
                    )
                );
            vi.stubGlobal("fetch", fetchMock);

            await expect(makeClient().collectionHealthCheck("docs")).rejects.toThrow(QdrantError);
        });
    });

    describe("upsertPoints", () => {
        test("POSTs the points with wait=true and the api-key header", async () => {
            const points: QdrantPoint[] = [
                { id: 1, vector: [0.2, 0.1, 0.9, 0.7], payload: { text: "hello" } },
                { id: "abc", vector: [0.1, 0.8, 0.3, 0.5], payload: { text: "world" } },
            ];
            fetchMock = vi
                .fn()
                .mockResolvedValue(
                    jsonResponse({ result: { status: "completed", operation_id: 7 }, time: 0.002 })
                );
            vi.stubGlobal("fetch", fetchMock);

            const res = await makeClient().upsertPoints("docs", points);

            expect(res.result.status).toBe("completed");
            expect(res.result.operation_id).toBe(7);
            const { url, init, headers } = lastCall();
            expect(url).toBe(`${BASE_URL}/collections/docs/points/upsert?wait=true`);
            expect(init.method).toBe("POST");
            expect(headers["api-key"]).toBe(MOCK_API_KEY);
            expect(JSON.parse(init.body as string)).toEqual({ points });
        });

        test("rejects an empty points array without calling fetch", async () => {
            fetchMock = vi.fn();
            vi.stubGlobal("fetch", fetchMock);

            await expect(makeClient().upsertPoints("docs", [])).rejects.toThrow("non-empty");
            expect(fetchMock).not.toHaveBeenCalled();
        });

        test("rejects a point without a vector", async () => {
            fetchMock = vi.fn();
            vi.stubGlobal("fetch", fetchMock);

            await expect(
                makeClient().upsertPoints("docs", [{ id: 1 } as QdrantPoint])
            ).rejects.toThrow("vector");
            expect(fetchMock).not.toHaveBeenCalled();
        });
    });

    describe("search", () => {
        test("POSTs the query vector and returns scored hits", async () => {
            const body = {
                result: [
                    { id: 1, version: 0, score: 0.91, payload: { text: "hello" } },
                    { id: 2, version: 0, score: 0.74, payload: { text: "world" } },
                ],
                time: 0.003,
            };
            fetchMock = vi.fn().mockResolvedValue(jsonResponse(body));
            vi.stubGlobal("fetch", fetchMock);

            const res = await makeClient().search("docs", [0.1, 0.2, 0.3, 0.4], 5, true);

            expect(res.result).toHaveLength(2);
            expect(res.result[0].score).toBe(0.91);
            expect(res.result[0].payload).toEqual({ text: "hello" });
            const { url, init } = lastCall();
            expect(url).toBe(`${BASE_URL}/collections/docs/points/search`);
            expect(init.method).toBe("POST");
            expect(JSON.parse(init.body as string)).toEqual({
                vector: [0.1, 0.2, 0.3, 0.4],
                limit: 5,
                with_payload: true,
            });
        });

        test("includes the optional filter in the body", async () => {
            fetchMock = vi.fn().mockResolvedValue(jsonResponse({ result: [], time: 0.001 }));
            vi.stubGlobal("fetch", fetchMock);

            await makeClient().search("docs", [0.1, 0.2], 10, false, {
                must: [{ key: "lang", match: { value: "en" } }],
            });

            const { init } = lastCall();
            expect(JSON.parse(init.body as string)).toEqual({
                vector: [0.1, 0.2],
                limit: 10,
                with_payload: false,
                filter: { must: [{ key: "lang", match: { value: "en" } }] },
            });
        });

        test("rejects an empty query vector", async () => {
            await expect(makeClient().search("docs", [])).rejects.toThrow("non-empty vector");
        });

        test("rejects an invalid limit", async () => {
            await expect(makeClient().search("docs", [0.1, 0.2], 0)).rejects.toThrow(
                "positive integer limit"
            );
        });
    });

    describe("deletePoints", () => {
        test("POSTs the ids with wait=true", async () => {
            fetchMock = vi
                .fn()
                .mockResolvedValue(jsonResponse({ result: { status: "completed" }, time: 0.001 }));
            vi.stubGlobal("fetch", fetchMock);

            const res = await makeClient().deletePoints("docs", [1, "abc"]);

            expect(res.result.status).toBe("completed");
            const { url, init } = lastCall();
            expect(url).toBe(`${BASE_URL}/collections/docs/points/delete?wait=true`);
            expect(JSON.parse(init.body as string)).toEqual({ points: [1, "abc"] });
        });

        test("rejects an empty id list", async () => {
            await expect(makeClient().deletePoints("docs", [])).rejects.toThrow("non-empty");
        });
    });

    describe("api key handling", () => {
        test("omits the api-key header when no key is configured", async () => {
            fetchMock = vi
                .fn()
                .mockResolvedValue(jsonResponse({ title: "qdrant", version: "1.0" }));
            vi.stubGlobal("fetch", fetchMock);

            await makeClient({ apiKey: undefined }).ping();

            const { headers } = lastCall();
            expect(headers["api-key"]).toBeUndefined();
        });
    });

    describe("error handling", () => {
        test("throws a QdrantError carrying the HTTP status and body on error responses", async () => {
            fetchMock = vi
                .fn()
                .mockResolvedValue(
                    jsonResponse(
                        {
                            status: { error: "Collection `nope` doesn't exist!", code: 30404 },
                            time: 0.0001,
                        },
                        404
                    )
                );
            vi.stubGlobal("fetch", fetchMock);

            try {
                await makeClient().getCollection("nope");
                expect.unreachable("expected getCollection to throw");
            } catch (error) {
                expect(error).toBeInstanceOf(QdrantError);
                const qe = error as QdrantError;
                expect(qe.status).toBe(404);
                expect(qe.message).toContain("status 404");
                expect(qe.message).toContain("Collection `nope` doesn't exist!");
                expect(qe.body).toContain("doesn't exist");
            }
        });

        test("throws a QdrantError on network failures", async () => {
            fetchMock = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
            vi.stubGlobal("fetch", fetchMock);

            try {
                await makeClient().ping();
                expect.unreachable("expected ping to throw");
            } catch (error) {
                expect(error).toBeInstanceOf(QdrantError);
                expect((error as QdrantError).message).toContain("Network error");
                expect((error as QdrantError).message).toContain("fetch failed");
            }
        });

        test("throws a QdrantError when the error body is not JSON", async () => {
            fetchMock = vi.fn().mockResolvedValue(jsonResponse("<html>Bad Gateway</html>", 502));
            vi.stubGlobal("fetch", fetchMock);

            await expect(makeClient().ping()).rejects.toThrow(QdrantError);
            await expect(makeClient().ping()).rejects.toThrow("Bad Gateway");
        });

        test("throws a QdrantError when the server does not answer in time", async () => {
            fetchMock = vi.fn().mockImplementation(
                (_url: string, init?: RequestInit) =>
                    new Promise((_resolve, reject) => {
                        const signal = init?.signal;
                        if (signal) {
                            signal.addEventListener("abort", () => {
                                const error = new Error("The operation was aborted");
                                error.name = "AbortError";
                                reject(error);
                            });
                        }
                    })
            );
            vi.stubGlobal("fetch", fetchMock);

            await expect(makeClient({ timeout: 5 }).ping()).rejects.toThrow(/timed out after 5 ms/);
        });
    });
});
