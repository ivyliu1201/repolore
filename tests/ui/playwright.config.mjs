import { defineConfig } from './runtime.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const projectRoot = fileURLToPath(new URL('../..', import.meta.url));
const python = path.join(projectRoot, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const output = path.resolve('artifacts/frontend', process.env.PUA_UI_RUN || 'run');
export default defineConfig({
  testDir: '.', testMatch: 'frontend.spec.mjs', timeout: 120000, workers: 1, retries: 0,
  globalTeardown: './teardown.mjs',
  outputDir: path.join(output, 'results'),
  reporter: [['list'], ['json', { outputFile: path.join(output, 'playwright.json') }]],
  webServer: { command: `"${python}" -m tests.support.web_fixture_server`, cwd: fileURLToPath(new URL('../..', import.meta.url)), url: 'http://127.0.0.1:8767', timeout: 30000, reuseExistingServer: false },
  use: { baseURL: 'http://127.0.0.1:8767', headless: false, viewport: { width: 1440, height: 960 }, launchOptions: { slowMo: 700 }, screenshot: 'only-on-failure', trace: 'retain-on-failure' },
});
