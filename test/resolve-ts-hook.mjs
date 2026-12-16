// Test only: lets Node resolve extensionless relative imports, the same way the Forge bundler does.
import { registerHooks } from "node:module";
import { existsSync } from "node:fs";

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (/^\.\.?\//.test(specifier) && !/\.[cm]?[jt]sx?$/.test(specifier) && context.parentURL) {
      try {
        return nextResolve(specifier, context);
      } catch (err) {
        for (const ext of [".ts", ".tsx", "/index.ts"]) {
          const candidate = new URL(specifier + ext, context.parentURL);
          if (existsSync(candidate)) return nextResolve(specifier + ext, context);
        }
        throw err;
      }
    }
    return nextResolve(specifier, context);
  },
});
