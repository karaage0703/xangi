import { describe, expect, it } from 'vitest';
import { splitDiscordMessage, splitTelegramMarkdown } from '../src/message-split.js';

const url = 'https://example.org:18888/ui?review=a&mode=diff#foo(bar)';
const link = (label: string) => `[${label}](${url})`;
const normalize = (text: string) => splitDiscordMessage(text, 1900).join('\n');

describe('Discord masked link labels', () => {
  it.each([
    ['📝 原稿', '📝 [原稿]'],
    ['開く👩🏽‍💻', '👩🏽‍💻[開く]'],
    ['🇯🇵 2026年 1️⃣', '🇯🇵1️⃣ [2026年]'],
    ['<a:wave:12345> <:cat:123> 原稿', '<a:wave:12345><:cat:123> [原稿]'],
    ['記録🎙️一覧', '🎙️[記録一覧]'],
  ])('keeps emoji sequences intact in %s', (label, expected) => {
    const result = normalize(link(label));
    expect(result).toBe(expected + '(' + url + ')');
    expect(normalize(result)).toBe(result);
  });

  it('preserves an emoji-only link as a visible destination', () => {
    expect(normalize(link('📝'))).toBe('📝<' + url + '>');
  });

  it('ignores examples, escaped links, images and ordinary labels', () => {
    const sample = link('📝 原稿');
    for (const text of [
      '`' + sample + '`',
      '``' + sample + '``',
      '```md\n' + sample + '\n```',
      '!' + sample,
      '\\' + sample,
      link('2026 #1 *重要*'),
    ])
      expect(normalize(text)).toBe(text);
    expect(splitTelegramMarkdown(sample)).toEqual([sample]);
  });

  it('handles multiple links and preserves code in between', () => {
    const sample = link('📝 原稿');
    const fixed = '📝 ' + link('原稿');
    expect(normalize([sample, '`' + sample + '`', sample].join(' '))).toBe(
      [fixed, '`' + sample + '`', fixed].join(' ')
    );
  });
});
