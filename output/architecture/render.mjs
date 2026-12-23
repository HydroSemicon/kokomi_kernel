import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const directory = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(directory, "../..");
const cli = process.env.MERMAID_CLI_PATH
    ?? path.join(root, "data/runtime/diagram-tools/node_modules/@mermaid-js/mermaid-cli/src/cli.js");
const browser = process.env.PUPPETEER_EXECUTABLE_PATH;
if (!browser) throw new Error("Set PUPPETEER_EXECUTABLE_PATH to the installed Chrome/Chromium executable.");
await fs.access(cli);
await fs.access(browser);
const launchConfig = path.join(root, "data/runtime/diagram-tools/puppeteer.json");
await fs.mkdir(path.dirname(launchConfig), { recursive: true });
await fs.writeFile(launchConfig, JSON.stringify({ executablePath: browser, headless: true }), "utf8");
const figures = [
    ["kernel-overview", "全体概要"],
    ["kernel-detail", "カーネル内部の詳細"],
    ["memory-flow", "記憶保存の流れ"],
];
const sections = [];
for (const [name, title] of figures) {
    for (const extension of ["svg", "png"]) {
        const args = [cli, "-i", path.join(directory, `${name}.mmd`), "-o", path.join(directory, `${name}.${extension}`),
            "-c", path.join(directory, "mermaid-config.json"), "-p", launchConfig,
            "-b", "white", "-s", "2"];
        await run(process.execPath, args, { cwd: root, windowsHide: true, timeout: 120000, maxBuffer: 2 * 1024 * 1024 });
        console.log(`${name}.${extension}`);
    }
    const source = await fs.readFile(path.join(directory, `${name}.mmd`), "utf8");
    sections.push(`## ${title}\n\n[SVG](${name}.svg) · [PNG](${name}.png) · [Mermaidソース](${name}.mmd)\n\n\`\`\`mermaid\n${source.trim()}\n\`\`\`\n`);
}
await fs.writeFile(path.join(directory, "kernel-architecture.md"),
    "# Kokomi Kernel アーキテクチャ\n\n"
    + "作成時のローカルmain（`b62121a`）と、姿勢モニター・運用画面の未コミット変更を含む実装を参照。"
    + "設定上の既定経路を示す図であり、実機やサービスの稼働状態を表すものではない。"
    + "詳細な前提と参照先は [README](README.md) を参照。図は `.mmd` から再生成する。\n\n"
    + sections.join("\n"), "utf8");
