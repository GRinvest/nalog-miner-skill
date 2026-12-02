/**
 * npm runs this on install.
 * A global install (`npm i -g github:…`) does not install devDependencies,
 * so TypeScript is absent and a rebuild cannot run. The repository ships
 * dist/, so that install skips the rebuild. A dev install has TypeScript
 * and rebuilds.
 */
import { existsSync } from "node:fs";
import { spawnSync } from "node:child_process";

const tsc = "node_modules/typescript/bin/tsc";
const cli = "dist/src/cli.js";

if (!existsSync(tsc)) {
  if (existsSync(cli)) {
    console.log("prepare: dist/src/cli.js is already built; TypeScript is not installed, skip rebuild");
    process.exit(0);
  }
  console.error("prepare: TypeScript is not installed and dist/src/cli.js is missing.");
  console.error("A global install needs the committed dist/. A dev install needs: npm install && npm run build.");
  process.exit(1);
}

const result = spawnSync(process.execPath, [tsc, "-p", "tsconfig.json"], { stdio: "inherit" });
process.exit(result.status ?? 1);
