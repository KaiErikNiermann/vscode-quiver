const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const puppeteer = require("puppeteer-core");
const vscode = require("vscode");

const DEBUG_PORT = process.env.VSCODE_QUIVER_E2E_DEBUG_PORT ?? "9333";
const FIXTURE_PATH = process.env.VSCODE_QUIVER_E2E_FIXTURE;

function sleep(milliseconds) {
  return new Promise((resolve) => {
    setTimeout(resolve, milliseconds);
  });
}

async function connectToDebugBrowser(timeoutMs) {
  const startedAt = Date.now();
  let lastError;
  while (Date.now() - startedAt < timeoutMs) {
    try {
      return await puppeteer.connect({
        browserURL: `http://127.0.0.1:${String(DEBUG_PORT)}`,
        defaultViewport: null,
      });
    } catch (error) {
      lastError = error;
      await sleep(250);
    }
  }
  const detail =
    lastError instanceof Error ? lastError.message : String(lastError ?? "unknown");
  throw new Error(`Timed out connecting to VS Code debug browser: ${detail}`);
}

async function findWorkbenchPage(browser, timeoutMs) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    const pages = await browser.pages();
    const workbench = pages.find((page) => page.url().includes("workbench"));
    if (workbench !== undefined) {
      return workbench;
    }
    if (pages.length > 0) {
      return pages[0];
    }
    await sleep(200);
  }
  throw new Error("No VS Code workbench page found.");
}

async function findQuiverFrame(page, timeoutMs) {
  const startedAt = Date.now();
  while (Date.now() - startedAt < timeoutMs) {
    for (const frame of page.frames()) {
      try {
        const status = await frame.$("#vscode-quiver-status");
        if (status !== null) {
          return frame;
        }
      } catch {
        // Ignore detached/transient frames while workbench settles.
      }
    }
    await sleep(200);
  }
  throw new Error("Timed out waiting for q.uiver webview frame.");
}

async function openFixtureAndPanel() {
  assert.ok(FIXTURE_PATH, "VSCODE_QUIVER_E2E_FIXTURE env variable is required.");
  const uri = vscode.Uri.file(FIXTURE_PATH);
  const document = await vscode.workspace.openTextDocument(uri);
  await vscode.window.showTextDocument(document, {
    preview: false,
    preserveFocus: false,
  });
  await vscode.commands.executeCommand("vscode-quiver.openPanel");
}

async function waitForReadyStatus(frame) {
  await frame.waitForFunction(
    () => {
      const status = document.querySelector("#vscode-quiver-status");
      if (!(status instanceof HTMLElement)) {
        return false;
      }
      const value = status.textContent ?? "";
      return value.includes("q.uiver ready");
    },
    { timeout: 30_000 },
  );
}

// Two vertices and an arrow, in quiver's base64 format: [version, vertex count, ...cells].
const DIAGRAM = [0, 2, [0, 0, "A"], [1, 0, "B"], [0, 1]];

// What only fails inside a real webview: the label colour under the dark theme, and upstream
// saving through the history API, which rejects the cross-origin export URL.
async function checkThemeAndSave(frame) {
  await frame.evaluate((diagram) => {
    window.__quiverErrors = [];
    window.addEventListener("error", (event) => {
      window.__quiverErrors.push(String(event.message));
    });
    // Absolute: a relative URL would resolve against the page's <base>, another origin.
    const page = window.location.href.split("#")[0];
    history.replaceState({}, "", `${page}#q=${btoa(JSON.stringify(diagram))}`);
    window.dispatchEvent(new PopStateEvent("popstate"));
  }, DIAGRAM);
  await frame.waitForSelector(".vertex .label .katex", { timeout: 10_000 });

  const click = (name) => frame.$eval(`.action[data-name="${name}"]`, (action) => action.click());
  const labelColour = () =>
    frame.$eval(".vertex .label .katex", (label) => getComputedStyle(label).color);

  const light = await labelColour();
  await click("dark-theme");
  const dark = await labelColour();

  await frame.evaluate(() => {
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true, cancelable: true }),
    );
  });
  const autosaveOffered = await frame.$eval(
    '.action[data-name="autosave-on"]',
    (action) => getComputedStyle(action).display !== "none",
  );
  await click("save");
  await sleep(500);

  const errors = await frame.evaluate(() => window.__quiverErrors);
  assert.deepEqual(
    { autosaveOffered, errors, labelChangedInDarkTheme: light !== dark },
    { autosaveOffered: false, errors: [], labelChangedInDarkTheme: true },
    `light label ${light}, dark label ${dark}`,
  );
}

async function run() {
  await openFixtureAndPanel();
  const browser = await connectToDebugBrowser(45_000);
  try {
    const workbench = await findWorkbenchPage(browser, 30_000);
    const quiverFrame = await findQuiverFrame(workbench, 30_000);
    await waitForReadyStatus(quiverFrame);

    const statusText = await quiverFrame.$eval(
      "#vscode-quiver-status",
      (element) => element.textContent?.trim() ?? "",
    );
    assert.ok(
      statusText.includes("q.uiver ready"),
      `Expected ready status in webview, got: ${statusText}`,
    );
    await checkThemeAndSave(quiverFrame);
  } finally {
    // Not close(): that quits VS Code itself before the result gets back.
    await browser.disconnect();
  }
}

function report(name, text) {
  fs.writeFileSync(path.join(path.dirname(FIXTURE_PATH), name), text);
}

// VS Code forwards only an exit code, so leave the outcome for the runner: the reason for a
// failure, and proof that a pass really ran the checks.
module.exports = {
  run: () =>
    run().then(
      () => report("passed.txt", "webview ready, dark theme and save checked"),
      (error) => {
        report("failure.txt", String(error?.stack ?? error));
        throw error;
      },
    ),
};
