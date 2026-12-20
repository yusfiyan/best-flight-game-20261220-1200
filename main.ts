// ISLAND POST hand-in program (Node 22, standard library only).
// The deliverable is the game/ folder beside this file: plain
// static files a desktop browser loads offline. Running this
// program stages game/ and screenshots/ into the output directory
// and writes dossier.json there with the vendored make.fun library,
// byte-for-byte the same on every run. The grader writes to
// /output; locally, MAKEFUN_OUTPUT_DIR stands in for it:
//   mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts

import { cpSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDossier, DossierError, type DossierCaps } from './vendor/makefun-game.ts';

const entryDir = fileURLToPath(new URL('.', import.meta.url));
const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Mirror one entry folder into the output tree, creating the
// destination first. A missing optional folder is skipped.
function stageFolder(name: string, required: boolean): void {
  const from = join(entryDir, name);
  const to = join(outputDir, name);
  mkdirSync(to, { recursive: true });
  if (existsSync(from)) {
    cpSync(from, to, { recursive: true });
  } else if (required) {
    throw new Error(`required folder missing: ${name}`);
  }
}

mkdirSync(outputDir, { recursive: true });
stageFolder('game', true);
stageFolder('screenshots', false);

// Scorer caps. text_max_bytes shapes the dossier bytes; the rest
// refuse up front what the scorer would refuse later: more than 4
// screenshots or one over 256 KiB, more than 993 files under game/
// or 48 MiB of game content, any game/ path over 1000 bytes.
const caps: DossierCaps = {
  text_max_bytes: 163840,
  screenshots: { max: 4, max_bytes: 262144 },
  game_max_files: 993,
  game_max_bytes: 50331648,
  game_path_max_bytes: 1000,
};

try {
  const dossier = buildDossier(outputDir, caps);
  writeFileSync(join(outputDir, 'dossier.json'), dossier);
} catch (err) {
  if (!(err instanceof DossierError)) throw err;
  console.error(`main.ts: no dossier.json written: ${err.message}`);
  process.exitCode = 1;
}
