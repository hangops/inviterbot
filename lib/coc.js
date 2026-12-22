'use strict';

/**
 * Fetch the Code of Conduct as Markdown and render it for the signup page.
 *
 * Only the Markdown the CoC uses is supported: headings, paragraphs, `*`/`-`
 * lists, `---` rules, **bold**, and [links](https://...). All text is
 * HTML-escaped before any markup is added, so the source cannot inject HTML.
 */

const noop = () => undefined;

function escapeHtml(text) {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll('\'', '&#39;');
}

function inline(text) {
  return escapeHtml(text)
    .replaceAll(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
    .replaceAll(
      /\[([^\]]+)]\((https?:\/\/[^\s)]+)\)/g,
      '<a href="$2" rel="noopener" target="_blank">$1</a>',
    );
}

function renderMarkdown(markdown) {
  const html = [];
  let paragraph = [];
  let list = [];

  const flush = () => {
    if (paragraph.length > 0) {
      html.push(`<p>${inline(paragraph.join(' '))}</p>`);
      paragraph = [];
    }

    if (list.length > 0) {
      html.push(`<ul>${list.map(item => `<li>${inline(item)}</li>`).join('')}</ul>`);
      list = [];
    }
  };

  for (const raw of markdown.split(/\r?\n/)) {
    const line = raw.trim();
    const heading = /^(#{1,6})\s+(.*)$/.exec(line);
    const item = /^[*-]\s+(.*)$/.exec(line);

    if (!line) {
      flush();
    } else if (/^-{3,}$/.test(line)) {
      flush();
      html.push('<hr>');
    } else if (heading) {
      flush();
      // Page h1 is the site's; CoC headings start at h3.
      const level = Math.min(heading[1].length + 2, 6);
      html.push(`<h${level}>${inline(heading[2])}</h${level}>`);
    } else if (item) {
      if (paragraph.length > 0) {
        flush();
      }

      list.push(item[1]);
    } else {
      if (list.length > 0) {
        flush();
      }

      paragraph.push(line);
    }
  }

  flush();
  return html.join('\n');
}

async function loadCoc(source, {enabled = true, fetch: fetchImpl = globalThis.fetch, logger = noop} = {}) {
  if (!enabled || !source) {
    return null;
  }

  try {
    const res = await fetchImpl(source);
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }

    return renderMarkdown(await res.text());
  } catch (error) {
    logger(`Could not load the Code of Conduct from ${source}: ${error.message}; showing the link only`);
    return null;
  }
}

module.exports = {loadCoc, renderMarkdown};
