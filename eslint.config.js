import sonarjs from "eslint-plugin-sonarjs";
import globals from "globals";

export default [
    {
        ignores: ["node_modules/", "**/coverage/", "board/dist/", "**/.wrangler/", "runs/", ".omega/"],
    },
    sonarjs.configs.recommended,
    {
        languageOptions: {
            ecmaVersion: "latest",
            sourceType: "module",
            globals: globals.node,
        },
    },
];
