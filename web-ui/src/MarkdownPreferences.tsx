import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';

const STORAGE_KEY = 'xangi-markdown-breaks';

const MarkdownPreferencesContext = createContext({
  lineBreaks: true,
  setLineBreaks: (_enabled: boolean): boolean => false,
});

function storedLineBreaks(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) !== 'false';
  } catch {
    return true;
  }
}

export function MarkdownPreferencesProvider({ children }: { children: ReactNode }) {
  const [lineBreaks, setLineBreaks] = useState(storedLineBreaks);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === STORAGE_KEY || event.key === null) setLineBreaks(storedLineBreaks());
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const chooseLineBreaks = useCallback((enabled: boolean): boolean => {
    setLineBreaks(enabled);
    try {
      window.localStorage.setItem(STORAGE_KEY, String(enabled));
      return true;
    } catch {
      return false;
    }
  }, []);

  return (
    <MarkdownPreferencesContext.Provider value={{ lineBreaks, setLineBreaks: chooseLineBreaks }}>
      {children}
    </MarkdownPreferencesContext.Provider>
  );
}

export function useMarkdownPreferences() {
  return useContext(MarkdownPreferencesContext);
}

export function MarkdownLineBreaksToggle() {
  const { lineBreaks, setLineBreaks } = useMarkdownPreferences();
  const [saveFailed, setSaveFailed] = useState(false);

  return (
    <div className="workspace-markdown-preferences">
      <label className="workspace-markdown-option">
        <input
          type="checkbox"
          checked={lineBreaks}
          aria-describedby="workspace-markdown-breaks-description"
          onChange={(event) => setSaveFailed(!setLineBreaks(event.target.checked))}
        />
        Markdownの改行をそのまま表示
      </label>
      <p id="workspace-markdown-breaks-description">
        このブラウザに保存し、チャットにも共通で反映します。
      </p>
      {saveFailed ? (
        <p role="status">このブラウザに保存できません。現在の画面にのみ反映しています。</p>
      ) : null}
    </div>
  );
}
