import pluginN from "eslint-plugin-n";
import tseslint from "typescript-eslint";

export default tseslint.config(
    { ignores: ["src/__tests__/**"] },
    {
        files: ["src/**/*.ts", "packages/*/src/**/*.ts"],
        extends: [tseslint.configs.base],
        plugins: { n: pluginN },
        rules: {
            "n/no-unsupported-features/node-builtins": [
                "error",
                { version: ">=20.19.0" },
            ],
        },
    },
    {
        // Several codes leave it open whether something was done. The kind of the error covers all of them.
        files: ["src/server/**/*.ts", "src/system/**/*.ts"],
        rules: {
            "no-restricted-syntax": ["error", ...["BinaryExpression > Literal", "SwitchCase > Literal"].map(place => ({
                selector: place + "[value='unconfirmed']",
                message: 'Read the kind of the error: kind === "unsure".',
            }))],
        },
    },
    {
        files: ["web/**/*.ts"],
        extends: [tseslint.configs.base],
        languageOptions: { parserOptions: { project: "web/tsconfig.json", tsconfigRootDir: import.meta.dirname } },
        rules: {
            "@typescript-eslint/no-floating-promises": "error",
            "no-control-regex": "error",
        },
    },
    {
        // Sessions use terminals, never the other way round.
        files: ["web/terminal/**/*.ts"],
        rules: {
            "no-restricted-imports": ["error", { patterns: [{ group: ["**/sessions/*"], message: "web/terminal is the lower level." }] }],
        },
    },
);
