import { useState } from 'react';
import { ExtensionIcon } from './ExtensionIcon';
import { getJson } from './api';

interface CommunityEntry {
  id: string;
  displayName: string;
  description: string;
  repositoryUrl: string;
  commitSha: string;
  iconPath?: string;
  stars?: number;
  version?: string;
}

interface Props {
  requestSetup: (url: string, expectedExtensionId: string, commitSha: string) => Promise<void>;
  registeredRepositories: string[];
}

export function CommunityExtensions({ requestSetup, registeredRepositories }: Props) {
  const [catalog, setCatalog] = useState<CommunityEntry[] | null>();
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<CommunityEntry>();
  const [setupError, setSetupError] = useState<{ entry: CommunityEntry; message: string }>();

  async function load() {
    setLoading(true);
    setSetupError(undefined);
    try {
      const result = await getJson<{ extensions: CommunityEntry[] }>('/api/extensions/community');
      setCatalog(result.extensions);
    } catch {
      setCatalog(null);
    } finally {
      setLoading(false);
    }
  }

  async function startSetup(entry: CommunityEntry) {
    setBusy(entry);
    setSetupError(undefined);
    try {
      await requestSetup(entry.repositoryUrl, entry.id, entry.commitSha);
    } catch (cause) {
      setSetupError({ entry, message: cause instanceof Error ? cause.message : String(cause) });
    } finally {
      setBusy(undefined);
    }
  }

  return (
    <details
      className="extension-repository"
      onToggle={(event) => {
        if (event.currentTarget.open && catalog === undefined && !loading) void load();
      }}
    >
      <summary>
        <h2>コミュニティ拡張</h2>
      </summary>
      <div className="extension-community">
        <p>
          掲載が承認されたコミットからセットアップします。セットアップの前に配布元とコミットを確認してください。
        </p>
        {loading ? (
          <p role="status">コミュニティ一覧を読み込んでいます…</p>
        ) : catalog === null ? (
          <>
            <p role="status">コミュニティ一覧を読み込めませんでした。</p>
            <button type="button" onClick={() => void load()}>
              再読み込み
            </button>
          </>
        ) : catalog?.length === 0 ? (
          <p role="status">掲載されているコミュニティ拡張はありません。</p>
        ) : null}
        {catalog?.length ? (
          <div className="extension-list">
            {catalog.map((entry) => {
              const registered = registeredRepositories.includes(entry.repositoryUrl.toLowerCase());
              return (
                <article className="extension-row" key={`${entry.id}:${entry.repositoryUrl}`}>
                  <div className="extension-main">
                    <div className="extension-title-row">
                      <ExtensionIcon id={entry.id} iconPath={entry.iconPath} />
                      <h3>{entry.displayName}</h3>
                    </div>
                    <small className="extension-original-id">{entry.id}</small>
                    {entry.description ? (
                      <p className="extension-description">{entry.description}</p>
                    ) : null}
                    <dl className="extension-meta">
                      <div>
                        <dt>配布元</dt>
                        <dd>
                          <a href={entry.repositoryUrl} target="_blank" rel="noreferrer">
                            {new URL(entry.repositoryUrl).pathname.slice(1)}
                          </a>
                        </dd>
                      </div>
                      <div>
                        <dt>掲載コミット</dt>
                        <dd>
                          <a
                            href={`${entry.repositoryUrl}/commit/${entry.commitSha}`}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {entry.commitSha}
                          </a>
                        </dd>
                      </div>
                      {entry.version ? (
                        <div>
                          <dt>Version</dt>
                          <dd>{entry.version}</dd>
                        </div>
                      ) : null}
                      {entry.stars !== undefined ? (
                        <div>
                          <dt>GitHubスター</dt>
                          <dd>{entry.stars}</dd>
                        </div>
                      ) : null}
                    </dl>
                    {setupError?.entry === entry ? (
                      <>
                        <div className="extensions-notice error" role="alert">
                          {setupError.message}
                        </div>
                        <button type="button" disabled={Boolean(busy)} onClick={() => void load()}>
                          一覧を再読み込み
                        </button>
                      </>
                    ) : null}
                  </div>
                  <div className="extension-actions">
                    {registered ? (
                      <span className="extension-status">追加済み</span>
                    ) : (
                      <button
                        className="extension-install"
                        type="button"
                        disabled={Boolean(busy)}
                        onClick={() => void startSetup(entry)}
                      >
                        {busy === entry ? '取得・検証中…' : 'セットアップを開始'}
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        ) : null}
      </div>
    </details>
  );
}
