// Afterglow performance measurements. Usage: node run.mjs <views|soak|app|backend|multi|startup> [options]
// See README.md.
import { parseArgs } from "./lib/common.mjs";

const args = parseArgs(process.argv.slice(2));
const mode = args._[0];
const modes = {
  views: () => import("./modes/views.mjs"),
  soak: () => import("./modes/soak.mjs"),
  app: () => import("./modes/app.mjs"),
  backend: () => import("./modes/backend.mjs"),
  multi: () => import("./modes/multi.mjs"),
  startup: () => import("./modes/startup.mjs"),
};
if (!modes[mode]) {
  console.error("usage: node run.mjs <views|soak|app|backend|multi|startup> [--out FILE] [--views a,b] [--fps-cap fps=0] [--minutes N] [--seconds N]");
  process.exit(2);
}
try {
  const m = await modes[mode]();
  await m.run(args);
  process.exit(0);
} catch (err) {
  console.error(err?.stack || err);
  process.exit(1);
}
