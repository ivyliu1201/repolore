import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const runtime = require(process.env.PUA_PLAYWRIGHT_RUNTIME || '@playwright/test');
export const { test, expect, defineConfig, chromium } = runtime;
