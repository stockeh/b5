import { cpSync, lstatSync, realpathSync, unlinkSync } from "node:fs";

// Vercel copies public/ into its static output and rejects a directory
// symlink back into the checkout. Keep the live link for local development.
if (process.env.VERCEL === "1" && process.env.CI) {
  const source = "cars/1998b5a4/public/b5";
  const output = "public/b5";
  if (lstatSync(output, { throwIfNoEntry: false })?.isSymbolicLink()) {
    if (realpathSync(output) !== realpathSync(source)) {
      throw new Error("Unexpected car asset link in public/b5");
    }
    unlinkSync(output);
  }
  cpSync(source, output, { recursive: true });
}
