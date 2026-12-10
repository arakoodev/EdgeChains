# Qdrant Search Example

Retrieve-augmented search: embeds the question with OpenAI, searches a Qdrant
collection through the SDK's `QdrantClient` (plain REST via fetch — the repo
has **no** `qdrant` npm dependency), and answers with the retrieved context.

The whole prompt flow is defined in `jsonnet/main.jsonnet`, following the
repository's jsonnet discipline (secrets live in `jsonnet/secrets.jsonnet`).

## Prerequisites

1. A running Qdrant instance (local `docker run -p 6333:6333 qdrant/qdrant` works).
2. A collection with 1536-dimensional cosine vectors, e.g.:

    ```bash
    curl -X PUT http://localhost:6333/collections/docs \
      -H "Content-Type: application/json" \
      -d '{ "vectors": { "size": 1536, "distance": "Cosine" } }'
    ```

3. Points upserted with a `payload.text` field (the example renders that as context), e.g.:

    ```bash
    curl -X POST "http://localhost:6333/collections/docs/points/upsert?wait=true" \
      -H "Content-Type: application/json" \
      -d '{ "points": [ { "id": 1, "vector": [/* 1536 floats */], "payload": { "text": "..." } } ] }'
    ```

## Installation

1. Build the EdgeChains SDK once (the example resolves it through `file:../../arakoodev`):

    ```bash
    cd ../../arakoodev && npm install && npm run build
    cd ../../examples/qdrant-search
    ```

2. Install the required dependencies:

    ```bash
    npm install
    ```

## Configuration

Edit `jsonnet/secrets.jsonnet`:

    ```jsonnet
    local OPENAI_API_KEY = "sk-****";
    local QDRANT_HOST = "localhost";
    local QDRANT_PORT = 6333;
    local QDRANT_API_KEY = "";   # leave empty for local Qdrant without auth
    ```

## Usage

1. Start the server:

    ```bash
    npm run start
    ```

2. Hit the `POST` endpoint `http://localhost:3000/search`:

    ```json
    {
        "question": "What is ...?",
        "collection": "docs"
    }
    ```

    `collection` is optional and defaults to `docs`.

## API notes

| SDK method                                         | Qdrant REST call                                            |
| -------------------------------------------------- | ----------------------------------------------------------- |
| `ping()`                                           | `GET /`                                                     |
| `createCollection(name, size, distance)`           | `PUT /collections/{name}`                                   |
| `getCollection(name)`                              | `GET /collections/{name}`                                   |
| `listCollections()`                                | `GET /collections`                                          |
| `collectionHealthCheck(name)`                      | `GET /collections/{name}` (404 reported as `exists: false`) |
| `upsertPoints(name, points)`                       | `POST /collections/{name}/points/upsert?wait=true`          |
| `search(name, vector, limit, withPayload, filter)` | `POST /collections/{name}/points/search`                    |
| `deletePoints(name, ids)`                          | `POST /collections/{name}/points/delete?wait=true`          |

The client reads `QDRANT_HOST`, `QDRANT_PORT` and `QDRANT_API_KEY` from the
environment when they are not passed in the constructor config, and sends the
`api-key` header only when a key is configured.
