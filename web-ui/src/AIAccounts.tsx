import { AccountSettings } from './AccountSettings';
import { useEffect, useState } from 'react';
import { requestJson } from './api';
import { jsonInit } from './chatPresentation';

interface Login {
  backend: string;
  id: string;
  email?: string;
  fingerprint?: string;
  apiKey?: boolean;
}
interface Directory {
  hidden: boolean;
  accounts: Login[];
}
const endpoint = '/api/ai-accounts';
const preferenceKey = 'xangi.accountDisplayChanged';

function identity(row: Login) {
  return row.apiKey ? 'APIキー' : row.email || row.fingerprint || '識別不可';
}

export function useAccountDirectory(poll = false) {
  const [data, setData] = useState<Directory>();
  const [error, setError] = useState('');
  const [revision, setRevision] = useState(0);
  const reload = () => {
    setData(undefined);
    setRevision((v) => v + 1);
  };
  useEffect(() => {
    let cancelled = false;
    async function load() {
      try {
        const result = await requestJson<Directory>(endpoint);
        if (!cancelled) {
          setData(result);
          setError('');
        }
      } catch {
        if (!cancelled) {
          setData(undefined);
          setError('アカウントを取得できませんでした');
        }
      }
    }
    void load();
    const timer = poll ? window.setInterval(load, 60000) : undefined;
    const change = (event: StorageEvent) => {
      if (event.key === preferenceKey) reload();
    };
    window.addEventListener('storage', change);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener('storage', change);
    };
  }, [revision, poll]);
  return { data, error, reload };
}

export function monitorIdentity(data: Directory | undefined, provider: string) {
  const login = data?.accounts?.find(
    (row) => (row.id === 'default' ? row.backend : row.backend + ':' + row.id) === provider
  );
  return login ? identity(login) : null;
}

export function AIAccounts() {
  const { data, error, reload } = useAccountDirectory();
  const [hidden, setHidden] = useState<boolean>();
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  useEffect(() => {
    let cancelled = false;
    void requestJson<{ hidden: boolean }>(endpoint + '?preferences')
      .then((r) => {
        if (!cancelled) setHidden((current) => current ?? r.hidden);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);
  useEffect(() => {
    if (data && !saving) setHidden(data.hidden);
  }, [data, saving]);
  async function save(value: boolean) {
    const previous = hidden;
    setHidden(value);
    setSaving(true);
    try {
      const result = await requestJson<{ hidden: boolean }>(
        endpoint,
        jsonInit('POST', { hideAccountEmails: value })
      );
      setHidden(result.hidden);
      setNotice('表示設定を保存しました');
      reload();
      try {
        localStorage.setItem(preferenceKey, String(Date.now()));
      } catch {
        /* other tabs refresh on their next poll */
      }
    } catch {
      setHidden(previous);
      setNotice('表示設定を保存できませんでした');
    } finally {
      setSaving(false);
    }
  }
  return (
    <section
      className="account-settings"
      id="ai-accounts"
      tabIndex={-1}
      aria-labelledby="ai-account-title"
    >
      <div className="settings-card-heading">
        <h3 id="ai-account-title">AIアカウント</h3>
        <button
          type="button"
          className="secondary"
          onClick={() => {
            setNotice('');
            reload();
          }}
          disabled={saving || (!data && !error)}
        >
          ログイン先を再確認
        </button>
      </div>
      <label className="account-privacy">
        <input
          type="checkbox"
          checked={hidden ?? false}
          disabled={hidden === undefined || saving}
          onChange={(e) => void save(e.target.checked)}
        />
        メールアドレスを非表示にする
      </label>
      <p className="muted">
        設定・Monitor・Discord の /backend status
        に反映されます。共有画面では他の人にも表示されます。
      </p>
      <div role="status">{error || notice || (!data ? 'ログイン先を確認中…' : '')}</div>
      <AccountSettings
        reload={reload}
        login={(backend, id) => {
          const row = data?.accounts?.find((a) => a.backend === backend && a.id === id);
          return row?.apiKey ? 'APIキー' : row && !hidden && !data?.hidden ? row.email : undefined;
        }}
      />
    </section>
  );
}
