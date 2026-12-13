import { describe, expect, it } from "vitest";
import {
    ComprehendRedactor,
    redactEntities,
    type ComprehendPiiClient,
    type PiiEntity,
} from "../../lib/comprehend/redact";

const TEXT = "Reach John at john@example.com or 555-123-4567.";
const ENTITIES: PiiEntity[] = [
    { Type: "EMAIL", BeginOffset: 14, EndOffset: 30, Score: 0.99 },
    { Type: "PHONE", BeginOffset: 34, EndOffset: 46, Score: 0.97 },
];

const fakeClient = (entities: PiiEntity[]): ComprehendPiiClient => ({
    async detectPiiEntities() {
        return { Entities: entities };
    },
});

describe("redactEntities", () => {
    it("masks entities with [TYPE] by default", () => {
        expect(redactEntities(TEXT, ENTITIES)).toBe(
            "Reach John at [EMAIL] or [PHONE].",
        );
    });

    it("can mask with asterisks of the same length", () => {
        expect(redactEntities(TEXT, ENTITIES, { maskWithAsterisks: true })).toBe(
            "Reach John at **************** or ************.",
        );
    });

    it("honours a custom replacement function", () => {
        const out = redactEntities(TEXT, ENTITIES, {
            replacement: (e) => `<${e.Type}>`,
        });
        expect(out).toBe("Reach John at <EMAIL> or <PHONE>.");
    });

    it("filters by type and by minimum score", () => {
        expect(redactEntities(TEXT, ENTITIES, { types: ["EMAIL"] })).toBe(
            "Reach John at [EMAIL] or 555-123-4567.",
        );
        expect(redactEntities(TEXT, ENTITIES, { minScore: 0.98 })).toBe(
            "Reach John at [EMAIL] or 555-123-4567.",
        );
    });

    it("ignores malformed and overlapping entities", () => {
        const messy: PiiEntity[] = [
            { Type: "EMAIL", BeginOffset: 14, EndOffset: 30 },
            { Type: "NAME", BeginOffset: 20, EndOffset: 25 }, // inside EMAIL span
            { Type: "SSN", BeginOffset: -1, EndOffset: 3 },
            { Type: "SSN", BeginOffset: 40, EndOffset: 999 },
            { Type: "SSN" },
        ];
        expect(redactEntities(TEXT, messy)).toBe(
            "Reach John at [EMAIL] or 555-123-4567.",
        );
    });

    it("returns the text unchanged when there are no entities", () => {
        expect(redactEntities(TEXT, [])).toBe(TEXT);
    });
});

describe("ComprehendRedactor", () => {
    it("detects then redacts using the injected client", async () => {
        const redactor = new ComprehendRedactor(fakeClient(ENTITIES));
        await expect(redactor.redactText(TEXT)).resolves.toBe(
            "Reach John at [EMAIL] or [PHONE].",
        );
    });

    it("passes the language code through and returns empty text untouched", async () => {
        let seen: { Text: string; LanguageCode: string } | undefined;
        const client: ComprehendPiiClient = {
            async detectPiiEntities(params) {
                seen = params;
                return { Entities: [] };
            },
        };
        const redactor = new ComprehendRedactor(client);
        await redactor.detectPii("hola", { languageCode: "es" });
        expect(seen?.LanguageCode).toBe("es");
        await expect(redactor.redactText("")).resolves.toBe("");
    });
});
