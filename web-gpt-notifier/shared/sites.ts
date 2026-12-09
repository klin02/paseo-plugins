export const defaultWebsites = ['https://chatgpt.com', 'https://gemini.google.com'];

export function website(value: string) {
  try {
    const url = new URL(value);
    if (url.username || url.password) return null;
    if (url.origin === 'https://chatgpt.com') return { url, name: 'ChatGPT', home: '/' };
    if (url.origin === 'https://gemini.google.com') return { url, name: 'Gemini', home: '/app' };
  } catch { /* Invalid URL. */ }
  return null;
}

const path = (value: string) => value.replace(/\/+$/, '') || '/';

function routePath(site: NonNullable<ReturnType<typeof website>>): string {
  const pathname = path(site.url.pathname);
  return site.name === 'Gemini' ? pathname.replace(/^\/u\/\d+(?=\/app(?:\/|$))/, '') : pathname;
}

export function isChatHome(value: string): boolean {
  const site = website(value);
  if (!site) return false;
  const pathname = routePath(site);
  return pathname === '/' || pathname === site.home;
}

export function isConversation(value: string): boolean {
  const site = website(value);
  if (!site) return false;
  return site.name === 'ChatGPT'
    ? /^\/(?:g\/[A-Za-z0-9_-]+\/)?c\/[A-Za-z0-9_-]+$/.test(path(site.url.pathname))
    : /^\/app\/[A-Za-z0-9_-]+$/.test(routePath(site));
}

export function parseWebsite(value: string): string | null {
  const input = value.includes('://') ? value : 'https://' + value;
  const site = website(input);
  if (!site) return null;
  const pathname = path(site.url.pathname);
  if (isChatHome(input)) return site.url.origin;
  return isConversation(input) ? site.url.origin + pathname : null;
}

export function matchesWebsite(value: string, websites: readonly string[]): boolean {
  const page = website(value);
  if (!page) return false;
  const pathname = path(page.url.pathname);
  if (!isChatHome(value) && !isConversation(value)) return false;
  return websites.includes(page.url.origin) || websites.includes(page.url.origin + pathname);
}
