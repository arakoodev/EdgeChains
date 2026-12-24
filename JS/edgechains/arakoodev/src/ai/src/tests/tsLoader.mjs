import fs from "node:fs";
import path from "node:path";
import { registerHooks, stripTypeScriptTypes } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

let registered = false;

export function registerComprehendTsLoader() {
    if (registered) return;
    registered = true;

    registerHooks({
        resolve(specifier, context, nextResolve) {
            if (specifier.startsWith(".") && specifier.endsWith(".js") && context.parentURL) {
                const parentDir = path.dirname(fileURLToPath(context.parentURL));
                const tsCandidate = path.join(parentDir, specifier.slice(0, -3) + ".ts");
                if (fs.existsSync(tsCandidate)) {
                    return {
                        url: pathToFileURL(tsCandidate).href,
                        shortCircuit: true,
                    };
                }
            }
            return nextResolve(specifier, context);
        },
        load(url, context, nextLoad) {
            if (url.endsWith(".ts")) {
                const source = fs.readFileSync(fileURLToPath(url), "utf8");
                const stripped = stripTypeScriptTypes(source, { mode: "strip", sourceUrl: url });
                return {
                    format: "module",
                    source: stripped,
                    shortCircuit: true,
                };
            }
            return nextLoad(url, context);
        },
    });
}
