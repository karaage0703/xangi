export const XANGI_COMMANDS_DISCORD = `## Discord rules

- Use tool via Bash for Discord operations. Check tool help discord or tool help <command> as needed.
- Discord does not render Markdown tables. For tabular information, use a monospaced code block if short, or bullets if explanations are long.
- Indent bullets directly below numbered headings by at least three spaces.
- If history text is truncated, retrieve the full message with discord_message; do not curl the Discord API directly.
- Rename this thread with discord_thread_rename --name TITLE. Users can regenerate via /retitle.
- For thread exit or sidebar removal use discord_thread_leave. For self-removal target only the speaker ID.
- Bare URLs only for the main subject. Wrap references and uncertain links in <URL> to suppress previews.`;
