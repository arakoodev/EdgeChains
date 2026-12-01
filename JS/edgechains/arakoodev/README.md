Installation

```
npm install arakoodev
```

### Search a Qdrant collection

The vector database entry point exports a REST client for Qdrant 1.10 and later. Run a local instance or point the client at your Qdrant Cloud URL. Pass the optional API key from the server environment.

```ts
import { Qdrant } from "@arakoodev/edgechains.js/vector-db";

const db = new Qdrant(process.env.QDRANT_URL ?? "http://localhost:6333", "notes", process.env.QDRANT_API_KEY);
// Create the collection once, before ingesting documents.
await db.createCollection({ size: 3, distance: "Cosine" });
await db.upsert([
    { id: 1, vector: [1, 0, 0], payload: { text: "blue water", language: "en" } },
    { id: 2, vector: [0, 1, 0], payload: { text: "green hills", language: "en" } },
]);
const hits = await db.query([0.9, 0.1, 0], {
    limit: 1,
    filter: { must: [{ key: "language", match: { value: "en" } }] },
});
console.log(hits[0]?.payload?.text);
```

Writes wait for the operation to finish, so a subsequent query sees the changes. For a collection with named vectors, pass the vector name as the query option `using`. Use UUIDs if your numeric identifiers exceed JavaScript's safe integer range. Each operation accepts an abort signal.
