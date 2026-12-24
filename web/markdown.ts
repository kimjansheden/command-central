import MarkdownIt from 'markdown-it';

/**
 * Renders a chat message's Markdown. Raw HTML in a message is escaped, so the
 * output holds only the elements Markdown itself produces. Web and mail links
 * open outside the dashboard. An agent also links to files, which the page
 * cannot open and a tap would leave it for, so any other link is only its text,
 * with the address as its title.
 */
const markdown = new MarkdownIt({ html: false, linkify: true, breaks: true });

const OPENS_OUTSIDE = /^(https?:|mailto:)/i;

// A refused address would leave the link's Markdown in the text; every link is parsed and the rule below decides.
markdown.validateLink = () => true;
markdown.core.ruler.push('link_targets', ({ tokens }) => {
  for (const { children } of tokens) {
    // An address in angle brackets can stand inside a link's text, so a closing token ends the innermost one.
    const open: string[] = [];
    for (const token of children ?? []) {
      if (token.type === 'link_open') {
        const address = String(token.attrGet('href'));
        token.tag = OPENS_OUTSIDE.test(address) ? 'a' : 'span';
        open.push(token.tag);
        if (token.tag === 'a') {
          token.attrSet('target', '_blank');
          token.attrSet('rel', 'noopener noreferrer');
        } else token.attrs = [['title', markdown.normalizeLinkText(address)]];
      } else if (token.type === 'link_close') token.tag = open.pop() ?? 'a';
    }
  }
});

// The page's policy refuses inline styles, so a table column's alignment becomes a class.
markdown.core.ruler.push('column_alignment', ({ tokens }) => {
  for (const token of tokens) {
    const [, side] =
      /^text-align:(\w+)$/.exec(String(token.attrGet('style'))) ?? [];
    if (side) token.attrs = [['class', `align-${side}`]];
  }
});

// An image names a file on the computer or the web, neither of which the page may load
// directly; the reading view draws local pictures itself, so the Markdown keeps its alt text.
markdown.renderer.rules.image = (tokens, index) =>
  markdown.utils.escapeHtml(tokens[index]?.content ?? '');

/** Fills `target` with the rendered Markdown of `source`. */
export function renderMarkdown(target: HTMLElement, source: string): void {
  target.innerHTML = markdown.render(source);
}
