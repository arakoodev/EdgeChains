const { QdrantClient } = require("@arakoodev/edgechains.js/vector-db");

async function qdrantSearch({ vector, collection, limit, host, port, apiKey }: any) {
    try {
        const parsedVector = typeof vector === "string" ? JSON.parse(vector) : vector;
        if (parsedVector && parsedVector.error) {
            return `No context available (embedding failed: ${parsedVector.error})`;
        }
        const client = new QdrantClient({
            host: host || "localhost",
            port: Number(port) || 6333,
            apiKey: apiKey || undefined,
        });
        const result = await client.search(collection, parsedVector, Number(limit) || 3);
        if (!result.result || result.result.length === 0) {
            return "No matching documents found.";
        }
        return result.result
            .map(
                (hit: any, index: number) =>
                    `${index + 1}. (score ${(hit.score ?? 0).toFixed(3)}) ${
                        hit.payload && hit.payload.text
                            ? hit.payload.text
                            : JSON.stringify(hit.payload ?? {})
                    }`
            )
            .join("\n\n");
    } catch (error: any) {
        return `Search failed: ${error && error.message ? error.message : String(error)}`;
    }
}

module.exports = qdrantSearch;
