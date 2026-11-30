import { ArakooServer } from "@arakoodev/edgechains.js/arakooserver";
const generateResponse = require("./lib/generateResponse.cjs");

const app = new ArakooServer();

app.get("/", async (c: any) => {
    return c.html(`
    <h1>Chat with Palm2 (Gemini)</h1>
    <form method="POST" action="/chat">
      <input name="question" placeholder="Ask something" />
      <button type="submit">Send</button>
    </form>`);
});

app.post("/chat", async (c: any) => {
    const body = await c.req.parseBody();
    const question = (body.question as string) || "";
    const palm2ApiKey = process.env.PALM2_API_KEY || "";
    const answer = await generateResponse({ question, palm2ApiKey });
    return c.text(String(answer));
});

app.listen(3000, (err: any) => {
    if (err) console.error(err);
    else console.log("Palm2 chat listening on http://localhost:3000");
});