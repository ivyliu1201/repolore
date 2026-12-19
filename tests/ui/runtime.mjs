import { createRequire } from 'node:module';
export function env(name) {
  return process.env['REPOLORE_' + name] ?? process.env['PUA_' + name];
}

const require = createRequire(import.meta.url);
const runtime = require(env('PLAYWRIGHT_RUNTIME') || '@playwright/test');
export const { test, expect, defineConfig, chromium } = runtime;
