const esbuild = require("esbuild");
const fs = require("fs");
const path = require("path");

const cliDir = path.resolve(__dirname, "..");
const appDir = path.resolve(cliDir, "..");
const { readEnv } = require(path.join(appDir, "src", "shared", "brand", "index.cjs"));
const cliAppDir = readEnv("CLI_APP_DIR") || path.join(cliDir, "app");
const cliMitmDir = path.join(cliAppDir, "src", "mitm");
// Bundle everything — no externals. This keeps MITM runtime self-contained so
// it can be copied to DATA_DIR/runtime/ and spawned from there (escapes
// node_modules file locks that block `npm i -g <package>@latest` on Windows).
const ENTRIES = ["server.js"];

// Stub .git files scanned by esbuild
const gitStubPlugin = {
  name: "git-stub",
  setup(build) {
    build.onResolve({ filter: /\.git/ }, (args) => ({ path: args.path, namespace: "git-stub" }));
    build.onLoad({ filter: /.*/, namespace: "git-stub" }, () => ({
      contents: "module.exports={}",
      loader: "js",
    }));
  },
};

async function run() {
  const mitmSrc = path.join(appDir, "src", "mitm");
  for (const entry of ENTRIES) {
    const output = path.join(cliMitmDir, entry);
    await esbuild.build({
      entryPoints: [path.join(mitmSrc, entry)],
      bundle: true,
      minify: true,
      platform: "node",
      target: "node18",
      plugins: [gitStubPlugin],
      outfile: output,
    });
    console.log(`✅ bundled + minified → ${output}`);
  }

  // Ship only the bundles, not the plain MITM sources copied in by build-cli.
  const keep = new Set(ENTRIES);
  for (const name of fs.readdirSync(cliMitmDir)) {
    if (!keep.has(name)) fs.rmSync(path.join(cliMitmDir, name), { recursive: true, force: true });
  }
  console.log("✅ Removed plain MITM files from CLI bundle");
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
