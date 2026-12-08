// Playwright の読み込み（グローバルインストール・ローカルインストールのどちらでも動くよう require で解決）。
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
export const { chromium } = require('playwright');
