export type QdrantId = number | string;
export type QdrantPayload = Record<string, unknown>;
export type QdrantDistance = "Cosine" | "Dot" | "Euclid" | "Manhattan";

export interface QdrantPoint {
    id: QdrantId;
    vector: number[] | Record<string, number[]>;
    payload?: QdrantPayload;
}

export interface QdrantHit {
    id: QdrantId;
    score: number;
    payload?: QdrantPayload | null;
}

export interface QdrantQueryOptions {
    limit?: number;
    filter?: Record<string, unknown>;
    using?: string;
    scoreThreshold?: number;
    signal?: AbortSignal;
}

function checkId(id: QdrantId): void {
    if (typeof id === "number" && (!Number.isSafeInteger(id) || id < 0)) {
        throw new RangeError("Use safe non-negative integer IDs or Qdrant UUIDs.");
    }
}

/** Qdrant's collection and vector REST endpoints. Requires Qdrant 1.10+ and fetch. */
export class Qdrant {
    private readonly collectionURL: string;

    constructor(baseURL: string, collection: string, private readonly apiKey?: string) {
        const url = new URL(baseURL);
        if (!["http:", "https:"].includes(url.protocol) || url.search || url.hash ||
            !collection || collection === "." || collection === "..") {
            throw new Error("Expected an HTTP(S) base URL and a Qdrant collection name.");
        }
        url.pathname = url.pathname.replace(/\/+$/, "") + "/collections/" + encodeURIComponent(collection);
        this.collectionURL = url.toString();
    }

    private async request<T>(method: string, path: string, body: unknown, signal?: AbortSignal): Promise<T> {
        const headers: Record<string, string> = { "Content-Type": "application/json" };
        if (this.apiKey) headers["api-key"] = this.apiKey;
        const response = await fetch(this.collectionURL + path, {
            method, headers, body: JSON.stringify(body), signal, redirect: "error",
        });
        if (!response.ok) {
            const details = await response.json().catch(() => undefined);
            const reason = details?.status?.error ?? response.statusText;
            throw new Error(`Qdrant ${method} ${response.status}: ${reason}`);
        }
        const data = await response.json();
        if (data.status !== "ok" || data.result === undefined) {
            throw new Error("Qdrant returned an unexpected response.");
        }
        return data.result as T;
    }

    createCollection(vectors: { size: number; distance: QdrantDistance } |
        Record<string, { size: number; distance: QdrantDistance }>, signal?: AbortSignal): Promise<boolean> {
        return this.request("PUT", "", { vectors }, signal);
    }

    async upsert(points: QdrantPoint[], signal?: AbortSignal): Promise<void> {
        for (const point of points) checkId(point.id);
        await this.request("PUT", "/points?wait=true", { points }, signal);
    }

    async query(vector: number[], options: QdrantQueryOptions = {}): Promise<QdrantHit[]> {
        const { limit = 10, filter, using, scoreThreshold, signal } = options;
        const result = await this.request<{ points: QdrantHit[] }>("POST", "/points/query", {
            query: vector, limit, using, filter, score_threshold: scoreThreshold, with_payload: true,
        }, signal);
        for (const hit of result.points) checkId(hit.id);
        return result.points;
    }

    async deletePoints(ids: QdrantId[], signal?: AbortSignal): Promise<void> {
        for (const id of ids) checkId(id);
        await this.request("POST", "/points/delete?wait=true", { points: ids }, signal);
    }
}
