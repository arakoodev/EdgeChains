import { ArakooServer } from "@arakoodev/edgechains.js/arakooserver";
import Jsonnet from "@arakoodev/jsonnet";

import { createSyncRPC } from "@arakoodev/edgechains.js/sync-rpc";

import fileURLToPath from "file-uri-to-path";
import path from "path";
const server = new ArakooServer();

const app = server.createApp();

const jsonnet = new Jsonnet();
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const openAICall = createSyncRPC(path.join(__dirname, "./lib/generateResponse.cjs"));
const openAIEmbedding = createSyncRPC(path.join(__dirname, "./lib/openAIEmbedding.cjs"));
const qdrantSearch = createSyncRPC(path.join(__dirname, "./lib/qdrantSearch.cjs"));

app.post("/search", async (c: any) => {
    try {
        const { question, collection } = await c.req.json();
        const secrets = JSON.parse(
            jsonnet.evaluateFile(path.join(__dirname, "../jsonnet/secrets.jsonnet"))
        );
        jsonnet.extString("openai_api_key", secrets.openai_api_key || "");
        jsonnet.extString("question", question || "");
        jsonnet.extString("collection", collection || "docs");
        jsonnet.extString("qdrant_host", secrets.qdrant_host || "localhost");
        jsonnet.extString("qdrant_port", String(secrets.qdrant_port || 6333));
        jsonnet.extString("qdrant_api_key", secrets.qdrant_api_key || "");
        jsonnet.javascriptCallback("openAICall", openAICall);
        jsonnet.javascriptCallback("openAIEmbedding", openAIEmbedding);
        jsonnet.javascriptCallback("qdrantSearch", qdrantSearch);
        let response = jsonnet.evaluateFile(path.join(__dirname, "../jsonnet/main.jsonnet"));
        return c.json(JSON.parse(response));
    } catch (error) {
        console.log("error occured", error);
    }
});

server.listen(3000);
