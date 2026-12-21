#!/usr/bin/env node

const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { runTests } = require("@vscode/test-electron");

const DEFAULT_DEBUG_PORT = "9333";

async function makeWorkspace() {
  const workspaceDir = await fs.mkdtemp(path.join(os.tmpdir(), "vscode-quiver-e2e-"));
  const fixturePath = path.join(workspaceDir, "Fixture.txt");
  await fs.writeFile(fixturePath, "vscode-quiver smoke fixture\n", "utf8");
  return { fixturePath, workspaceDir };
}

async function main() {
  const extensionRoot = path.resolve(__dirname, "..");
  const debugPort = process.env.VSCODE_QUIVER_E2E_DEBUG_PORT ?? DEFAULT_DEBUG_PORT;
  const { fixturePath, workspaceDir } = await makeWorkspace();
  const extensionTestsPath = path.join(__dirname, "quiver-puppeteer-suite.cjs");
  // Only an explicit Electron binary replaces the downloaded VS Code. The `code` on PATH is the
  // command-line launcher, which exits 0 at once without running the suite.
  const codeExecutable = process.env.VSCODE_QUIVER_VSCODE_EXECUTABLE?.trim();

  try {
    await runTests({
      extensionDevelopmentPath: extensionRoot,
      extensionTestsEnv: {
        ...process.env,
        VSCODE_QUIVER_E2E_DEBUG_PORT: String(debugPort),
        VSCODE_QUIVER_E2E_FIXTURE: fixturePath,
      },
      extensionTestsPath,
      launchArgs: [
        workspaceDir,
        `--remote-debugging-port=${String(debugPort)}`,
        "--disable-updates",
        "--skip-release-notes",
        "--skip-welcome",
        "--disable-workspace-trust",
      ],
      reuseMachineInstall: false,
      ...(codeExecutable ? { vscodeExecutablePath: codeExecutable } : {}),
    });
    // Rejects when the suite never ran, whatever the exit code said.
    const passed = await fs.readFile(path.join(workspaceDir, "passed.txt"), "utf8");
    console.log(`vscode-quiver E2E passed: ${passed}`);
  } catch (error) {
    const reason = await fs.readFile(path.join(workspaceDir, "failure.txt"), "utf8").catch(() => "");
    console.error(reason);
    throw error;
  } finally {
    if (process.env.VSCODE_QUIVER_E2E_KEEP_WORKSPACE !== "1") {
      await fs.rm(workspaceDir, {
        force: true,
        recursive: true,
      });
    }
  }
}

main().catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`vscode-quiver Puppeteer E2E failed: ${message}`);
  process.exitCode = 1;
});
