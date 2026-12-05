import { Palm2AI } from "../lib/palm2/palm2.js";
import axios from "axios";

jest.mock("axios");
const mockedAxios = axios as jest.Mocked<typeof axios>;

describe("Palm2AI Endpoint Tests", () => {
    it("should call Palm2 API and return response", async () => {
        const palm2 = new Palm2AI({ apiKey: "test-key" });

        const mockResponse = {
            data: {
                candidates: [
                    {
                        output: "Hello from Palm2!",
                        safetyRatings: [],
                    },
                ],
            },
        };

        mockedAxios.request.mockResolvedValueOnce(mockResponse as any);

        const res = await palm2.chat({
            prompt: "Hello",
        });

        expect(res.candidates[0].output).toEqual("Hello from Palm2!");
        expect(mockedAxios.request).toHaveBeenCalledTimes(1);
    });
});
