import { Qdrant } from "../../arakoodev/src/vector-db/src/lib/qdrant/qdrant.ts";

async function main() {
    const liveUrl = process.env.QDRANT_URL;
    const mockFetch = (async (url: string | URL | Request, init?: RequestInit) => {
        const u = String(url);
        if (u.includes("/points/search")) {
            return new Response(
                JSON.stringify({
                    status: "ok",
                    result: [{ id: 101, score: 0.96, payload: { title: "EdgeChains Qdrant Guide" } }],
                }),
                { status: 200 }
            );
        }
        return new Response(JSON.stringify({ status: "ok", result: true, method: init?.method }), { status: 200 });
    }) as typeof fetch;

    const qdrant = new Qdrant(liveUrl || "http://localhost:6333", process.env.QDRANT_API_KEY, {
        fetchImpl: liveUrl ? fetch : mockFetch,
    });

    await qdrant.createCollection({ collectionName: "edgechains_demo", vectorSize: 4, distance: "Cosine" });
    await qdrant.insertVectorData({
        collectionName: "edgechains_demo",
        points: [{ id: 101, vector: [0.2, 0.4, 0.6, 0.8], payload: { title: "EdgeChains Qdrant Guide" } }],
    });
    const matches = await qdrant.getDataFromQuery({
        collectionName: "edgechains_demo",
        vector: [0.2, 0.4, 0.6, 0.8],
        limit: 3,
    });

    console.log("Mode:", liveUrl ? `LIVE (${liveUrl})` : "Offline Demo");
    console.log("Top match:", JSON.stringify(matches[0]));
}

main().catch((err) => {
    console.error(err);
    process.exit(1);
});
