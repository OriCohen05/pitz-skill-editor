import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { extname, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Themes } from '../shared/themes.js';

export const Scheme = 'app';
export const AppOrigin = `${Scheme}://editor`;

const ProjectRoot = fileURLToPath(new URL('../..', import.meta.url));
const Mounts = {
  '/ui/': 'src/renderer',
  '/shared/': 'src/shared',
  '/logos/': 'logos',
  '/vendor/marked/': 'node_modules/marked/lib',
  '/vendor/dompurify/': 'node_modules/dompurify/dist',
  '/vendor/yaml/': 'node_modules/yaml/browser',
};
const MimeTypes = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.png': 'image/png',
};
const ImageTypes = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
};

function getPolicy(html) {
  const [, importMap] = html.match(/<script type="importmap">([\s\S]*?)<\/script>/);
  const hash = createHash('sha256').update(importMap).digest('base64');
  return [
    "default-src 'none'",
    `script-src 'self' 'sha256-${hash}'`,
    "style-src 'self'",
    "img-src 'self' data:",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'",
  ].join('; ');
}

function reply(body, type, extra = {}) {
  return new Response(body, {
    headers: { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', ...extra },
  });
}

async function serveApp(pathname, { theme, direction, language }) {
  const mount = Object.keys(Mounts).find((prefix) => pathname.startsWith(prefix));
  const type = MimeTypes[extname(pathname)];
  if (!mount || !type) return null;
  const base = join(ProjectRoot, Mounts[mount]);
  const target = join(base, pathname.slice(mount.length));
  if (!target.startsWith(base + sep)) return null;
  let body = await readFile(target);
  if (type.startsWith('text/html')) {
    body = body
      .toString('utf8')
      .replace(`data-theme="${Themes[0].id}"`, `data-theme="${theme.id}"`)
      .replace(
        'lang="en" dir="ltr"',
        `lang="${language}" dir="${language === 'he' ? 'rtl' : 'ltr'}"`,
      )
      .replace('data-direction="auto"', `data-direction="${direction}"`)
      .replaceAll(`/logos/${Themes[0].logo}`, `/logos/${theme.logo}`);
  }
  const extra = type.startsWith('text/html')
    ? { 'Content-Security-Policy': getPolicy(body.replace(/\r\n/g, '\n')) }
    : {};
  return reply(body, type, extra);
}

async function serveAsset(pathname, library) {
  const [id, path] = pathname.slice('/asset/'.length).split('/').map(decodeURIComponent);
  const type = path && ImageTypes[extname(path).toLowerCase()];
  if (!type || !library) return null;
  return reply(await readFile(await library.locate(id, path)), type, {
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox",
  });
}

export function createHandler({ getLibrary, getTheme, getDirection, getLanguage }) {
  return async (request) => {
    const url = new URL(request.url);
    try {
      const response = url.pathname.startsWith('/asset/')
        ? await serveAsset(url.pathname, getLibrary())
        : await serveApp(decodeURIComponent(url.pathname), {
            theme: getTheme(),
            direction: getDirection(),
            language: getLanguage(),
          });
      return response ?? new Response(null, { status: 404 });
    } catch {
      return new Response(null, { status: 404 });
    }
  };
}
