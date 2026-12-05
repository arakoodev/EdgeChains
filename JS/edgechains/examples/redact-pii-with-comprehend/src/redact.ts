// Redacts the text given on the command line (or a sample) and prints what was found.
// Usage: npm run redact -- "My name is John Doe and my email is john@doe.com"
import { redactor } from "./redactor.js";

const text =
    process.argv.slice(2).join(" ") ||
    "Hi, I'm John Doe. Please send the invoice to john.doe@example.com or call me at +1 202 555 0143.";

const { redactedText, entities } = await redactor.redact(text);

console.log("original:", text);
console.log("redacted:", redactedText);
console.table(entities.map(({ type, score, text }) => ({ type, score: score.toFixed(3), text })));
