/**
 * QdrantClient
 *
 * A dependency-free wrapper around the Qdrant vector database REST API
 * (https://qdrant.tech/documentation/concepts/api/). Every request is made
 * with the built-in global fetch, so no qdrant client package is required.
 *
 * Settings (host, port, https flag, API key and timeout) are injected through
 * the constructor with a fallback to QDRANT_* environment variables, mirroring
 * the way the other clients in this SDK pick up their configuration.
 */

export type QdrantCollectionStatus = "red" | "yellow" | "green";

/** Distance metrics supported by Qdrant collections. */
export enum QdrantDistance {
    COSINE = "Cosine",
    EUCLIDEAN = "Euclidean",
    DOT = "Dot",
    MANHATTAN = "Manhattan",
}

/** Configuration for {@link QdrantClient}. All fields are optional. */
export interface QdrantClientConfig {
    /** Hostname or IP of the Qdrant instance. Default: localhost (or QDRANT_HOST). */
    host?: string;
    /** Port of the Qdrant instance. Default: 6333 (or QDRANT_PORT). */
    port?: number;
    /** Use https instead of http. Default: false. */
    https?: boolean;
    /** API key sent as the api-key request header (or QDRANT_API_KEY). */
    apiKey?: string;
    /** Request timeout in milliseconds. Default: 30000. */
    timeout?: number;
}

/** Vector configuration of a Qdrant collection. */
export interface QdrantVectorParams {
    /** Dimensionality of the vectors stored in the collection. */
    size: number;
    /** Distance function used for similarity search. */
    distance: QdrantDistance;
}

/** A single point (vector + optional payload) to upsert into Qdrant. */
export interface QdrantPoint {
    /** Unique point identifier: an integer or an UUID string. */
    id: number | string;
    /** The vector to store/search with. */
    vector: number[];
    /** Arbitrary JSON payload attached to the vector. */
    payload?: Record<string, unknown>;
}

/** Match condition used inside {@link QdrantFilter}. */
export interface QdrantCondition {
    /** Payload field name the condition applies to. */
    key: string;
    /** Equality match on the payload value. */
    match?: { value: unknown };
    /** Numeric range match. */
    range?: { gt?: number; gte?: number; lt?: number; lte?: number };
}

/** Payload filter supported by the search endpoint. */
export interface QdrantFilter {
    must?: QdrantCondition[];
    should?: QdrantCondition[];
    must_not?: QdrantCondition[];
}

/** One hit returned by a vector search. */
export interface QdrantSearchHit {
    /** Point identifier. */
    id: number | string;
    /** Point version, when returned by the server. */
    version?: number;
    /** Similarity score of the hit. */
    score: number;
    /** Point vector, when with_vector is enabled. */
    vector?: number[];
    /** Point payload, when with_payload is enabled. */
    payload?: Record<string, unknown>;
}

/** Response envelope of the points/search endpoint. */
export interface QdrantSearchResponse {
    result: QdrantSearchHit[];
    /** Server-side processing time in seconds. */
    time: number;
}

/** Result object of a write operation (upsert/delete/create). */
export interface QdrantWriteResult {
    /** Status of the operation: ok, completed or acknowledged. */
    status: string;
    /** Asynchronous operation id, when the operation is acknowledged. */
    operation_id?: number;
    /** Storage clock, when returned by the server. */
    clock?: { epoch?: number; revision?: number };
}

/** Response envelope of write operations. */
export interface QdrantWriteResponse {
    result: QdrantWriteResult;
    time: number;
}

/** Collection configuration as reported by the collections endpoint. */
export interface QdrantCollectionConfig {
    parameters?: {
        vectors?: QdrantVectorParams;
        shard_number?: number;
        replication_factor?: number;
    };
    optimizer_config?: unknown;
    hnsw_config?: unknown;
    quantization_config?: unknown;
    strict_config?: boolean;
}

/** Full information about one collection. */
export interface QdrantCollectionInfo {
    collection_name: string;
    status: QdrantCollectionStatus;
    optimizer_status?: string;
    vectors_count?: number;
    indexed_vectors_count?: number;
    points_count?: number;
    segments_count?: number;
    config?: QdrantCollectionConfig;
}

/** Response envelope of the collections/{name} endpoint. */
export interface QdrantCollectionResponse {
    result: QdrantCollectionInfo;
    time: number;
}

/** Entry of the collections listing. */
export interface QdrantCollectionListItem {
    collection_name: string;
    status: QdrantCollectionStatus;
    points_count: number;
    vectors_count: number;
}

/** Response envelope of the collections endpoint. */
export interface QdrantCollectionsResponse {
    result: { collections: QdrantCollectionListItem[] };
    time: number;
}

/** Server identification returned by the API root. */
export interface QdrantServerInfo {
    title: string;
    version: string;
}

/** Health summary of a single collection. */
export interface QdrantCollectionHealth {
    collection: string;
    exists: boolean;
    status?: QdrantCollectionStatus;
    optimizerStatus?: string;
    pointsCount?: number;
    vectorsCount?: number;
}

/**
 * Error thrown for any failed Qdrant operation: HTTP error responses,
 * network failures and timeouts.
 */
export class QdrantError extends Error {
    /** HTTP status code of the response, when the server answered. */
    status?: number;
    /** Raw response body, when the server answered. */
    body?: string;

    constructor(message: string, status?: number, body?: string) {
        super(message);
        this.name = "QdrantError";
        this.status = status;
        this.body = body;
    }
}

export class QdrantClient {
    host: string;
    port: number;
    https: boolean;
    apiKey?: string;
    timeout: number;

    constructor(config: QdrantClientConfig = {}) {
        this.host = config.host || process.env.QDRANT_HOST || "localhost";
        this.port = config.port || Number(process.env.QDRANT_PORT) || 6333;
        this.https = config.https ?? false;
        this.apiKey = config.apiKey || process.env.QDRANT_API_KEY || undefined;
        this.timeout = config.timeout ?? 30000;
    }

    /** Base URL of the Qdrant instance, e.g. http://localhost:6333. */
    getBaseUrl(): string {
        return `${this.https ? "https" : "http"}://${this.host}:${this.port}`;
    }

    private buildHeaders(): Record<string, string> {
        const headers: Record<string, string> = {
            "Content-Type": "application/json",
        };
        if (this.apiKey) {
            headers["api-key"] = this.apiKey;
        }
        return headers;
    }

    private collectionPath(collection: string): string {
        return `/collections/${encodeURIComponent(collection)}`;
    }

    private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
        const url = `${this.getBaseUrl()}${path}`;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), this.timeout);

        let response: Response;
        try {
            response = await fetch(url, {
                method,
                headers: this.buildHeaders(),
                body: body === undefined ? undefined : JSON.stringify(body),
                signal: controller.signal,
            });
        } catch (error: any) {
            if (error && error.name === "AbortError") {
                throw new QdrantError(
                    `Qdrant request ${method} ${path} timed out after ${this.timeout} ms`
                );
            }
            throw new QdrantError(
                `Network error while calling Qdrant at ${url}: ${error ? error.message : String(error)}`
            );
        } finally {
            clearTimeout(timer);
        }

        const text = await response.text();
        let data: any;
        try {
            data = text ? JSON.parse(text) : undefined;
        } catch {
            data = undefined;
        }

        if (!response.ok) {
            const detail =
                (data && typeof data === "object" && data.status && data.status.error) ||
                (data && data.message) ||
                text ||
                response.statusText;
            throw new QdrantError(
                `Qdrant API responded with status ${response.status} on ${method} ${path}: ${detail}`,
                response.status,
                text
            );
        }

        return data as T;
    }

    /**
     * Ping the Qdrant server.
     * @returns The server title and version.
     * @throws QdrantError when the server is unreachable.
     */
    async ping(): Promise<QdrantServerInfo> {
        return this.request<QdrantServerInfo>("GET", "/");
    }

    /**
     * Create a collection with the given vector size and distance metric.
     * @param collection Name of the collection to create.
     * @param size Dimensionality of the vectors.
     * @param distance Distance metric, defaults to Cosine.
     * @throws QdrantError when the request fails.
     */
    async createCollection(
        collection: string,
        size: number,
        distance: QdrantDistance = QdrantDistance.COSINE
    ): Promise<QdrantWriteResponse> {
        if (!collection) {
            throw new QdrantError("createCollection requires a collection name");
        }
        if (!Number.isInteger(size) || size <= 0) {
            throw new QdrantError(
                `createCollection requires a positive integer vector size, got ${size}`
            );
        }
        const params: QdrantVectorParams = { size, distance };
        return this.request<QdrantWriteResponse>("PUT", this.collectionPath(collection), {
            vectors: params,
        });
    }

    /**
     * Get the full information of a collection.
     * @param collection Name of the collection.
     * @throws QdrantError (status 404) when the collection does not exist.
     */
    async getCollection(collection: string): Promise<QdrantCollectionResponse> {
        return this.request<QdrantCollectionResponse>("GET", this.collectionPath(collection));
    }

    /**
     * List all collections on the server.
     */
    async listCollections(): Promise<QdrantCollectionsResponse> {
        return this.request<QdrantCollectionsResponse>("GET", "/collections");
    }

    /**
     * Health check of a single collection.
     * Unlike getCollection this does not throw when the collection is
     * missing: it reports exists=false instead.
     * @param collection Name of the collection to check.
     */
    async collectionHealthCheck(collection: string): Promise<QdrantCollectionHealth> {
        try {
            const info = await this.getCollection(collection);
            return {
                collection,
                exists: true,
                status: info.result.status,
                optimizerStatus: info.result.optimizer_status,
                pointsCount: info.result.points_count,
                vectorsCount: info.result.vectors_count,
            };
        } catch (error) {
            if (error instanceof QdrantError && error.status === 404) {
                return { collection, exists: false };
            }
            throw error;
        }
    }

    /**
     * Upsert one or more points (vector + optional payload). Points whose id
     * already exists are updated, the others are inserted.
     * @param collection Name of the target collection.
     * @param points Points to upsert.
     * @throws QdrantError when the points are invalid or the request fails.
     */
    async upsertPoints(collection: string, points: QdrantPoint[]): Promise<QdrantWriteResponse> {
        if (!Array.isArray(points) || points.length === 0) {
            throw new QdrantError("upsertPoints requires a non-empty array of points");
        }
        for (const point of points) {
            if (!point || point.id === undefined || point.id === null) {
                throw new QdrantError("every point passed to upsertPoints must have an id");
            }
            if (!Array.isArray(point.vector) || point.vector.length === 0) {
                throw new QdrantError(`point ${point.id} must carry a non-empty vector array`);
            }
        }
        return this.request<QdrantWriteResponse>(
            "POST",
            `${this.collectionPath(collection)}/points/upsert?wait=true`,
            { points }
        );
    }

    /**
     * Vector similarity search: returns the limit closest points.
     * @param collection Name of the collection to search in.
     * @param vector Query vector.
     * @param limit Maximum number of hits to return. Default: 10.
     * @param withPayload Return the point payloads. Default: true.
     * @param filter Optional payload filter.
     * @throws QdrantError when the arguments are invalid or the request fails.
     */
    async search(
        collection: string,
        vector: number[],
        limit: number = 10,
        withPayload: boolean = true,
        filter?: QdrantFilter
    ): Promise<QdrantSearchResponse> {
        if (!Array.isArray(vector) || vector.length === 0) {
            throw new QdrantError("search requires a non-empty vector");
        }
        if (!Number.isInteger(limit) || limit <= 0) {
            throw new QdrantError(`search requires a positive integer limit, got ${limit}`);
        }
        const body: Record<string, unknown> = { vector, limit, with_payload: withPayload };
        if (filter) {
            body.filter = filter;
        }
        return this.request<QdrantSearchResponse>(
            "POST",
            `${this.collectionPath(collection)}/points/search`,
            body
        );
    }

    /**
     * Delete points by their ids.
     * @param collection Name of the collection to delete from.
     * @param ids Point ids to delete.
     * @throws QdrantError when the ids are invalid or the request fails.
     */
    async deletePoints(collection: string, ids: (number | string)[]): Promise<QdrantWriteResponse> {
        if (!Array.isArray(ids) || ids.length === 0) {
            throw new QdrantError("deletePoints requires a non-empty array of point ids");
        }
        return this.request<QdrantWriteResponse>(
            "POST",
            `${this.collectionPath(collection)}/points/delete?wait=true`,
            { points: ids }
        );
    }
}
