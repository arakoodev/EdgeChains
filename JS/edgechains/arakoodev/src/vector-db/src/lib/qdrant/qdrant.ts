import axios, { AxiosError, AxiosInstance } from "axios";

export type QdrantDistance = "Cosine" | "Euclid" | "Dot" | "Manhattan";

export type QdrantPointId = string | number;

export type QdrantPayload = Record<string, any>;

export interface QdrantPoint {
    id: QdrantPointId;
    vector: number[];
    payload?: QdrantPayload;
}

export interface QdrantScoredPoint {
    id: QdrantPointId;
    version?: number;
    score: number;
    payload?: QdrantPayload | null;
    vector?: number[] | null;
}

export interface QdrantRecord {
    id: QdrantPointId;
    payload?: QdrantPayload | null;
    vector?: number[] | null;
}

export interface QdrantOptions {
    /** Base URL of the Qdrant REST API, e.g. http://localhost:6333. Defaults to QDRANT_URL. */
    url?: string;
    /** API key (Qdrant Cloud or a secured instance). Defaults to QDRANT_API_KEY. */
    apiKey?: string;
    /** Request timeout in milliseconds. */
    timeout?: number;
}

/**
 * Error thrown when the Qdrant REST API answers with an error or cannot be reached.
 */
export class QdrantError extends Error {
    status?: number;
    constructor(message: string, status?: number) {
        super(message);
        this.name = "QdrantError";
        this.status = status;
    }
}

/**
 * Qdrant vector database client for EdgeChains.
 *
 * Talks to the Qdrant REST API directly (https://qdrant.github.io/qdrant/redoc/index.html),
 * without the official Qdrant packages.
 */
export class Qdrant {
    url: string;
    apiKey?: string;
    private http: AxiosInstance;

    constructor(options: QdrantOptions = {}) {
        const url = options.url || process.env.QDRANT_URL || "http://localhost:6333";
        this.url = url.replace(/\/+$/, "");
        this.apiKey = options.apiKey || process.env.QDRANT_API_KEY || undefined;
        this.http = axios.create({
            baseURL: this.url,
            timeout: options.timeout ?? 30_000,
            headers: {
                "Content-Type": "application/json",
                ...(this.apiKey ? { "api-key": this.apiKey } : {}),
            },
        });
    }

    private async request<T>(
        method: "get" | "put" | "post" | "delete",
        path: string,
        data?: unknown,
        params?: Record<string, any>
    ): Promise<T> {
        try {
            const res = await this.http.request({ method, url: path, data, params });
            return res.data?.result as T;
        } catch (error) {
            const err = error as AxiosError<any>;
            const status = err.response?.status;
            const detail =
                err.response?.data?.status?.error ??
                (typeof err.response?.data === "string" ? err.response.data : undefined) ??
                err.message;
            throw new QdrantError(
                `Qdrant ${method.toUpperCase()} ${path} failed${status ? ` (${status})` : ""}: ${detail}`,
                status
            );
        }
    }

    private static collectionPath(collectionName: string): string {
        if (!collectionName) {
            throw new QdrantError("collectionName is required");
        }
        return `/collections/${encodeURIComponent(collectionName)}`;
    }

    /** Create a collection that stores vectors of `vectorSize` dimensions. */
    async createCollection({
        collectionName,
        vectorSize,
        distance = "Cosine",
    }: {
        collectionName: string;
        vectorSize: number;
        distance?: QdrantDistance;
    }): Promise<boolean> {
        if (!Number.isInteger(vectorSize) || vectorSize <= 0) {
            throw new QdrantError("vectorSize must be a positive integer");
        }
        return this.request<boolean>("put", Qdrant.collectionPath(collectionName), {
            vectors: { size: vectorSize, distance },
        });
    }

    /** Return true if the collection exists. */
    async collectionExists(collectionName: string): Promise<boolean> {
        const result = await this.request<{ exists: boolean }>(
            "get",
            `${Qdrant.collectionPath(collectionName)}/exists`
        );
        return Boolean(result?.exists);
    }

    /** Delete a collection and all of its points. */
    async deleteCollection(collectionName: string): Promise<boolean> {
        return this.request<boolean>("delete", Qdrant.collectionPath(collectionName));
    }

    /** Insert points, or replace the points that already have the same ids. */
    async upsertPoints({
        collectionName,
        points,
        wait = true,
    }: {
        collectionName: string;
        points: QdrantPoint[];
        wait?: boolean;
    }): Promise<any> {
        if (!Array.isArray(points) || points.length === 0) {
            throw new QdrantError("points must be a non-empty array");
        }
        return this.request(
            "put",
            `${Qdrant.collectionPath(collectionName)}/points`,
            { points },
            { wait }
        );
    }

    /** Return the `limit` points closest to `vector`, best match first. */
    async search({
        collectionName,
        vector,
        limit = 10,
        filter,
        scoreThreshold,
        withPayload = true,
        withVector = false,
    }: {
        collectionName: string;
        vector: number[];
        limit?: number;
        filter?: Record<string, any>;
        scoreThreshold?: number;
        withPayload?: boolean;
        withVector?: boolean;
    }): Promise<QdrantScoredPoint[]> {
        return this.request<QdrantScoredPoint[]>(
            "post",
            `${Qdrant.collectionPath(collectionName)}/points/search`,
            {
                vector,
                limit,
                with_payload: withPayload,
                with_vector: withVector,
                ...(filter ? { filter } : {}),
                ...(scoreThreshold !== undefined ? { score_threshold: scoreThreshold } : {}),
            }
        );
    }

    /** Fetch points by id. Ids that do not exist are left out of the result. */
    async getPoints({
        collectionName,
        ids,
        withPayload = true,
        withVector = false,
    }: {
        collectionName: string;
        ids: QdrantPointId[];
        withPayload?: boolean;
        withVector?: boolean;
    }): Promise<QdrantRecord[]> {
        return this.request<QdrantRecord[]>(
            "post",
            `${Qdrant.collectionPath(collectionName)}/points`,
            { ids, with_payload: withPayload, with_vector: withVector }
        );
    }

    /** Delete points by id. */
    async deletePoints({
        collectionName,
        ids,
        wait = true,
    }: {
        collectionName: string;
        ids: QdrantPointId[];
        wait?: boolean;
    }): Promise<any> {
        return this.request(
            "post",
            `${Qdrant.collectionPath(collectionName)}/points/delete`,
            { points: ids },
            { wait }
        );
    }

    /** Count the points in a collection, optionally only those matching `filter`. */
    async count({
        collectionName,
        filter,
    }: {
        collectionName: string;
        filter?: Record<string, any>;
    }): Promise<number> {
        const result = await this.request<{ count: number }>(
            "post",
            `${Qdrant.collectionPath(collectionName)}/points/count`,
            { exact: true, ...(filter ? { filter } : {}) }
        );
        return result.count;
    }
}
