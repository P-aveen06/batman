import reactHooks from "eslint-plugin-react-hooks";
import sonarjs from "eslint-plugin-sonarjs";
import globals from "globals";

export default [
    {
        ignores: ["node_modules/", "**/coverage/", "board/dist/", "**/.wrangler/", "runs/", ".omega/", ".judge/", "evals/planner/.cache/"],
    },
    sonarjs.configs.recommended,
    {
        ignores: ["board/src/**", "board/test/ui/**"],
        languageOptions: {
            ecmaVersion: "latest",
            sourceType: "module",
            globals: globals.node,
        },
    },
    {
        files: ["board/src/worker/**"],
        languageOptions: {
            globals: globals.serviceworker,
        },
    },
    {
        ...reactHooks.configs.flat.recommended,
        files: ["board/src/ui/**/*.{js,jsx}", "board/test/ui/**/*.{js,jsx}"],
        languageOptions: {
            globals: globals.browser,
            parserOptions: { ecmaFeatures: { jsx: true } },
        },
    },
];
