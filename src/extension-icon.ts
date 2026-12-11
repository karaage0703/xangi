import { constants } from 'node:fs';
import { open, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';

const maxIconBytes = 4096;
const outline =
  ' fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"';
const svgStart = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"';

export function isExtensionIconPath(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= 240 &&
    value.endsWith('.svg') &&
    /^(?:[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\/)*[a-zA-Z0-9_-][a-zA-Z0-9_.-]*\.svg$/.test(value)
  );
}

export function parseIconPath(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 2048) return;
  const path = value.trim();
  if (/^[Mm][MmZzLlHhVvCcSsQqTtAaEe0-9.,+ \t\r\n-]*$/.test(path) && /[0-9]/.test(path)) {
    return path;
  }
}

function readSvgPath(source: string): string | undefined {
  const svg = source.trim();
  if (!svg.startsWith(svgStart)) return;
  const drawing = svg.slice(svgStart.length);
  const content = drawing.startsWith(outline) ? drawing.slice(outline.length) : drawing;
  const path = /^>\s*<path d="([^"]+)"\s*\/>\s*<\/svg>$/.exec(content)?.[1];
  return parseIconPath(path);
}

export async function readExtensionIcon(
  manifestPath: string,
  icon?: string
): Promise<string | undefined> {
  if (!icon) return;
  try {
    return await readIconFile(manifestPath, icon);
  } catch {
    return undefined;
  }
}

async function readIconFile(manifestPath: string, icon: string): Promise<string | undefined> {
  const root = dirname(await realpath(manifestPath));
  const file = await realpath(resolve(root, icon));
  const rel = relative(root, file);
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return;

  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > maxIconBytes) return;
    const chunks: Buffer[] = [];
    // The inclusive stream end also detects growth past the size limit after stat.
    for await (const chunk of handle.createReadStream({
      end: maxIconBytes,
      autoClose: false,
    })) {
      chunks.push(chunk);
    }
    const bytes = Buffer.concat(chunks);
    if (bytes.length <= maxIconBytes) return readSvgPath(bytes.toString('utf8'));
  } finally {
    await handle.close();
  }
}
