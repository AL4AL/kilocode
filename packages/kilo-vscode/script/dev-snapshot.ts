#!/usr/bin/env bun
import { $ } from "bun"
import { createRequire } from "node:module"
import { join, dirname } from "node:path"
import { tmpdir } from "node:os"
import { chmodSync, copyFileSync, rmSync, mkdirSync, existsSync } from "node:fs"
import {
  copyKiloSandboxWorker,
  copySandboxResources,
  copyTreeSitterResources,
} from "../src/services/cli-backend/cli-resources"
import { ensureFfmpegForTarget } from "./ffmpeg-helper"

const mode = process.argv[2] ?? "install"
const shouldInstall = mode === "install"
// When set, build and tag the VSIX for one platform (e.g. `win32-x64`) so VS
// Code refuses to install it on other platforms. Unset keeps the universal
// snapshot VSIX.
const targets = {
  "linux-x64": { dir: "@kilocode/cli-linux-x64", bin: "kilo" },
  "linux-arm64": { dir: "@kilocode/cli-linux-arm64", bin: "kilo" },
  "alpine-x64": { dir: "@kilocode/cli-linux-x64-musl", bin: "kilo" },
  "alpine-arm64": { dir: "@kilocode/cli-linux-arm64-musl", bin: "kilo" },
  "darwin-x64": { dir: "@kilocode/cli-darwin-x64", bin: "kilo" },
  "darwin-arm64": { dir: "@kilocode/cli-darwin-arm64", bin: "kilo" },
  "win32-x64": { dir: "@kilocode/cli-windows-x64", bin: "kilo.exe" },
  "win32-arm64": { dir: "@kilocode/cli-windows-arm64", bin: "kilo.exe" },
} as const
type Target = keyof typeof targets

const requested = process.env.KILO_VSIX_TARGET?.trim().toLowerCase() || undefined
if (requested && !(requested in targets)) {
  throw new Error(`Unsupported KILO_VSIX_TARGET: ${requested}. Expected: ${Object.keys(targets).join(", ")}`)
}
const target = requested as Target | undefined
const host = `${process.platform === "win32" ? "win32" : process.platform}-${process.arch}`
if (shouldInstall && target && target !== host) {
  throw new Error(`Cannot install a ${target} VSIX on ${host}; build it on a matching host or install it there.`)
}

const root = join(import.meta.dir, "..")
const pkgPath = join(root, "package.json")

async function prepare(target: Target) {
  const cli = join(root, "..", "opencode")
  console.log(`\n🔧 Building CLI for ${target}...`)
  await $`bun run script/build.ts --target ${target} --skip-install`.cwd(cli)

  const config = targets[target]
  const source = join(cli, "dist", config.dir, "bin", config.bin)
  if (!existsSync(source)) throw new Error(`CLI binary not found at ${source}`)

  console.log(`\n📦 Staging ${target} CLI assets...`)
  const bin = join(root, "bin")
  rmSync(bin, { recursive: true, force: true })
  mkdirSync(bin, { recursive: true })
  const dest = join(bin, config.bin)
  copyFileSync(source, dest)
  await copyTreeSitterResources(source, dest)
  await copySandboxResources(source, dest)
  await copyKiloSandboxWorker(source, dest)
  if (config.bin !== "kilo.exe") chmodSync(dest, 0o755)
  await ensureFfmpegForTarget(target, bin)
}

const pkg = await Bun.file(pkgPath).json()
const sha = (await $`git rev-parse --short HEAD`.text()).trim()
const user =
  (await $`git config --get --default local user.name`.text())
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "local"
const releaseVersion = process.env.KILO_VSIX_VERSION?.trim()
const snapshotVersion = releaseVersion || `${pkg.version}-snapshot+${sha}.${user}`

console.log(`Building snapshot version: ${snapshotVersion}`)
console.log(`Base version: ${pkg.version}`)
console.log(`Commit: ${sha}`)
console.log(`Mode: ${mode}`)
if (target) console.log(`VSIX target: ${target}`)
console.log()

console.log("🧹 Cleaning build directories...")
const dist = join(root, "dist")
if (existsSync(dist)) {
  rmSync(dist, { recursive: true, force: true })
  console.log("  ✓ Cleaned dist/")
}

const outDir = join(tmpdir(), "kilo-vscode-snapshots")
mkdirSync(outDir, { recursive: true })

console.log("\n📦 Preparing SDK...")
await $`bun run prepare:sdk`.cwd(root)

if (target) {
  await prepare(target)
} else {
  console.log("\n🔧 Preparing CLI binary...")
  await $`bun script/local-bin.ts --compiled`.cwd(root)
}

console.log("\n🔧 Validating extension...")
await $`bun run build:check:production`.cwd(root)

console.log("\n📦 Packaging VSIX...")
const suffix = target ? `-${target}` : ""
const vsixPath = join(outDir, `kilo-vscode-snapshot-${sha}-${user}${suffix}.vsix`)
const require = createRequire(import.meta.url)
const vsceRequire = createRequire(require.resolve("@vscode/vsce"))
if (shouldInstall) {
  // Local installs favor fast packaging and extraction over archive size.
  type Options = Record<string, unknown>
  type Zip = {
    addFile(path: string, name: string, options?: Options): void
    addBuffer(data: Uint8Array, name: string, options?: Options): void
  }
  const yazl = vsceRequire("yazl") as { ZipFile: { prototype: Zip } }
  const zip = yazl.ZipFile.prototype
  const file = zip.addFile
  const buffer = zip.addBuffer
  zip.addFile = function (this: Zip, path, name, options) {
    return file.call(this, path, name, { ...options, compress: false })
  }
  zip.addBuffer = function (this: Zip, data, name, options) {
    return buffer.call(this, data, name, { ...options, compress: false })
  }
}
const { createVSIX } = await import("@vscode/vsce")
await createVSIX({
  cwd: root,
  packagePath: vsixPath,
  version: snapshotVersion,
  updatePackageJson: false,
  dependencies: false,
  skipLicense: true,
  target,
})

if (shouldInstall) {
  const execPath = process.env.VSCODE_EXEC_PATH ?? ""
  const isInsiders = execPath.toLowerCase().includes("insiders")
  const name = isInsiders ? "code-insiders" : "code"
  const winPath = process.platform === "win32" && execPath ? join(dirname(execPath), "bin", name + ".cmd") : ""
  const cli = winPath && existsSync(winPath) ? winPath : name
  console.log(`\n🚀 Installing to ${cli}...`)
  await $`${cli} --force --install-extension ${vsixPath}`

  console.log(`\n✅ Successfully installed snapshot extension!`)
  console.log(`   Version: ${snapshotVersion}`)
}
