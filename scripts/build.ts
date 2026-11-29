/**
 * Сборка одиночного dist/RenoPulse.exe.
 *
 * Запуск: bun run build
 * Флаги:  --no-minify  --no-icon  --outfile <path>
 */
import { existsSync, mkdirSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
const args = process.argv.slice(2);

function flag(name: string): boolean {
  return args.includes(`--${name}`);
}

function value(name: string, fallback: string): string {
  const index = args.indexOf(`--${name}`);
  if (index >= 0 && args[index + 1]) return args[index + 1] as string;
  const prefixed = args.find((arg) => arg.startsWith(`--${name}=`));
  return prefixed ? prefixed.slice(name.length + 3) : fallback;
}

const pkg = (await Bun.file(join(ROOT, "package.json")).json()) as {
  name: string;
  version: string;
  description: string;
};

const iconPath = join(ROOT, "assets", "icon.ico");
const outfile = resolve(ROOT, value("outfile", join("dist", "RenoPulse.exe")));
const entry = join(ROOT, "src", "index.ts");

if (!flag("no-icon")) {
  if (flag("icon") || !existsSync(iconPath)) {
    console.log("→ Генерация иконки…");
    const icon = Bun.spawn([process.execPath, "run", join(ROOT, "scripts", "make-icon.ts")], {
      cwd: ROOT,
      stdout: "inherit",
      stderr: "inherit",
    });
    if ((await icon.exited) !== 0) {
      console.error("Не удалось сгенерировать иконку");
      process.exit(1);
    }
  }
}

mkdirSync(dirname(outfile), { recursive: true });

const buildArgs = [
  "build",
  entry,
  "--compile",
  "--target=bun-windows-x64",
  "--outfile",
  outfile,
  "--windows-hide-console",
  `--windows-title=RenoPulse`,
  `--windows-description=${pkg.description}`,
  `--windows-publisher=RenoPulse`,
  `--windows-version=${pkg.version}.0`,
];

if (!flag("no-minify")) buildArgs.push("--minify");
if (!flag("no-icon") && existsSync(iconPath)) buildArgs.push(`--windows-icon=${iconPath}`);

console.log(`→ Сборка ${outfile}`);
const started = Date.now();
const build = Bun.spawn([process.execPath, ...buildArgs], {
  cwd: ROOT,
  stdout: "inherit",
  stderr: "inherit",
});

const code = await build.exited;
if (code !== 0) {
  console.error(`Сборка завершилась с кодом ${code}`);
  process.exit(code);
}

const sizeMb = (statSync(outfile).size / 1024 / 1024).toFixed(1);
const seconds = ((Date.now() - started) / 1000).toFixed(1);
console.log(`\n✓ Готово: ${outfile}`);
console.log(`  ${sizeMb} МБ · ${seconds} с · ${pkg.name} ${pkg.version}`);
