/**
 * Root ESLint entrypoint.
 *
 * The configuration lives in `@craft/eslint-config` so that it can pin the
 * TypeScript 6 API independently from the TypeScript 7 compiler used for
 * builds. See that package for the rationale.
 */
import craftConfig from "@craft/eslint-config";

export default craftConfig;
