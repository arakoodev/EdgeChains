import { describe, test, expect, vi, beforeEach } from "vitest";
import axios from "axios";
import { Palm2AI } from "../../lib/palm2/palm2";

vi.mock("axios");

describe("Palm2AI", () => {
    beforeEach(() => {
        vi.resetAllMocks();
    });

    test("buildRequestBody wraps the prompt in a user content part", () => {
        const ai = new Palm2AI({ apiKey: "test_key" });
        const body = JSON.parse(ai.buildRequestBody("hello world"));
        expect(body.contents[0].role).toBe("user");
        expect(body.contents[0].parts[0].text).toBe("hello world");
    });

    test("buildUrl targets the gemini-pro generateContent endpoint", () => {
        const ai = new Palm2AI({ apiKey: "test_key" });
        expect(ai.buildUrl()).toBe(
            "https://generativelanguage.googleapis.com/v1/models/gemini-pro:generateContent"
        );
        expect(ai.buildUrl("gemini-1.5-pro")).toContain("gemini-1.5-pro:generateContent");
    });

    test("apiKey falls back to PALM2_API_KEY then GEMINI_API_KEY", () => {
        process.env.PALM2_API_KEY = "palm2_env";
        expect(new Palm2AI({}).apiKey).toBe("palm2_env");
        delete process.env.PALM2_API_KEY;
        process.env.GEMINI_API_KEY = "gemini_env";
        expect(new Palm2AI({}).apiKey).toBe("gemini_env");
        delete process.env.GEMINI_API_KEY;
    });

    test("chat posts to the API with the api key header and returns data", async () => {
        const mockResponse = {
            candidates: [
                {
                    content: { parts: [{ text: "Test response" }], role: "model" },
                    finishReason: "STOP",
                    index: 0,
                    safetyRatings: [],
                },
            ],
            usageMetadata: {
                promptTokenCount: 1,
                candidatesTokenCount: 2,
                totalTokenCount: 3,
            },
        };
        (axios.request as any).mockResolvedValueOnce({ data: mockResponse });

        const ai = new Palm2AI({ apiKey: "test_key" });
        const res = await ai.chat({ prompt: "test prompt" });

        expect(res).toEqual(mockResponse);
        const cfg = (axios.request as any).mock.calls[0][0];
        expect(cfg.headers["x-goog-api-key"]).toBe("test_key");
        expect(cfg.url).toContain("gemini-pro:generateContent");
    });

    test("chat retries on failure up to max_retry", async () => {
        (axios.request as any).mockRejectedValue(new Error("network"));
        const ai = new Palm2AI({ apiKey: "test_key" });
        await expect(ai.chat({ prompt: "x", max_retry: 2, delay: 1 })).rejects.toThrow("network");
        expect((axios.request as any).mock.calls.length).toBe(2);
    });
});