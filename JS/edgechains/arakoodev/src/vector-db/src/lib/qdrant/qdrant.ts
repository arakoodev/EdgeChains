import axios from "axios";

export enum QdrantDistanceMetric {
    COSINE = "Cosine",
    EUCLID = "Euclid",
    DOT = "Dot",
}

export class QdrantClient {
    url: string;
    apiKey?: string;
    collectionName: string;

    constructor(url: string, apiKey: string | undefined, collectionName: string) {
        this.url = url.replace(/\/$/, "");
        this.apiKey = apiKey;
        this.collectionName = collectionName;
    }

    private getHeaders() {
        const headers: any = {
            "Content-Type": "application/json",
        };
        if (this.apiKey) {
            headers["api-key"] = this.apiKey;
        }
        return headers;
    }

    async query(vector: number[], topK: number = 10, filter?: any): Promise<any[]> {
        const endpoint = `${this.url}/collections/${this.collectionName}/points/search`;
        const payload: any = {
            vector: vector,
            limit: topK,
            with_payload: true,
            with_vector: false,
        };
        if (filter) {
            payload.filter = filter;
        }

        const response = await axios.post(endpoint, payload, { headers: this.getHeaders() });
        return response.data.result;
    }

    async insert(points: Array<{ id: string | number; vector: number[]; payload?: any }>): Promise<any> {
        const endpoint = `${this.url}/collections/${this.collectionName}/points`;
        const payload = {
            points: points,
        };
        const response = await axios.put(endpoint, payload, { headers: this.getHeaders() });
        return response.data;
    }

    async delete(pointIds: Array<string | number>): Promise<any> {
        const endpoint = `${this.url}/collections/${this.collectionName}/points/delete`;
        const payload = {
            points: pointIds,
        };
        const response = await axios.post(endpoint, payload, { headers: this.getHeaders() });
        return response.data;
    }
}
