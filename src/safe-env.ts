import { applyAccountEnv } from './backend-accounts.js';
/**
 * AIエージェントに渡す環境変数のホワイトリスト
 * ここに記載された変数のみ CLI/exec プロセスに渡される
 * シークレット（トークン・APIキー等）は絶対に追加しないこと
 */
export const ALLOWED_ENV_KEYS = [
  // シェル基本環境
  'PATH',
  'HOME',
  'USER',
  'SHELL',
  'LANG',
  'LC_ALL',
  'LC_CTYPE',
  'TERM',
  'TMPDIR',
  'TZ',
  // Node.js
  'NODE_ENV',
  'NODE_PATH',
  // Backend CLI runtime/config. Values are paths or routes, never credentials.
  'CODEX_HOME',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'all_proxy',
  'no_proxy',
  'SSL_CERT_FILE',
  // xangi動作用
  'WORKSPACE_PATH',
  'AGENT_BACKEND',
  'AGENT_MODEL',
  'SKIP_PERMISSIONS',
  'DATA_DIR',
  // extension CLI must address the registry owned by this xangi instance
  'XANGI_EXTENSIONS_FILE',
  'XANGI_TOOL_SERVER',
  'XANGI_CHANNEL_ID',
  'XANGI_PLATFORM',
  'XANGI_BACKEND_EXECUTABLE',
  // OpenCode provider/model config file path (the file may reference provider credentials).
  'OPENCODE_CONFIG',
];

/**
 * ホワイトリスト方式で安全な環境変数のみ返す
 */
export function getSafeEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ALLOWED_ENV_KEYS) {
    if (process.env[key] !== undefined) {
      env[key] = process.env[key];
    }
  }

  // 現在のinstanceに付属するxangi / xangi-cmd (bin/) をPATH先頭に固定
  if (env.PATH && XANGI_BIN_DIR) {
    env.PATH = `${XANGI_BIN_DIR}:${env.PATH}`;
  }

  return applyAccountEnv(env);
}

// xangiのbin/ディレクトリを起動時に解決
import { dirname, join } from 'path';
import { fileURLToPath } from 'url';
const XANGI_BIN_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'bin');
