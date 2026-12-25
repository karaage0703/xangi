// Discord rejects emoji in masked link text (discord/discord-api-docs#6810).
// Node 22's Unicode sets keep flags, keycaps and ZWJ sequences together.
const emoji = new RegExp(String.raw`\p{RGI_Emoji}|<a?:\w+:\d+>`, 'gv');

// Consume code delimiters before links. Keep escaped syntax, images and
// unsupported destinations untouched rather than reconstructing their URLs.
const token = /`+|(?<![!\\])\[([^[\]`\r\n]+)\]\((https?:\/\/(?:[^\s()<>`]|\([^\s()<>`]*\))+)\)/gi;

export function normalizeDiscordLinks(text: string): string {
  if (!text.includes('](')) return text;
  let code = 0;
  return text.replace(token, (match, label?: string, url?: string) => {
    if (label === undefined) {
      if (!code) code = match.length;
      else if (match.length === code || (code >= 3 && match.length > code)) code = 0;
      return match;
    }
    if (code) return match;

    const icons = label.match(emoji);
    if (!icons) return match;
    const stripped = label.replace(emoji, '');
    const title = stripped.trim();
    // Reuse existing whitespace so edits at the Discord limit never grow.
    const space = title === stripped ? '' : ' ';
    const destination = title ? `[${title}](${url})` : `<${url}>`;
    return icons.join('') + space + destination;
  });
}
