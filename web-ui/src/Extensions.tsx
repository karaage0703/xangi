import { ExtensionIcon, shortExtensionName } from './ExtensionIcon';
import { useExtensionFavorites } from './extensionFavorites';
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { CommunityExtensions } from './CommunityExtensions';
import { AppTopbar } from './AppTopbar';
import { getJson, requestJson } from './api';
import { openSetupSession } from './extensionSetup';

interface ExtensionEntry {
  id: string;
  displayName: string;
  iconPath?: string;
  description?: string;
  permissions?: string[];
  version?: string;
  capabilities: string[];
  installed: boolean;
  running: boolean;
  healthy: boolean;
  uiAvailable: boolean;
  updateSupported?: boolean;
  statusKnown: boolean;
  actionsAvailable: boolean;
  detail?: string;
  setupRepositoryUrl?: string;
  source?: {
    repositoryUrl: string;
    commitSha: string;
    license?: string;
    communityCatalog?: true;
  };
}

interface ExtensionsResponse {
  extensions: ExtensionEntry[];
  degraded: boolean;
  issues: Array<{ code: string; message: string }>;
}

interface ExtensionSetupResponse {
  sessionId: string;
  prompt: string;
  displayMessage: string;
}

function statusLabel(extension: ExtensionEntry): string {
  if (!extension.statusKnown) return '状態不明';
  if (extension.healthy) return '利用可能';
  if (extension.running) return '起動確認中';
  if (extension.installed) return '停止中';
  return '未インストール';
}

function extensionDescription(extension: ExtensionEntry): string {
  return extension.description || 'xangiに外部serviceの機能を追加します。';
}

function permissionLabels(extension: ExtensionEntry): string[] {
  return (
    extension.permissions || [
      '登録済みの外部serviceを起動',
      'manifestに記載されたHTTP capabilityへ接続',
    ]
  );
}

export function Extensions() {
  const favorites = useExtensionFavorites();
  const [editingId, setEditingId] = useState<string>();
  const [nameDraft, setNameDraft] = useState('');
  const [extensions, setExtensions] = useState<ExtensionEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [actionId, setActionId] = useState<string>();
  const [repositoryUrl, setRepositoryUrl] = useState('');
  const [addingRepository, setAddingRepository] = useState(false);
  const [error, setError] = useState('');
  const [catalogWarning, setCatalogWarning] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const result = await getJson<ExtensionsResponse>('/api/extensions');
      setExtensions(result.extensions);
      setCatalogWarning(result.degraded || result.issues.length > 0);
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const requestRepositorySetup = async (url: string) => {
    const result = await requestJson<ExtensionSetupResponse>('/api/extensions/repositories', {
      method: 'POST',
      body: JSON.stringify({ url }),
    });
    openSetupSession(result);
  };

  const requestCommunitySetup = async (
    url: string,
    expectedExtensionId: string,
    commitSha: string
  ) => {
    const result = await requestJson<ExtensionSetupResponse>('/api/extensions/community', {
      method: 'POST',
      body: JSON.stringify({ url, expectedExtensionId, commitSha }),
    });
    openSetupSession(result);
  };

  const requestExtensionAction = async (
    extension: ExtensionEntry,
    action: 'setup' | 'uninstall' | 'update'
  ) => {
    setActionId(extension.id);
    setError('');
    try {
      if (action === 'setup' && !extension.installed && extension.setupRepositoryUrl) {
        await requestRepositorySetup(extension.setupRepositoryUrl);
        return;
      }
      openSetupSession(
        await requestJson<ExtensionSetupResponse>(
          `/api/extensions/${encodeURIComponent(extension.id)}/${action}`,
          { method: 'POST' }
        )
      );
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setActionId(undefined);
    }
  };

  const addRepository = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setAddingRepository(true);
    setError('');
    try {
      await requestRepositorySetup(repositoryUrl);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setAddingRepository(false);
    }
  };

  return (
    <div className="extensions-page">
      <AppTopbar current="extensions" />
      <main className="extensions-content">
        <header className="extensions-header">
          <h1>拡張</h1>
          <button
            className="extensions-refresh"
            type="button"
            onClick={() => {
              void load();
              void favorites.refresh();
            }}
            disabled={loading}
          >
            {loading ? '確認中…' : '再確認'}
          </button>
        </header>

        <section className="extension-favorites" aria-labelledby="extension-favorites-title">
          <h2 id="extension-favorites-title">お気に入り</h2>
          {favorites.error ? <p role="alert">{favorites.error}</p> : null}
          {favorites.loading ? (
            <p>読み込み中…</p>
          ) : favorites.favorites.length === 0 ? (
            <p>下の一覧で「☆ お気に入り」を押すと登録できます。</p>
          ) : (
            <ol className="extension-favorites-list">
              {favorites.favorites.map((favorite, index) => (
                <li key={favorite.id}>
                  <div className="extension-favorite-identity">
                    <ExtensionIcon id={favorite.id} iconPath={favorite.iconPath} />
                    <div>
                      <a
                        href={
                          favorite.available
                            ? `/extensions/${encodeURIComponent(favorite.id)}`
                            : '/extensions'
                        }
                      >
                        {favorite.displayName}
                      </a>
                      <small>{favorite.id}</small>
                      {!favorite.available ? <small>利用できません</small> : null}
                    </div>
                  </div>
                  {editingId === favorite.id ? (
                    <form
                      className="extension-name-editor"
                      onSubmit={async (event) => {
                        event.preventDefault();
                        if (await favorites.update(favorite.id, 'rename', nameDraft))
                          setEditingId(undefined);
                      }}
                    >
                      <label htmlFor={`favorite-name-${favorite.id}`}>表示名（80文字まで）</label>
                      <input
                        id={`favorite-name-${favorite.id}`}
                        value={nameDraft}
                        maxLength={80}
                        placeholder={favorite.defaultDisplayName}
                        autoFocus
                        disabled={favorites.saving}
                        onChange={(event) => setNameDraft(event.target.value)}
                      />
                      <small>空欄で保存すると標準の名前に戻ります。</small>
                      <div className="extension-favorite-controls">
                        <button type="submit" disabled={favorites.saving}>
                          保存
                        </button>
                        <button
                          type="button"
                          disabled={favorites.saving}
                          onClick={() => setEditingId(undefined)}
                        >
                          キャンセル
                        </button>
                      </div>
                    </form>
                  ) : null}
                  <div className="extension-favorite-controls">
                    <button
                      type="button"
                      aria-label={`${favorite.displayName}のサイドバー表示`}
                      aria-pressed={favorite.showInSidebar !== false}
                      disabled={favorites.saving}
                      onClick={() =>
                        void favorites.update(
                          favorite.id,
                          'set-sidebar',
                          undefined,
                          favorite.showInSidebar === false
                        )
                      }
                    >
                      サイドバー表示: {favorite.showInSidebar !== false ? 'ON' : 'OFF'}
                    </button>
                    <button
                      type="button"
                      disabled={favorites.saving}
                      aria-label={`${favorite.displayName}の表示名を変更`}
                      onClick={() => {
                        setEditingId(favorite.id);
                        setNameDraft(favorite.displayName);
                      }}
                    >
                      編集
                    </button>
                    <button
                      type="button"
                      aria-label={`${favorite.displayName}を上へ`}
                      disabled={favorites.saving || index === 0}
                      onClick={() => void favorites.update(favorite.id, 'up')}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      aria-label={`${favorite.displayName}を下へ`}
                      disabled={favorites.saving || index === favorites.favorites.length - 1}
                      onClick={() => void favorites.update(favorite.id, 'down')}
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      aria-label={`${favorite.displayName}のお気に入りを解除`}
                      disabled={favorites.saving}
                      onClick={() => void favorites.update(favorite.id, 'remove')}
                    >
                      解除
                    </button>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </section>

        <details className="extension-repository">
          <summary>
            <h2>GitHubリポジトリから追加</h2>
          </summary>
          <p>
            公開リポジトリの <code>xangi-extension.json</code>{' '}
            を検証し、セットアップ会話を開きます。
          </p>
          <form onSubmit={(event) => void addRepository(event)}>
            <label htmlFor="extension-repository-url">リポジトリURL</label>
            <div className="extension-repository-controls">
              <input
                id="extension-repository-url"
                type="url"
                value={repositoryUrl}
                onChange={(event) => setRepositoryUrl(event.target.value)}
                placeholder="https://github.com/owner/repository"
                autoComplete="url"
                required
                disabled={addingRepository}
              />
              <button type="submit" disabled={addingRepository || !repositoryUrl.trim()}>
                {addingRepository ? '取得・検証中…' : 'URLから追加'}
              </button>
            </div>
          </form>
        </details>

        <CommunityExtensions
          requestSetup={requestCommunitySetup}
          registeredRepositories={extensions.flatMap((entry) =>
            entry.source ? [entry.source.repositoryUrl.toLowerCase()] : []
          )}
        />

        {error ? (
          <div className="extensions-notice error" role="alert">
            {error}
          </div>
        ) : null}

        {catalogWarning ? (
          <div className="extensions-notice warning" role="status">
            一部のextension情報を読み込めませんでした。公式項目と読み込めた項目を表示しています。
          </div>
        ) : null}

        {loading && extensions.length === 0 ? (
          <div className="extensions-empty">extensionを確認しています…</div>
        ) : extensions.length === 0 ? (
          <div className="extensions-empty">
            <h2>利用できるextensionはありません</h2>
            <p>「GitHubリポジトリから追加」を開くか、開発用manifestを設定してください。</p>
          </div>
        ) : (
          <section className="extension-list" aria-label="利用可能なextension">
            {extensions.map((extension) => {
              const busy = actionId === extension.id;
              return (
                <article className="extension-row" key={extension.id}>
                  <div className="extension-main" aria-live="polite">
                    <div className="extension-title-row">
                      <ExtensionIcon id={extension.id} iconPath={extension.iconPath} />
                      <h2>{shortExtensionName(extension.id)}</h2>
                      <span className={`extension-status ${extension.healthy ? 'healthy' : ''}`}>
                        {statusLabel(extension)}
                      </span>
                    </div>
                    <small className="extension-original-id">{extension.id}</small>
                    <p className="extension-description">{extensionDescription(extension)}</p>
                    <dl className="extension-meta">
                      {extension.version ? (
                        <div>
                          <dt>Version</dt>
                          <dd>{extension.version}</dd>
                        </div>
                      ) : null}
                      <div>
                        <dt>Capabilities</dt>
                        <dd>{extension.capabilities.join(', ') || 'なし'}</dd>
                      </div>
                      {extension.source ? (
                        <div>
                          <dt>Source</dt>
                          <dd>
                            <a
                              href={extension.source.repositoryUrl}
                              target="_blank"
                              rel="noreferrer"
                            >
                              {new URL(extension.source.repositoryUrl).pathname.slice(1)}
                            </a>
                            {' @ '}
                            <a
                              href={`${extension.source.repositoryUrl}/commit/${extension.source.commitSha}`}
                              title={extension.source.commitSha}
                              target="_blank"
                              rel="noreferrer"
                            >
                              {extension.source.commitSha.slice(0, 7)}
                            </a>
                            {extension.source.communityCatalog ? ' · コミュニティカタログ' : ''}
                            {extension.source.license ? ` · ${extension.source.license}` : ''}
                          </dd>
                        </div>
                      ) : extension.setupRepositoryUrl ? (
                        <div>
                          <dt>Source</dt>
                          <dd>
                            <a href={extension.setupRepositoryUrl} target="_blank" rel="noreferrer">
                              {new URL(extension.setupRepositoryUrl).pathname.slice(1)}
                            </a>{' '}
                            · 公式catalog
                          </dd>
                        </div>
                      ) : null}
                    </dl>
                    <div className="extension-permissions">
                      <span>申告されたアクセス</span>
                      <ul>
                        {permissionLabels(extension).map((permission) => (
                          <li key={permission}>{permission}</li>
                        ))}
                      </ul>
                    </div>
                    {extension.detail ? (
                      <p className="extension-detail">{extension.detail}</p>
                    ) : null}
                  </div>
                  <div className="extension-actions">
                    {extension.installed && extension.uiAvailable ? (
                      <button
                        type="button"
                        aria-pressed={favorites.favorites.some((item) => item.id === extension.id)}
                        disabled={favorites.loading || favorites.saving || Boolean(favorites.error)}
                        onClick={() =>
                          void favorites.update(
                            extension.id,
                            favorites.favorites.some((item) => item.id === extension.id)
                              ? 'remove'
                              : 'add'
                          )
                        }
                      >
                        {favorites.favorites.some((item) => item.id === extension.id)
                          ? '★ お気に入り'
                          : '☆ お気に入り'}
                      </button>
                    ) : null}
                    {extension.installed && extension.uiAvailable ? (
                      <button
                        className="extension-open"
                        type="button"
                        onClick={() =>
                          window.location.assign(`/extensions/${encodeURIComponent(extension.id)}`)
                        }
                        disabled={
                          !extension.actionsAvailable || !extension.healthy || Boolean(actionId)
                        }
                      >
                        開く
                      </button>
                    ) : null}
                    {extension.installed ? (
                      <button
                        className="extension-install"
                        type="button"
                        onClick={() => void requestExtensionAction(extension, 'setup')}
                        disabled={!extension.actionsAvailable || Boolean(actionId)}
                      >
                        {busy ? '準備中…' : 'セットアップ'}
                      </button>
                    ) : null}
                    {extension.installed && extension.updateSupported ? (
                      <button
                        className="extension-install"
                        type="button"
                        onClick={() => void requestExtensionAction(extension, 'update')}
                        disabled={!extension.actionsAvailable || Boolean(actionId)}
                      >
                        {busy
                          ? '確認中…'
                          : extension.source?.communityCatalog
                            ? '掲載コミットの更新を確認'
                            : '更新を確認'}
                      </button>
                    ) : null}
                    <button
                      className={extension.installed ? 'extension-remove' : 'extension-install'}
                      type="button"
                      onClick={() =>
                        void (extension.installed
                          ? requestExtensionAction(extension, 'uninstall')
                          : requestExtensionAction(extension, 'setup'))
                      }
                      disabled={!extension.actionsAvailable || Boolean(actionId)}
                    >
                      {busy ? '準備中…' : extension.installed ? '削除' : '追加'}
                    </button>
                  </div>
                </article>
              );
            })}
          </section>
        )}
      </main>
    </div>
  );
}
