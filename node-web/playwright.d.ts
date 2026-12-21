// Use the installed browser types only for tsc. Paseo does not bundle Playwright.
type NodeWebPlaywright = typeof import('playwright-core');
type NodeWebPage = import('playwright-core').Page;
type NodeWebBrowser = import('playwright-core').Browser;
