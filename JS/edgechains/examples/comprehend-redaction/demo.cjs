const assert = require("node:assert/strict");
const { firstValueFrom, of, toArray } = require("rxjs");
const { ComprehendClient } = require("@aws-sdk/client-comprehend");
const { ComprehendRedactor, RedactingEndpoint } = require("@arakoodev/edgechains.js/ai/comprehend");

// All input is synthetic. These are fixed fixture offsets, not a PII detector.
const prompt = "Send a receipt to ana@example.com";
const messages = [
    { role: "system", content: "Summarize the ticket." },
    { role: "user", content: "Call 202-555-0148 tomorrow." },
];
const fixtures = new Map([
    [prompt, [{ BeginOffset: 18, EndOffset: 33, Type: "EMAIL" }]],
    [messages[0].content, []],
    [messages[1].content, [{ BeginOffset: 5, EndOffset: 17, Type: "PHONE" }]],
]);

async function offline() {
    console.log("Offline demo | synthetic input, fixed AWS responses, local endpoint");
    const detector = {
        async send({ input: { Text } }) {
            if (!fixtures.has(Text)) throw new Error("Missing fixture");
            return { Entities: fixtures.get(Text) };
        },
    };
    const received = [];
    const endpoint = async (input) => {
        received.push(input);
        return input.prompt ?? input.messages[1].content;
    };
    const chain = new RedactingEndpoint(new ComprehendRedactor(detector), endpoint);
    const values = await firstValueFrom(
        of({ prompt }, { messages }).pipe(chain.operator(), toArray())
    );
    assert.deepEqual(values, ["Send a receipt to [REDACTED]", "Call [REDACTED] tomorrow."]);
    assert.equal(received[1].messages[0].content, messages[0].content);
    assert.equal(received.length, 2);
    console.log("Prompt    |", prompt);
    console.log("Endpoint  |", values[0]);
    console.log("Message   |", messages[1].content);
    console.log("Endpoint  |", values[1]);

    const failure = { messages: [messages[0], { role: "user", content: "Unknown fixture" }] };
    await assert.rejects(firstValueFrom(chain.call(failure)), /PII detection failed/);
    assert.equal(received.length, 2);
    console.log("PASS  Detection failed on message 2  |  0 extra endpoint calls");

    let aborted = false;
    const pending = new ComprehendRedactor({
        send(_, { abortSignal }) {
            return new Promise((_, reject) => {
                abortSignal.addEventListener(
                    "abort",
                    () => {
                        aborted = true;
                        reject(new Error("Cancelled"));
                    },
                    { once: true }
                );
            });
        },
    });
    new RedactingEndpoint(pending, endpoint).call({ prompt }).subscribe().unsubscribe();
    assert.equal(aborted, true);
    assert.equal(received.length, 2);
    console.log("PASS  Unsubscribed during detection  |  0 extra endpoint calls");
}

// Explicit opt-in only. Both services may charge for requests.
async function live() {
    const { AWS_REGION, OPENAI_API_KEY, OPENAI_ORG_ID, OPENAI_MODEL } = process.env;
    if (!AWS_REGION || !OPENAI_API_KEY || !OPENAI_ORG_ID || !OPENAI_MODEL) {
        throw new Error("Missing live settings");
    }
    const { OpenAI } = require("@arakoodev/edgechains.js/ai");
    const client = new ComprehendClient({ region: AWS_REGION });
    const ai = new OpenAI({ apiKey: OPENAI_API_KEY, orgId: OPENAI_ORG_ID });
    try {
        const chain = new RedactingEndpoint(new ComprehendRedactor(client), (safe) => {
            // Do not send the sample if the detector missed the known address.
            if (!safe.prompt.includes("[REDACTED]") || safe.prompt.includes("ana@example.com")) {
                throw new Error("Fixture address was not masked");
            }
            return ai.chat(safe);
        });
        const reply = await firstValueFrom(chain.call({ prompt, model: OPENAI_MODEL }));
        assert.equal(typeof reply.content, "string");
        console.log("Live demo completed. Response text omitted.");
    } finally {
        client.destroy();
    }
}

const isLive = process.argv.length === 3 && process.argv[2] === "--live";
(isLive ? live() : offline()).catch((error) => {
    console.error(isLive ? "Live demo stopped. Check configuration and provider access." : error);
    process.exitCode = 1;
});
