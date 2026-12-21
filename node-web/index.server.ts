import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import type { PluginServerContext } from '@getpaseo/plugin/server';
import { assist, browse, tabs } from './shared';

// Paseo bundles the server in memory. Resolve Playwright from this installation.
function playwright(): NodeWebPlaywright {
  const home = process.env.PASEO_HOME || join(homedir(), '.paseo');
  const config = JSON.parse(readFileSync(join(home, 'config.json'), 'utf8'));
  const root = config.plugins?.['node-web']?.path;
  if (!root) throw new Error('Node Web installation directory not found');
  return createRequire(join(root, 'package.json'))('playwright-core');
}
type Session = { workspaceId: string; manual: boolean; editing: boolean; page: NodeWebPage; browser: NodeWebBrowser; used: number };
const sessions = new Map<string, Session>();
async function close(id: string) {
  const session = sessions.get(id);
  sessions.delete(id);
  await session?.browser.close().catch(() => {});
}

function address(raw: string) {
  const input = /^\d+$/.test(raw) ? `127.0.0.1:${raw}` : raw;
  const url = new URL(input.includes('://') ? input : `http://${input}`);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('请输入 HTTP 或 HTTPS 网页地址。');
  }
  return url.href;
}

export default function contribute(server: PluginServerContext) {
  const timer = setInterval(() => {
    for (const [id, s] of sessions) if (Date.now() - s.used > 1_800_000) void close(id);
  }, 30_000);
  server.handle(tabs, ({workspaceId}) => [...sessions].flatMap(([id, s]) =>
    s.workspaceId === workspaceId ? [{ id, host: new URL(s.page.url()).host }] : []));
  server.handle(assist, async ({workspaceId, id, origin, action}) => {
    const s = sessions.get(id);
    if (!s || s.workspaceId !== workspaceId) throw new Error('网页已关闭');
    if (s.manual) throw new Error('本人操作中');
    if (s.editing) throw new Error('网页操作中');
    const {page} = s;
    const url = new URL(page.url());
    if (url.origin !== origin || !['https:', 'http:'].includes(url.protocol)) throw new Error('网站已切换');
    s.editing = true;
    s.used = Date.now();
    try {
      if (action.kind === 'inspect') return (await page.locator('body').ariaSnapshot()).slice(0, 30000);
      const target = await page.locator(action.selector).elementHandle({timeout: 3500});
      try {
        if (s.manual || new URL(page.url()).origin !== origin) throw new Error('页面或操作人已切换');
        if (action.kind === 'click') await target.click({timeout: 4000});
        if (action.kind === 'fill') await target.fill(action.value, {timeout: 4000});
        if (action.kind === 'upload') {
          if (url.protocol !== 'https:' && url.hostname !== '127.0.0.1') throw new Error('请选择 HTTPS 网页');
          const mimeType = /\.pdf$/i.test(action.name) ? 'application/pdf' : /\.png$/i.test(action.name) ? 'image/png' : 'image/jpeg';
          const buffer = Buffer.from(action.data, 'base64');
          if (!buffer.length) throw new Error('文件为空');
          await target.setInputFiles({name:action.name, mimeType, buffer}, {timeout: 5000});
          return '已选择文件，请核对页面回执';
        }
        return 'ok';
      } finally { await target.dispose(); }
    } finally { s.editing = false; }
  });
  server.handle(browse, async ({ workspaceId, id, action }) => {
    if (id && sessions.has(id) && sessions.get(id)?.workspaceId !== workspaceId) throw new Error('工作区不符');
    if (action.kind === 'close') {
      if (id) await close(id);
      return null;
    }
    const url = action.kind === 'open' ? address(action.url) : undefined;
    const key = id && sessions.has(id) ? id : randomUUID();
    let s = sessions.get(key);
    const fresh = !s;
    if (!s) {
      if (action.kind !== 'open') throw new Error('页面已休眠，点「打开」重新连接。');
      if (sessions.size >= 6) throw new Error('请先关闭闲置的 Node Web 页面。');
      const { chromium } = playwright();
      const browser = await chromium.launch({ executablePath: chromium.executablePath(), chromiumSandbox: true });
      try {
        const page = await browser.newPage({ acceptDownloads: false });
        page.setDefaultTimeout(12_000);
        page.on('popup', popup => {
          if (!s) return;
          s.page = popup;
          popup.on('close', () => { if (s?.page === popup) s.page = page; });
        });
        s = { workspaceId, manual:true, editing:false, browser, page, used: Date.now() };
        sessions.set(key, s);
        browser.on('disconnected', () => sessions.delete(key));
      } catch (error) {
        await browser.close();
        throw error;
      }
    }
    s.used = Date.now();
    const { page } = s;
    const size = page.viewportSize()!;
    try {
      switch (action.kind) {
        case 'handoff': s.manual = action.manual; break;
        case 'tab': await page.keyboard.press('Tab'); break;
        case 'erase': await page.keyboard.press('Control+a'); await page.keyboard.press('Backspace'); break;
        case 'open':
          await page.setViewportSize({ width: action.width, height: action.height });
          await page.goto(url!, { waitUntil: 'domcontentloaded' });
          break;
        case 'reload': await page.reload({ waitUntil: 'domcontentloaded' }); break;
        case 'back': await page.goBack({ waitUntil: 'domcontentloaded' }); break;
        case 'click': await page.mouse.click(action.x * size.width, action.y * size.height); break;
        case 'up': case 'down': await page.mouse.wheel(0, size.height * (action.kind === 'up' ? -0.8 : 0.8)); break;
        case 'type': await page.keyboard.insertText(action.text); break;
        case 'enter': await page.keyboard.press('Enter'); break;
      }
      if (action.kind !== 'frame') await page.waitForTimeout(260);
      const image = await page.screenshot({ type: 'jpeg', quality: 85 });
      const { width, height } = page.viewportSize()!;
      return { id: key, manual:s.manual, url: page.url(), image: image.toString('base64'), ratio: width / height };
    } catch (error) {
      if (fresh || page.isClosed()) await close(key);
      throw error;
    }
  });
  return () => {
    clearInterval(timer);
    for (const id of sessions.keys()) void close(id);
  };
}
