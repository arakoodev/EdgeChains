import axios from "axios";
import { describe, test, expect, vi, afterEach } from "vitest";
import { Palm2 } from "../../lib/palm2/palm2.js";

vi.mock("axios");
const mockedAxios = vi.mocked(axios);

const mockGenerateContentData = {
    candidates: [
        {
            content: {
                role: "model",
                parts: [{ text: "Hello from Gemini" }],
            },
            finishReason: "STOP",
            index: 0,
            safetyRatings: [
                {
                    category: "HARM_CATEGORY_SEXUALLY_EXPLICIT",
                    probability: "NEGLIGIBLE",
                },
            ],
        },
    ],
    usageMetadata: {
        promptTokenCount: 8,
        candidatesTokenCount: 5,
        totalTokenCount: 13,
    },
    modelVersion: "gemini-1.5-flash-001",
};

describe("Palm2", () => {
    afterEach(() => {
        vi.clearAllMocks();
        delete process.env.GOOGLE_API_KEY;
    });

    describe("constructor", () => {
        test("uses the provided api key", () => {
            const palm2 = new Palm2({ apiKey: "test-key" });
            expect(palm2.apiKey).toBe("test-key");
        });

        test("falls back to the GOOGLE_API_KEY environment variable", () => {
            process.env.GOOGLE_API_KEY = "env-key";
            const palm2 = new Palm2({});
            expect(palm2.apiKey).toBe("env-key");
        });

        test("logs an error when no api key is available", () => {
            const spy = vi.spyOn(console, "error").mockImplementation(() => {});
            new Palm2({});
            expect(spy).toHaveBeenCalledWith(
                "API key is missing. Please provide a valid Google API key. You can add it in .env file as GOOGLE_API_KEY"
            );
            spy.mockRestore();
        });
    });

    describe("generateContent", () => {
        test("should generate content from a prompt", async () => {
            mockedAxios.post.mockResolvedValueOnce({ data: mockGenerateContentData } as any);

            const palm2 = new Palm2({ apiKey: "test-key" });
            const response = await palm2.generateContent({ prompt: "hi" });

            expect(response).toEqual(mockGenerateContentData);
            const [url, body, config] = mockedAxios.post.mock.calls[0] as any[];
            expect(url).toBe(
                "https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash-latest:generateContent"
            );
            expect(body.contents).toEqual([{ role: "user", parts: [{ text: "hi" }] }]);
            expect(config.headers["x-goog-api-key"]).toBe("test-key");
        });

        test("should use a custom model in the request url", async () => {
            mockedAxios.post.mockResolvedValueOnce({ data: mockGenerateContentData } as any);

            const palm2 = new Palm2({ apiKey: "test-key" });
            await palm2.generateContent({ prompt: "hi", model: "gemini-1.5-pro" });

            const [url] = mockedAxios.post.mock.calls[0] as any[];
            expect(url).toBe(
                "https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-pro:generateContent"
            );
        });

        test("should send provided messages as contents", async () => {
            mockedAxios.post.mockResolvedValueOnce({ data: mockGenerateContentData } as any);

            const palm2 = new Palm2({ apiKey: "test-key" });
            const messages = [
                { role: "user", parts: [{ text: "message 1" }] },
                { role: "model", parts: [{ text: "message 2" }] },
            ];
            await palm2.generateContent({ messages });

            const [, body] = mockedAxios.post.mock.calls[0] as any[];
            expect(body.contents).toEqual(messages);
        });

        test("should throw when the request fails", async () => {
            mockedAxios.post.mockRejectedValueOnce({
                response: { status: 400, data: { error: { message: "Invalid API key" } } },
            } as any);

            const palm2 = new Palm2({ apiKey: "bad-key" });
            const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
            await expect(palm2.generateContent({ prompt: "hi" })).rejects.toThrow(
                "Palm2 generateContent request failed."
            );
            logSpy.mockRestore();
        });
    });
});
