import { ArakooServer } from "@arakoodev/edgechains.js/arakooserver";
import Jsonnet from "@arakoodev/jsonnet";

import { createSyncRPC } from "@arakoodev/edgechains.js/sync-rpc";

import fileURLToPath from "file-uri-to-path";
import path from "path";
const server = new ArakooServer();

const app = server.createApp();

const jsonnet = new Jsonnet();
const __dirname = path.dirname(fileURLToPath(import.meta.url));

const redactedChatCall = createSyncRPC(
  path.join(__dirname, "./lib/redactedChat.cjs"),
);

app.post("/chat", async (c: any) => {
  try {
    const { question } = await c.req.json();
    const secrets = JSON.parse(
      jsonnet.evaluateFile(path.join(__dirname, "../jsonnet/secrets.jsonnet")),
    );
    jsonnet.extString("openai_api_key", secrets.openai_api_key);
    jsonnet.extString("aws_region", secrets.aws_region);
    jsonnet.extString("question", question || "");
    jsonnet.javascriptCallback("redactedChatCall", redactedChatCall);
    let response = jsonnet.evaluateFile(
      path.join(__dirname, "../jsonnet/main.jsonnet"),
    );
    return c.json(JSON.parse(response));
  } catch (error) {
    console.log("error occured", error);
  }
});

server.listen(3000);
