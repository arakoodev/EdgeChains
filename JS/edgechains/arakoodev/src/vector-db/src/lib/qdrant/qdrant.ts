export type QdrantDistance = "Cosine" | "Euclid" | "Dot" | "Manhattan";

export interface QdrantPoint {
    id: string | number;
    vector: number[];
    payload?: Record<string, unknown>;
}

export interface QdrantOptions {
    url?: string;
    apiKey?: string;
    retries?: number;
    retryDelayMs?: number;
    fetchImpl?: typeof fetch;
}

export interface CreateCollectionArgs {
    collectionName: string;
    vectorSize: number;
    distance?: QdrantDistance;
}

export interface InsertVectorDataArgs {
    collectionName: string;
    points: QdrantPoint[];
    wait?: boolean;
}

export interface GetDataFromQueryArgs {
    collectionName: string;
    vector: number[];
    limit?: number;
    scoreThreshold?: number;
    filter?: Record<string, unknown>;
    withPayload?: boolean;
    withVector?: boolean;
}

export interface GetDataArgs {
    collectionName: string;
    limit?: number;
    offset?: string | number | null;
    filter?: Record<string, unknown>;
    withPayload?: boolean;
    withVector?: boolean;
}

export interface GetDataByIdArgs {
    collectionName: string;
    ids: Array<string | number>;
    withPayload?: boolean;
    withVector?: boolean;
}

export interface UpdateByIdArgs {
    collectionName: string;
    id: string | number;
    payload?: Record<string, unknown>;
    vector?: number[];
    wait?: boolean;
}

export interface DeleteByIdArgs {
    collectionName: string;
    ids: Array<string | number>;
    wait?: boolean;
}

export class QdrantError extends Error {
    status: number;
    constructor(message: string, status: number) {
        super(message);
        this.name = "QdrantError";
        this.status = status;
    }
}

export class Qdrant {
    readonly url: string;
    readonly apiKey: string;
    private readonly retries: number;
    private readonly retryDelayMs: number;
    private readonly fetchImpl: typeof fetch;

    constructor(url?: string, apiKey?: string, options: Omit<QdrantOptions, "url" | "apiKey"> = {}) {
        const rawUrl = url || process.env.QDRANT_URL || "http://localhost:6333";
        this.url = rawUrl.replace(/\/+$/, "");
        this.apiKey = apiKey ?? process.env.QDRANT_API_KEY ?? "";
        this.retries = options.retries ?? 3;
        this.retryDelayMs = options.retryDelayMs ?? 150;
        this.fetchImpl = options.fetchImpl ?? fetch;
    }

    private async request<T = any>(method: string, path: string, body?: unknown): Promise<T> {
        const headers: Record<string, string> = {
            "Content-Type": "application/json",
        };
        if (this.apiKey) {
            headers["api-key"] = this.apiKey;
        }

        let lastError: unknown;
        for (let attempt = 0; attempt <= this.retries; attempt++) {
            try {
                const response = await this.fetchImpl(`${this.url}${path}`, {
                    method,
                    headers,
                    body: body !== undefined ? JSON.stringify(body) : undefined,
                });

                if (response.ok) {
                    return (await response.json()) as T;
                }

                const detail = await response.text().catch(() => response.statusText);
                const err = new QdrantError(
                    `Qdrant ${method} ${path} failed (${response.status}): ${detail}`,
                    response.status
                );
                // Retry only on transient 429 / 5xx errors
                if ((response.status === 429 || response.status >= 500) && attempt < this.retries) {
                    lastError = err;
                    await new Promise((r) => setTimeout(r, this.retryDelayMs * (attempt + 1)));
                    continue;
                }
                throw err;
            } catch (err) {
                if (err instanceof QdrantError && err.status < 500 && err.status !== 429) {
                    throw err;
                }
                lastError = err;
                if (attempt < this.retries) {
                    await new Promise((r) => setTimeout(r, this.retryDelayMs * (attempt + 1)));
                    continue;
                }
            }
        }
        throw lastError instanceof Error ? lastError : new Error(String(lastError));
    }

    async createCollection({ collectionName, vectorSize, distance = "Cosine" }: CreateCollectionArgs) {
        return this.request("PUT", `/collections/${encodeURIComponent(collectionName)}`, {
            vectors: { size: vectorSize, distance },
        });
    }

    async deleteCollection(collectionName: string) {
        return this.request("DELETE", `/collections/${encodeURIComponent(collectionName)}`);
    }

    async insertVectorData({ collectionName, points, wait = true }: InsertVectorDataArgs) {
        const q = wait ? "?wait=true" : "";
        return this.request("PUT", `/collections/${encodeURIComponent(collectionName)}/points${q}`, {
            points,
        });
    }

    async getDataFromQuery({
        collectionName,
        vector,
        limit = 5,
        scoreThreshold,
        filter,
        withPayload = true,
        withVector = false,
    }: GetDataFromQueryArgs) {
        const payload: Record<string, unknown> = {
            vector,
            limit,
            with_payload: withPayload,
            with_vector: withVector,
        };
        if (scoreThreshold !== undefined) payload.score_threshold = scoreThreshold;
        if (filter !== undefined) payload.filter = filter;

        const data = await this.request<{ result: any[] }>(
            "POST",
            `/collections/${encodeURIComponent(collectionName)}/points/search`,
            payload
        );
        return data.result ?? [];
    }

    async getData({
        collectionName,
        limit = 20,
        offset = null,
        filter,
        withPayload = true,
        withVector = false,
    }: GetDataArgs) {
        const payload: Record<string, unknown> = {
            limit,
            with_payload: withPayload,
            with_vector: withVector,
        };
        if (offset !== null && offset !== undefined) payload.offset = offset;
        if (filter !== undefined) payload.filter = filter;

        const data = await this.request<{ result: { points: any[]; next_page_offset?: unknown } }>(
            "POST",
            `/collections/${encodeURIComponent(collectionName)}/points/scroll`,
            payload
        );
        return data.result?.points ?? [];
    }

    async getDataById({
        collectionName,
        ids,
        withPayload = true,
        withVector = false,
    }: GetDataByIdArgs) {
        const data = await this.request<{ result: any[] }>(
            "POST",
            `/collections/${encodeURIComponent(collectionName)}/points`,
            {
                ids,
                with_payload: withPayload,
                with_vector: withVector,
            }
        );
        return data.result ?? [];
    }

    async updateById({ collectionName, id, payload, vector, wait = true }: UpdateByIdArgs) {
        const q = wait ? "?wait=true" : "";
        const enc = encodeURIComponent(collectionName);
        if (vector) {
            return this.request("PUT", `/collections/${enc}/points${q}`, {
                points: [{ id, vector, ...(payload ? { payload } : {}) }],
            });
        }
        if (payload) {
            return this.request("POST", `/collections/${enc}/points/payload${q}`, {
                payload,
                points: [id],
            });
        }
        throw new QdrantError("updateById requires either payload or vector", 400);
    }

    async deleteById({ collectionName, ids, wait = true }: DeleteByIdArgs) {
        const q = wait ? "?wait=true" : "";
        return this.request("POST", `/collections/${encodeURIComponent(collectionName)}/points/delete${q}`, {
            points: ids,
        });
    }
}
