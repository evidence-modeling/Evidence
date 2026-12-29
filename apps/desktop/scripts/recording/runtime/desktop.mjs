import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { constants } from 'node:fs';
import { cp } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { chromium } from 'playwright-core';
import pkg from '../../../package.json' with { type: 'json' };
import { root, treeDigest, withRecordingTemp } from './workspace.mjs';

export const checkBuild =
  process.env.EVIDENCE_DEMO_CHECK_BUILD ||
  path.join(
    root,
    'apps/desktop/out/check',
    pkg.productName + '-' + process.platform + '-' + process.arch,
  );
const mac = process.platform === 'darwin';
const executable = mac
  ? path.join(
      pkg.productName + '.app',
      'Contents',
      'MacOS',
      'evidence-modeling',
    )
  : process.platform === 'win32'
    ? 'evidence-modeling.exe'
    : 'evidence-modeling';

export function isolatedEnvironment(temp, source = process.env) {
  const env = {
    HOME: temp,
    EVIDENCE_WORKSPACE_PARENT: temp,
    USERPROFILE: temp,
    APPDATA: temp,
    LOCALAPPDATA: temp,
    XDG_CONFIG_HOME: temp,
    EVIDENCE_DISABLE_AUTO_UPDATE: '1',
  };
  for (const key of [
    'PATH',
    'SystemRoot',
    'LANG',
    'DISPLAY',
    'WAYLAND_DISPLAY',
    'XDG_RUNTIME_DIR',
    'XAUTHORITY',
  ])
    if (source[key]) env[key] = source[key];
  if (process.platform !== 'win32') env.SHELL = '/bin/sh';
  return env;
}

async function deadline(promise, ms, message) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export async function ready(page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );
  });
}

export async function openEditor(dashboard, workspace) {
  const [page] = await Promise.all([
    dashboard.context().waitForEvent('page', { timeout: 30000 }),
    dashboard
      .evaluate(
        (root) => window.evidenceAPI.projects.openEditorWindow(root),
        workspace,
      )
      .catch((error) => {
        // Opening an editor can close its launcher before the IPC promise resolves.
        if (!dashboard.isClosed()) throw error;
      }),
  ]);
  await page
    .getByRole('region', { name: '业务故事', exact: true })
    .waitFor({ timeout: 30000 });
  await ready(page);
  return page;
}

export const workbenchMenu = (page) =>
  page
    .getByRole('banner', { name: '工作台顶栏', exact: true })
    .getByRole('button', { name: '更多工作台操作', exact: true });

export async function workbenchAction(page, name) {
  await workbenchMenu(page).click();
  return page.getByRole('menuitem', { name, exact: true });
}

export async function waitForDeliveryCheck(page, timeout) {
  const status = await workbenchAction(page, '交付 · 模型检查通过');
  try {
    await status.waitFor({ timeout });
  } finally {
    await page.keyboard.press('Escape');
    await page.getByRole('menu').waitFor({ state: 'hidden' });
  }
}

export const workbenchLens = (page, lens) =>
  page.locator(`[data-workbench-lens="${lens}"]`);

export async function enterEngineering(page) {
  if (
    (await workbenchLens(page, 'business')
      .or(workbenchLens(page, 'engineering'))
      .getAttribute('data-workbench-lens')) === 'business'
  ) {
    await (await workbenchAction(page, '工程视角')).click();
    await workbenchLens(page, 'engineering').waitFor();
  }
}

export async function enterBusiness(page) {
  if (
    (await workbenchLens(page, 'business')
      .or(workbenchLens(page, 'engineering'))
      .getAttribute('data-workbench-lens')) === 'engineering'
  ) {
    await page
      .getByRole('button', { name: '返回业务视角', exact: true })
      .click();
    await workbenchLens(page, 'business').waitFor();
  }
}

export async function showStoryDetails(page) {
  const story = page.getByRole('region', { name: '业务故事', exact: true });
  await story.waitFor();
  if (await workbenchLens(page, 'engineering').isVisible()) return story;
  const prose = story.getByRole('region', { name: '业务故事复述' });
  await prose.waitFor();
  const endRetelling = prose.getByRole('button', {
    name: '结束复述',
    exact: true,
  });
  if (await endRetelling.isVisible()) await endRetelling.click();
  const operations = prose
    .getByText('故事操作', { exact: true })
    .and(prose.locator('summary'));
  const details = prose.getByRole('button', { name: '详细过程', exact: true });
  if (!(await details.isVisible())) await operations.click();
  await details.click();
  return story;
}

export function withDesktop(signal, run, signer, temp, simulationGrant) {
  const launch = (directory) =>
    runDesktop(signal, run, signer, directory, simulationGrant);
  return temp ? launch(temp) : withRecordingTemp(launch);
}

async function runDesktop(signal, run, signer, temp, simulationGrant) {
  signal.throwIfAborted();
  const bundle = path.join(temp, 'installed');
  let gui, closed, browser;
  const terminate = () => {
    if (gui && gui.exitCode === null && gui.signalCode === null)
      gui.kill('SIGKILL');
  };
  signal.addEventListener('abort', terminate, { once: true });
  try {
    await cp(checkBuild, bundle, {
      recursive: true,
      verbatimSymlinks: true,
      mode: constants.COPYFILE_FICLONE,
    });
    const appDigest = await treeDigest(bundle, signal);
    signal.throwIfAborted();
    const env = isolatedEnvironment(temp);
    if (simulationGrant) env.EVIDENCE_SIMULATION_READ_GRANT = simulationGrant;
    if (signer) {
      env.EVIDENCE_ACCEPTANCE_AUTH_PROFILES = JSON.stringify(await signer());
      env.EVIDENCE_ACCEPTANCE_ALLOW_LOOPBACK = '1';
    }
    gui = spawn(
      path.join(bundle, executable),
      [
        '--remote-debugging-address=127.0.0.1',
        '--remote-debugging-port=0',
        ...(process.platform === 'linux' && process.env.CI
          ? ['--no-sandbox']
          : []),
        mac ? '--use-mock-keychain' : '--password-store=basic',
        '--user-data-dir=' + path.join(temp, 'profile'),
      ],
      {
        cwd: temp,
        env,
        stdio: ['ignore', 'ignore', 'pipe'],
      },
    );
    closed = new Promise((resolve) => gui.once('close', resolve));
    const listening = new Promise((resolve, reject) => {
      gui.once('error', reject);
      gui.once('exit', (code) =>
        reject(new Error('Check build exited before connection: ' + code)),
      );
      createInterface({ input: gui.stderr }).on('line', (line) => {
        const match = line.match(
          /DevTools listening on (ws:\/\/127\.0\.0\.1:\d+\/\S+)/,
        );
        if (match) resolve(match[1]);
      });
    });
    browser = await chromium.connectOverCDP(
      await deadline(listening, 30000, 'Check build startup timed out'),
    );
    const [context] = browser.contexts();
    context.setDefaultTimeout(10000);
    const dashboard =
      context.pages()[0] ?? (await context.waitForEvent('page'));
    await dashboard.waitForURL('evidence://app/index.html#/dashboard');
    await dashboard.getByText(`v${pkg.version}`, { exact: true }).waitFor();
    await ready(dashboard);
    const verifyPublication = (workspace) =>
      promisify(execFile)(
        path.join(bundle, executable),
        [
          path.join(
            bundle,
            mac ? pkg.productName + '.app/Contents/Resources' : 'resources',
            'cli-host/dist/cli.js',
          ),
          'export',
          '--verify',
        ],
        {
          cwd: workspace,
          env: {
            ...isolatedEnvironment(temp),
            ...(simulationGrant && {
              EVIDENCE_SIMULATION_READ_GRANT: simulationGrant,
            }),
            ELECTRON_RUN_AS_NODE: '1',
          },
          signal,
          timeout: 60000,
        },
      );
    return await run({
      dashboard,
      temp,
      appDigest,
      appVersion: pkg.version,
      verifyPublication,
    });
  } finally {
    signal.removeEventListener('abort', terminate);
    if (browser?.isConnected()) {
      await deadline(
        (async () => {
          const cdp = await browser.newBrowserCDPSession();
          await cdp.send('Browser.close');
          await closed;
        })(),
        5000,
        'Check build shutdown timed out',
      ).catch(terminate);
    }
    terminate();
    await closed;
  }
}
