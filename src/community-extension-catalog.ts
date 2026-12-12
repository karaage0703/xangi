import { parseIconPath } from './extension-icon.js';
import { isGitCommitSha, parsePublicGitHubRepositoryUrl } from './extension-repository.js';
import { isExtensionId } from './extensions.js';

const CATALOG_URL = 'https://xangi.pages.dev/community/catalog.json';
const MAX_CATALOG_BYTES = 512 * 1024;
const CATALOG_TIMEOUT_MS = 5000;
const CATALOG_TTL_MS = 5 * 60 * 1000;
const FAILURE_TTL_MS = 10 * 1000;

interface CommunityExtension {
  id: string;
  displayName: string;
  description: string;
  repositoryUrl: string;
  commitSha: string;
  iconPath?: string;
  stars?: number;
  version?: string;
}

interface CommunityCatalog {
  schemaVersion: 1;
  extensions: CommunityExtension[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseCatalog(value: unknown): CommunityCatalog {
  if (!isRecord(value) || value.schemaVersion !== 1 || !Array.isArray(value.extensions)) {
    throw new Error('Invalid community catalog');
  }

  const extensions: CommunityExtension[] = [];
  const seen = new Set<string>();
  for (const entry of value.extensions as unknown[]) {
    if (!isRecord(entry)) continue;
    const { id, displayName, description, repositoryUrl, commitSha, stars, version } = entry;
    if (
      !isExtensionId(id) ||
      typeof displayName !== 'string' ||
      !displayName.trim() ||
      typeof description !== 'string' ||
      typeof repositoryUrl !== 'string' ||
      !isGitCommitSha(commitSha)
    ) {
      continue;
    }

    let canonicalUrl: string;
    try {
      canonicalUrl = parsePublicGitHubRepositoryUrl(repositoryUrl).repositoryUrl;
    } catch {
      continue;
    }
    const key = `${id}:${canonicalUrl.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const iconPath = parseIconPath(entry.iconPath);
    extensions.push({
      id,
      displayName: displayName.trim(),
      description: description.trim(),
      repositoryUrl: canonicalUrl,
      commitSha,
      ...(iconPath ? { iconPath } : {}),
      ...(typeof stars === 'number' && Number.isSafeInteger(stars) && stars >= 0 ? { stars } : {}),
      ...(typeof version === 'string' && version.trim() ? { version: version.trim() } : {}),
    });
  }
  return { schemaVersion: 1, extensions };
}

export function findCommunityExtension(
  catalog: CommunityCatalog,
  id: string,
  repositoryUrl: string
) {
  return catalog.extensions.find(
    (entry) => entry.id === id && entry.repositoryUrl.toLowerCase() === repositoryUrl.toLowerCase()
  );
}

export async function fetchCommunityCatalog(
  request: typeof fetch = fetch
): Promise<CommunityCatalog> {
  const response = await request(CATALOG_URL, {
    headers: { Accept: 'application/json' },
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(CATALOG_TIMEOUT_MS),
  });
  if (
    !response.ok ||
    !response.body ||
    Number(response.headers.get('content-length')) > MAX_CATALOG_BYTES
  ) {
    await response.body?.cancel();
    throw new Error('Community catalog response is unavailable or too large');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let body = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_CATALOG_BYTES) throw new Error('Community catalog response is too large');
      body += decoder.decode(value, { stream: true });
    }
    return parseCatalog(JSON.parse(body + decoder.decode()) as unknown);
  } finally {
    await reader.cancel();
  }
}

export function createCommunityCatalogReader() {
  let pending: Promise<CommunityCatalog | undefined> | undefined;
  let expires = 0;
  return (refresh = false) => {
    if (refresh || !pending || Date.now() >= expires) {
      expires = Infinity;
      const current = fetchCommunityCatalog().catch(() => undefined);
      pending = current;
      void current.then((catalog) => {
        if (pending === current) {
          expires = Date.now() + (catalog ? CATALOG_TTL_MS : FAILURE_TTL_MS);
        }
      });
    }
    return pending;
  };
}
