import js from "@eslint/js";
import tseslint from "typescript-eslint";

/**
 * Portable ESLint configuration for the Craft monorepo.
 *
 * This package owns its own TypeScript 6 dependency. typescript-eslint
 * resolves `typescript` through its peer dependency and does not yet
 * support the TypeScript 7 API, so isolating it here keeps the linter
 * independent from the TypeScript 7 compiler used for builds.
 *
 * The rule set mirrors what oxlint enforces on hosts with AVX2 support.
 * `scripts/lint-ts.mjs` selects the faster native linter when the CPU
 * allows it and falls back to this configuration otherwise.
 */
export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/build/**",
      "**/coverage/**",
      "**/.turbo/**",
      "**/.venv/**",
      "**/target/**",
      "**/*.tsbuildinfo",
      "packages/contracts-proto/gen/**",
      "**/*.js",
      "**/*.mjs",
    ],
  },

  js.configs.recommended,
  ...tseslint.configs.recommended,

  {
    languageOptions: {
      parserOptions: {
        // Type-aware linting resolves each file through its nearest
        // tsconfig.json, so the rules below can use the type checker.
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // The monorepo targets ES2024, so these are safe to require.
      "no-console": ["warn", { allow: ["warn", "error"] }],
      eqeqeq: ["error", "always", { null: "ignore" }],
      "prefer-const": "error",
      "no-var": "error",
      "object-shorthand": ["error", "always"],

      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/consistent-type-imports": [
        "error",
        { prefer: "type-imports", fixStyle: "inline-type-imports" },
      ],
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": "error",
      "@typescript-eslint/require-await": "error",
    },
  },

  {
    files: ["**/*.test.ts", "**/vitest.config.ts"],
    languageOptions: {
      parserOptions: {
        // Test files are excluded from the build tsconfig, so they are
        // linted without type information. The type-aware rules are
        // switched off for them accordingly.
        project: false,
        projectService: false,
      },
    },
    rules: {
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-floating-promises": "off",
      "@typescript-eslint/no-misused-promises": "off",
      "@typescript-eslint/require-await": "off",
    },
  },
);
