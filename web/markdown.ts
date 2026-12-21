import MarkdownIt from 'markdown-it';

/**
 * Renders a chat message's Markdown. Raw HTML in a message is escaped, and
 * markdown-it's link validation drops script and file links, so the output
 * holds only the elements Markdown itself produces. Links open outside the
 * dashboard.
 */
const markdown = new MarkdownIt({ html: false, linkify: true, breaks: true });

const renderLink = markdown.renderer.rules.link_open;
markdown.renderer.rules.link_open = (tokens, index, options, env, self) => {
  const token = tokens[index];
  token?.attrSet('target', '_blank');
  token?.attrSet('rel', 'noopener noreferrer');
  return renderLink
    ? renderLink(tokens, index, options, env, self)
    : self.renderToken(tokens, index, options);
};

// An image names a file on the computer or the web, neither of which the page may load
// directly; the reading view draws local pictures itself, so the Markdown keeps its alt text.
markdown.renderer.rules.image = (tokens, index) =>
  markdown.utils.escapeHtml(tokens[index]?.content ?? '');

/** Fills `target` with the rendered Markdown of `source`. */
export function renderMarkdown(target: HTMLElement, source: string): void {
  target.innerHTML = markdown.render(source);
}
