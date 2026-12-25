import { useEffect, useState } from 'react';
import { requestJson, sharedReadJson } from './api';

interface Account {
  backend: string;
  id: string;
  name: string;
  login?: string;
  browserLogin?: string;
}
const endpoint = '/api/account-settings';
const services = [
  ['codex', 'Codex'],
  ['claude-code', 'Claude Code'],
];
const keyOf = (a: Account) => a.backend + ':' + a.id;

export function AccountSettings({
  login,
  reload,
}: {
  login: (backend: string, id: string) => string | undefined;
  reload: () => void;
}) {
  const [rows, setRows] = useState<Account[]>([]);
  const [edit, setEdit] = useState<{ backend: string; id?: string; changeId?: boolean }>();
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState('load');
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [expanded, setExpanded] = useState('');
  const [checks, setChecks] = useState<Record<string, string>>({});
  useEffect(() => {
    let live = true;
    void sharedReadJson<{ accounts: Account[] }>(endpoint)
      .then((data) => {
        if (live) setRows(data.accounts ?? []);
      })
      .catch((e) => {
        if (live) setError(e.message);
      })
      .finally(() => {
        if (live) setBusy('');
      });
    return () => {
      live = false;
    };
  }, []);
  function begin(backend: string, row?: Account, changeId = false) {
    setEdit({ backend, id: row?.id, changeId });
    setValue((changeId ? row?.id : row?.name) ?? '');
    setError('');
    setMessage('');
  }
  async function submit(backend: string, row?: Account) {
    const action = row ? 'check' : edit?.changeId ? 'changeId' : edit?.id ? 'rename' : 'add';
    const id = row?.id ?? edit?.id ?? value.trim();
    const key = backend + ':' + id;
    setBusy(key);
    setError('');
    setMessage('');
    try {
      const result = await requestJson<{ accounts: Account[]; status: string }>(endpoint, {
        method: 'POST',
        body: JSON.stringify({
          action,
          backend,
          id,
          ...(action === 'changeId' ? { newId: value.trim() } : { name: value.trim() }),
        }),
      });
      if (action !== 'rename') reload();
      if (action === 'check') {
        setChecks((prev) => ({ ...prev, [key]: result.status }));
      } else {
        setRows(result.accounts);
        setEdit(undefined);
        if (action === 'add') setExpanded(key);
        if (action === 'changeId') {
          setChecks({});
          setExpanded('');
        }
        setMessage(
          action === 'add'
            ? '追加しました。端末でログイン後、「確認」を押してください。'
            : action === 'changeId'
              ? '登録IDを変更しました。ログイン先と会話の設定は変わりません。'
              : '表示名を保存しました。登録IDと会話の設定は変わりません。'
        );
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作に失敗しました');
    } finally {
      setBusy('');
    }
  }
  return (
    <>
      <p>「確認」でログイン先の識別値を取得します。登録IDと表示名は共有画面にも表示されます。</p>
      {services.map(([backend, title]) => (
        <div className="account-service" key={backend}>
          <div className="settings-card-heading">
            <strong>{title}</strong>
            <button
              type="button"
              className="settings-auth-update"
              disabled={!!busy}
              onClick={() => begin(backend)}
            >
              アカウントを追加
            </button>
          </div>
          {rows
            .filter((row) => row.backend === backend)
            .map((row) => {
              const key = keyOf(row);
              return (
                <div key={key}>
                  <div className="settings-auth-status">
                    <div>
                      <strong>{row.name}</strong>
                      {login(backend, row.id) && (
                        <small style={{ overflowWrap: 'anywhere' }}>{login(backend, row.id)}</small>
                      )}
                      <small>
                        {row.id === 'default' ? '既定のログイン先' : '登録ID ' + row.id}
                      </small>
                      {checks[key] && <small role="status">{checks[key]}</small>}
                    </div>
                    <div className="settings-auth-actions">
                      <button
                        type="button"
                        className="settings-auth-update"
                        disabled={!!busy}
                        onClick={() => void submit(backend, row)}
                      >
                        {busy === key ? '確認中…' : '確認'}
                      </button>
                      <button
                        type="button"
                        className="settings-auth-update"
                        disabled={!!busy}
                        onClick={() => begin(backend, row)}
                      >
                        名前変更
                      </button>
                      {row.id !== 'default' && (
                        <button
                          type="button"
                          className="settings-auth-update"
                          disabled={!!busy}
                          onClick={() => begin(backend, row, true)}
                        >
                          登録ID変更
                        </button>
                      )}
                    </div>
                  </div>
                  {row.login && (
                    <details
                      open={expanded === key}
                      onToggle={(e) => {
                        if (e.currentTarget.open) setExpanded(key);
                        else setExpanded((prev) => (prev === key ? '' : prev));
                      }}
                    >
                      <summary>ログイン手順</summary>
                      <p>xangi を起動しているユーザーの端末で実行してください。</p>
                      {row.browserLogin && (
                        <p>SSH・ヘッドレス環境ではデバイスコード認証を推奨します。</p>
                      )}
                      <code>{row.login}</code>
                      {row.browserLogin && (
                        <>
                          <p>
                            表示されたURLをスマホやPCで開き、コードを入力してください。
                            必要に応じて、ChatGPTのセキュリティ設定でデバイスコード認証を有効にしてください。
                          </p>
                          <p>同じ端末でブラウザを使える場合は、代わりにこちらを実行できます。</p>
                          <code>{row.browserLogin}</code>
                        </>
                      )}
                    </details>
                  )}
                </div>
              );
            })}
          {edit?.backend === backend && (
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void submit(backend);
              }}
            >
              <label htmlFor="account-value">
                {edit.changeId
                  ? '新しい登録ID（現在：' + edit.id + '）'
                  : edit.id
                    ? '表示名（登録ID ' + edit.id + '）'
                    : '登録ID'}
              </label>
              <div className="settings-secret-control">
                <input
                  id="account-value"
                  autoFocus
                  autoComplete="off"
                  value={value}
                  disabled={!!busy}
                  required
                  maxLength={32}
                  onChange={(e) => setValue(e.target.value)}
                />
                <button
                  type="submit"
                  disabled={!!busy || !value.trim() || (edit.changeId && value.trim() === edit.id)}
                >
                  {edit.id ? '保存' : '追加'}
                </button>
                <button type="button" disabled={!!busy} onClick={() => setEdit(undefined)}>
                  キャンセル
                </button>
              </div>
              <small>
                文字・数字・ハイフン・アンダースコアで1〜32文字
                {edit.changeId && '。変更前のIDは別のアカウントには使えません。'}
              </small>
            </form>
          )}
        </div>
      ))}
      {busy === 'load' && <p role="status">アカウントを読み込んでいます…</p>}
      {error && (
        <p className="settings-status error" role="alert">
          {error}
        </p>
      )}
      {message && <p role="status">{message}</p>}
      <p>
        切り替えは <code>/backend set</code> で行います。Discord
        に初めて選択欄を出すには本体の再起動が必要です。
      </p>
    </>
  );
}
