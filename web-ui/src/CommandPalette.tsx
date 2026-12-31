import { tokenizeCommand, quoteCommandArgument } from '../../src/chat-command-input';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { requestJson } from './api';

interface CommandChoice {
  name: string;
  value: string;
  description?: string;
}

interface CommandOption {
  name: string;
  description: string;
  type: 'subcommand' | 'string';
  required?: boolean;
  choices?: CommandChoice[];
  options?: CommandOption[];
}

interface CommandDefinition {
  name: string;
  description: string;
  usage: string;
  category?: string;
  options?: CommandOption[];
}

interface PaletteOption {
  name: string;
  description?: string;
  hint?: string;
  usage: string;
}

export function getCommandPalette(
  value: string,
  commands: CommandDefinition[]
): { title: string; options: PaletteOption[]; emptyText?: string; done?: boolean } {
  if (!value.startsWith('/')) return { title: '', options: [], done: true };
  const trailingSpace = /\s$/.test(value);
  const parts = tokenizeCommand(value.trim(), true);
  const commandQuery = (parts.shift() || '').replace(/^\//, '').toLowerCase();
  const command = commands.find((candidate) => candidate.name.toLowerCase() === commandQuery);
  if (!command || (parts.length === 0 && !trailingSpace)) {
    return {
      title: 'コマンドを選択',
      options: commands
        .filter(
          (candidate) =>
            !commandQuery ||
            candidate.name.toLowerCase().includes(commandQuery) ||
            candidate.description.toLowerCase().includes(commandQuery)
        )
        .map((candidate) => ({
          name: `/${candidate.name}`,
          description: candidate.description,
          hint: candidate.usage,
          usage: `/${candidate.name} `,
        })),
    };
  }

  const backend = command.name === 'backend';
  let prefix = `/${command.name}`;
  let options = command.options || [];
  const remaining = [...parts];
  while (options.length > 0) {
    const subcommands = options.filter((option) => option.type === 'subcommand');
    if (subcommands.length > 0) {
      const query = remaining[0] || '';
      const selected = subcommands.find(
        (option) => option.name.toLowerCase() === query.toLowerCase()
      );
      if (!selected || (!backend && remaining.length === 1 && !trailingSpace)) {
        return {
          title: `${command.name} の操作を選択`,
          options: subcommands
            .filter(
              (option) =>
                !query ||
                option.name.toLowerCase().includes(query.toLowerCase()) ||
                option.description.toLowerCase().includes(query.toLowerCase())
            )
            .map((option) => ({
              name: option.name,
              description: option.description,
              hint: option.name,
              usage: `${prefix} ${option.name} `,
            })),
        };
      }
      prefix += ` ${selected.name}`;
      remaining.shift();
      options = selected.options || [];
      if (options.length === 0) return { title: '', options: [], done: true };
      continue;
    }
    const query = remaining[0] || '';
    // Named backend flags can skip earlier optional choices, e.g. model and effort.
    if (backend && query.startsWith('--') && !options[0].required) {
      const index = options.findIndex((option) => query.startsWith('--' + option.name + '='));
      if (index > 0) options = options.slice(index);
    }
    const option = options[0];
    if (option.choices?.length) {
      const choice = option.choices.find(
        (candidate) => candidate.value.toLowerCase() === query.toLowerCase()
      );
      if (!choice || (!backend && remaining.length === 1 && !trailingSpace)) {
        return {
          title: option.description,
          done: backend && !query && options.every((candidate) => !candidate.required),
          options: option.choices
            .filter(
              (candidate) =>
                !query ||
                candidate.value.toLowerCase().includes(query.toLowerCase()) ||
                candidate.name.toLowerCase().includes(query.toLowerCase())
            )
            .map((candidate) => ({
              name: candidate.name,
              description: candidate.description || option.description,
              hint: candidate.value,
              usage: `${prefix} ${quoteCommandArgument(candidate.value)} `,
            })),
        };
      }
      prefix += ` ${quoteCommandArgument(choice.value)}`;
      remaining.shift();
      options = options.slice(1);
      if (options.length === 0) return { title: '', options: [], done: true };
      continue;
    }
    if (!query) {
      return {
        title: option.description,
        options: [],
        done: !option.choices && options.every((candidate) => !candidate.required),
        emptyText: option.required
          ? `${option.description}を入力してください`
          : `必要なら${option.description}を入力。省略して送信できます`,
      };
    }
    return { title: '', options: [], done: true };
  }
  return { title: '', options: [], done: true };
}

export function CommandPalette({
  sessionId,
  skillsOnly,
  agentId,
  projectId,
  value,
  open,
  onChange,
  onClose,
  onExecute,
}: {
  sessionId: string | null;
  skillsOnly?: boolean;
  agentId?: string;
  projectId?: string;
  value: string;
  open: boolean;
  onChange: (value: string) => void;
  onClose: () => void;
  onExecute: (input: string) => Promise<void>;
}) {
  const [commands, setCommands] = useState<CommandDefinition[]>([]);
  const [active, setActive] = useState(0);
  const [error, setError] = useState('');
  const [running, setRunning] = useState(false);
  const visibleCommands = useMemo(
    () => (skillsOnly ? commands.filter((command) => command.category === 'skills') : commands),
    [commands, skillsOnly]
  );
  const state = useMemo(() => getCommandPalette(value, visibleCommands), [value, visibleCommands]);
  const selectedBackend = value.match(/^\/backend\s+set\s+([^\s]+)/i)?.[1] || '';
  const selectedAccount = value.match(/(?:^|\s)--account=([^\s]+)/i)?.[1] || '';
  const selectedModel = value.match(/(?:^|\s)--model=([^\s]+)/i)?.[1] || '';

  const runCommand = useCallback(async () => {
    if (running || !value.trim()) return;
    setRunning(true);
    setError('');
    try {
      await onExecute(value.trim());
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setRunning(false);
    }
  }, [onExecute, running, value]);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setCommands([]);
    setError('');
    const params = new URLSearchParams();
    if (sessionId) params.set('appSessionId', sessionId);
    if (skillsOnly) {
      params.set('skillsOnly', 'true');
      if (agentId) params.set('agentId', agentId);
      if (projectId) params.set('projectId', projectId);
    } else {
      if (selectedBackend) params.set('backend', selectedBackend);
      if (selectedAccount) params.set('account', selectedAccount);
      if (selectedModel) params.set('model', selectedModel);
    }
    requestJson<{ commands: CommandDefinition[] }>(`/api/web-commands?${params}`, {
      signal: controller.signal,
    })
      .then((data) => {
        if (!controller.signal.aborted) setCommands(data.commands);
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted)
          setError(cause instanceof Error ? cause.message : String(cause));
      });
    return () => controller.abort();
  }, [
    agentId,
    open,
    projectId,
    selectedAccount,
    selectedBackend,
    selectedModel,
    sessionId,
    skillsOnly,
  ]);

  useEffect(() => setActive(state.done ? -1 : 0), [state.done, state.title, value]);
  useEffect(() => {
    if (!open) return;
    const handleKey = (event: globalThis.KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
      } else if (event.key === 'ArrowDown' && state.options.length) {
        event.preventDefault();
        setActive((current) => (current + 1) % state.options.length);
      } else if (event.key === 'ArrowUp' && state.options.length) {
        event.preventDefault();
        setActive(
          (current) => (Math.max(0, current) - 1 + state.options.length) % state.options.length
        );
      } else if (event.key === 'Tab' && active < 0 && state.options.length) {
        event.preventDefault();
        onChange(state.options[0].usage);
      } else if ((event.key === 'Tab' || event.key === 'Enter') && state.options[active]) {
        event.preventDefault();
        onChange(state.options[active].usage);
      } else if (event.key === 'Enter' && state.done && value.trim().length > 1) {
        event.preventDefault();
        void runCommand();
      }
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [active, onChange, onClose, open, runCommand, state.done, state.options, value]);
  if (!open) return null;

  return (
    <div className="command-popover">
      <div
        className="command-palette"
        role="listbox"
        aria-label={state.title || 'コマンド候補'}
        onKeyDown={(event) => {
          if (event.key === 'Escape') onClose();
          if (event.key === 'ArrowDown' && state.options.length) {
            setActive((current) => (current + 1) % state.options.length);
          }
          if (event.key === 'ArrowUp' && state.options.length) {
            setActive((current) => (current - 1 + state.options.length) % state.options.length);
          }
        }}
      >
        <p>{state.title || 'コマンドを実行'}</p>
        {state.done && value.trim().length > 1 && (
          <button type="button" className="command-run" disabled={running} onClick={runCommand}>
            {running ? '実行中…' : `${value.trim()} を実行`}
          </button>
        )}
        {state.options.map((option, index) => (
          <button
            type="button"
            role="option"
            aria-selected={index === active}
            className={index === active ? 'command-option active' : 'command-option'}
            key={`${option.usage}-${index}`}
            onMouseEnter={() => setActive(index)}
            onClick={() => onChange(option.usage)}
          >
            <span>{option.name}</span>
            <small>{option.description}</small>
            <code>{option.hint}</code>
          </button>
        ))}
        {state.options.length === 0 && (!state.done || state.emptyText) && (
          <div className="command-empty">{state.emptyText || '一致する候補がありません'}</div>
        )}
      </div>
      {error && <div className="command-error">{error}</div>}
    </div>
  );
}
