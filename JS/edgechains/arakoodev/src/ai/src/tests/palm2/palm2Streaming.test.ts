import axios from "axios";
import { Readable } from "stream";
import { describe, test, expect, vi, afterEach } from "vitest";
import { Palm2 } from "../../lib/palm2/palm2.js";

vi.mock("axios");
const mockedAxios = vi.mocked(axios);

function sseStream(chunks: string[]): Readable {
    return Readable.from(chunks);
}

describe("Palm2 streamedGenerateContent", () => {
    afterEach(() => {
        vi.clearAllMocks();
        delete process.env.GOOGLE_API_KEY;
    });

    test("should return the concatenated streamed text", async () => {
        // Chunks are split so that SSE events straddle multiple data events
        const chunks = [
            'data: {"candidates":[{"content":{"parts":[{"text":"Hello"}]}}]}\n\n',
            'data: {"candidates":[{"content":{"parts":[{"text":" there"}]}}]}\n\ndata: {"candidates":[{"content":{"parts":[{"text":"!"}',
            ']}}],"modelVersion":"gemini-1.5-flash-001"}\n\ndata: [DONE]\n\n',
        ];
        mockedAxios.post.mockResolvedValueOnce({ data: sseStream(chunks) } as any);

        const palm2 = new Palm2({ apiKey: "test-key" });
        const text = await palm2.streamedGenerateContent({ prompt: "hi" });

        expect(text).toBe("Hello there!");
        const [url, body, config] = mockedAxios.post.mock.calls[0] as any[];
        expect(url).toBe(
            "https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash-latest:streamGenerateContent?alt=sse"
        );
        expect(body.contents).toEqual([{ role: "user", parts: [{ text: "hi" }] }]);
        expect(config.responseType).toBe("stream");
        expect(config.headers["x-goog-api-key"]).toBe("test-key");
    });

    test("should throw when the stream request fails", async () => {
        mockedAxios.post.mockRejectedValueOnce({
            response: { status: 403, data: "Permission denied" },
        } as any);

        const palm2 = new Palm2({ apiKey: "bad-key" });
        const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
        await expect(palm2.streamedGenerateContent({ prompt: "hi" })).rejects.toThrow(
            "Palm2 streamGenerateContent request failed."
        );
        logSpy.mockRestore();
    });
});
