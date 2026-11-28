import { execFileSync } from 'node:child_process';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** cp-anywhere (WayScience/cp-anywhere) has no working npm/crates.io release
 * yet — its own publish-npm.yml CI fails at the final `npm publish` auth
 * step (unrelated to the build itself: see that repo's Actions history).
 * Its .wasm bindings build cleanly from source with the already-installed
 * Rust + wasm-pack toolchain, so this vendors a pinned source commit the
 * same way setup-model.mjs pins a model release: checksum-free here only
 * because there is no stable artifact URL to check a hash against, but the
 * commit SHA pin is exact and the local build is reproducible from it.
 * Bump COMMIT to track a newer cp-anywhere commit; rerun to rebuild. */
export const CP_ANYWHERE_PIN = Object.freeze({
  repository: 'WayScience/cp-anywhere',
  commit: 'b762bcdffd1825fab9be8cdbbc666b1c6638a34f', // tag v0.0.2
  crate: 'cp_anywhere_wasm',
});

const root = fileURLToPath(new URL('..', import.meta.url));

function sh(command, args, options = {}) {
  console.log(`$ ${command} ${args.join(' ')}`);
  return execFileSync(command, args, {
    stdio: options.encoding ? ['inherit', 'pipe', 'inherit'] : 'inherit',
    ...options,
  });
}

function haveToolchain() {
  for (const [command, args] of [
    ['wasm-pack', ['--version']],
    ['rustc', ['--version']],
    ['python3', ['--version']],
  ]) {
    try {
      execFileSync(command, args, { stdio: 'ignore' });
    } catch {
      return command;
    }
  }
  return undefined;
}

export async function setupCpAnywhere(targetDir = join(root, 'vendor/cp-anywhere/pkg')) {
  const marker = join(targetDir, '.commit');
  try {
    if ((await readFile(marker, 'utf8')).trim() === CP_ANYWHERE_PIN.commit) {
      console.log(`cp-anywhere @ ${CP_ANYWHERE_PIN.commit} already vendored at ${targetDir}`);
      return targetDir;
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const missing = haveToolchain();
  if (missing)
    throw new Error(
      `cp-anywhere's WASM build needs '${missing}' on PATH (install Rust via rustup, ` +
        `'rustup target add wasm32-unknown-unknown', and wasm-pack — see ` +
        `https://github.com/${CP_ANYWHERE_PIN.repository}/blob/main/docs/wasm.md).`,
    );
  const scratch = join(tmpdir(), `cp-anywhere-build-${CP_ANYWHERE_PIN.commit.slice(0, 12)}`);
  await rm(scratch, { recursive: true, force: true });
  await mkdir(scratch, { recursive: true });
  sh('git', ['init', '-q'], { cwd: scratch });
  sh('git', ['remote', 'add', 'origin', `https://github.com/${CP_ANYWHERE_PIN.repository}.git`], {
    cwd: scratch,
  });
  sh('git', ['fetch', '--depth', '1', 'origin', CP_ANYWHERE_PIN.commit], { cwd: scratch });
  sh('git', ['checkout', '-q', 'FETCH_HEAD'], { cwd: scratch });
  const atCommit = sh('git', ['rev-parse', 'HEAD'], { cwd: scratch, encoding: 'utf8' }).trim();
  if (atCommit !== CP_ANYWHERE_PIN.commit)
    throw new Error(`Fetched ${atCommit}, expected pinned ${CP_ANYWHERE_PIN.commit}`);
  sh('python3', ['scripts/wasm/build_package.py'], { cwd: scratch });
  const builtPkg = join(scratch, 'crates', CP_ANYWHERE_PIN.crate, 'pkg');
  await rm(targetDir, { recursive: true, force: true });
  await mkdir(targetDir, { recursive: true });
  await cp(builtPkg, targetDir, { recursive: true });
  await writeFile(marker, `${CP_ANYWHERE_PIN.commit}\n`);
  await rm(scratch, { recursive: true, force: true });
  console.log(`Built and vendored cp-anywhere @ ${CP_ANYWHERE_PIN.commit} -> ${targetDir}`);
  return targetDir;
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  await setupCpAnywhere();
}
