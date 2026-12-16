// Builds the site into dist/: the page (src/main.ts) and nest-pack's worker as modules, nest-pack's engine as a chunk
// loaded only when asked for, and public/ copied. `--serve`: rebuilds on every change and serves dist/ on localhost.
import * as esbuild from "esbuild";
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";

const serve = process.argv.includes("--serve");
rmSync("dist", { recursive: true, force: true });
mkdirSync("dist");
cpSync("public", "dist", { recursive: true });
// the licences of all the code built in: nest-bench's own, then nest-pack's notices (sparrow, jagua-rs, SVGnest, Clipper...)
writeFileSync("dist/THIRD-PARTY.md", `# Licences\n\nnest-bench: MIT, see LICENSE below.\n\n${readFileSync("LICENSE", "utf8")}\n\n` +
  `## clipper-lib (Boost Software License 1.0), for meshes' outlines\n\nClipper 6.4.2 by Angus Johnson; JavaScript by Timo.\n\n${readFileSync("licenses/BSL-1.0.txt", "utf8")}\n\n` +
  `## @noble/hashes (MIT), for SHA-256 on HTTP previews\n\n${readFileSync("node_modules/@noble/hashes/LICENSE", "utf8")}\n\n` +
  `## fflate (MIT), for 3MF files\n\n${readFileSync("node_modules/fflate/LICENSE", "utf8")}\n\n` +
  `## nest-pack (MIT)\n\n${readFileSync("node_modules/nest-pack/LICENSE", "utf8")}\n\n${readFileSync("node_modules/nest-pack/THIRD-PARTY.md", "utf8")}`);

const options = {
  entryPoints: { app: "src/main.ts", worker: "node_modules/nest-pack/src/worker.js" },
  outdir: "dist",
  bundle: true,
  splitting: true,
  format: "esm",
  target: "es2022",
  minify: !serve,
  sourcemap: serve,
  chunkNames: "chunks/[name]-[hash]",
  logLevel: "info",
};

if (serve) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
  const { port } = await ctx.serve({ servedir: "dist", port: Number(process.env.PORT) || 8417 });
  console.log(`nest-bench: http://localhost:${port}/`);
} else {
  await esbuild.build(options);
  // The page asks for this build's script and style by a version (their hash): GitHub Pages lets browsers keep each
  // file 10 minutes, so after a push a browser could otherwise pair the new page with the old script (New, saving and
  // backups then did nothing). The worker takes the script's version (main.ts).
  const hash = createHash("sha256");
  for (const f of ["app.js", "worker.js", "style.css"]) hash.update(readFileSync(`dist/${f}`));
  const v = hash.digest("hex").slice(0, 12);
  const page = readFileSync("dist/index.html", "utf8");
  const versioned = page.replace('href="style.css"', `href="style.css?v=${v}"`).replace('src="app.js"', `src="app.js?v=${v}"`);
  if (versioned === page || !versioned.includes(`app.js?v=${v}`) || !versioned.includes(`style.css?v=${v}`)) throw new Error("index.html: app.js or style.css not found to version");
  writeFileSync("dist/index.html", versioned);
}
