(() => {
  const list = document.querySelector('.release-list');
  const cacheKey = 'stub-releases-v2';
  const interval = 5 * 60 * 1000;
  const translations = {
    '0.1.18': 'Model icons and reasoning levels sorted from lowest to highest',
    '0.1.17': 'Chat attachments and a built-in browser',
    '0.1.16': 'Shared chat context and live dictation in drafts'
  };

  const feed = 'https://api.github.com/repos/qpsychocode/stub-releases/releases?per_page=30';

  function describe(release) {
    const version = release.tag_name.replace(/^v/i, '');
    const title = (release.name || '').replace(/^(?:STUB\s+)?v?\d+\.\d+\.\d+\s*[-—–:]?\s*/i, '').trim();
    const firstLine = release.body_text?.split('\n').find(line => line.trim())?.trim();
    const text = title || firstLine || 'STUB ' + version;
    const summary = text.length > 150 ? text.slice(0, 149).replace(/\s+\S*$/, '') + '…' : text;
    return {
      version,
      summary,
      english: release.body?.match(/<!--\s*summary-en:\s*([^\r\n]+?)\s*-->/i)?.[1],
      url: release.html_url,
      html: release.body_html || '',
      text: release.body_text || release.body || ''
    };
  }

  function element(tag, text) {
    const node = document.createElement(tag);
    if (text) node.textContent = text;
    return node;
  }

  function bilingual(parent, ru, en) {
    for (const [lang, text] of Object.entries({ ru, en })) {
      const span = element('span', text);
      span.lang = lang;
      parent.append(span);
    }
  }

  // Rebuild only the formatting used in release notes. Never attach upstream HTML.
  const tags = new Set(['p', 'em', 'strong', 'del', 'ul', 'ol', 'li', 'blockquote', 'br', 'pre', 'code', 'hr']);
  function copyContent(source, parent) {
    for (const node of source.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        parent.append(node.data);
        continue;
      }
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      const tag = node.localName;
      if (tag === 'img') {
        const src = node.getAttribute('src');
        if (!/^https:\/\/(?:[\w-]+\.)*githubusercontent\.com\//i.test(src)) continue;
        const image = element('img');
        image.src = src;
        image.alt = node.getAttribute('alt') || '';
        image.loading = 'lazy';
        const link = element('a');
        link.href = src;
        link.dataset.preview = '';
        link.setAttribute('aria-haspopup', 'dialog');
        link.append(image);
        parent.append(link);
      } else if (tag === 'a' && !node.querySelector('img') && /^https:\/\//i.test(node.getAttribute('href'))) {
        const link = element('a', node.textContent);
        link.href = node.getAttribute('href');
        parent.append(link);
      } else if (tags.has(tag) || /^h[1-6]$/.test(tag)) {
        const child = element(tags.has(tag) ? tag : 'h3');
        copyContent(node, child);
        parent.append(child);
      } else if (!['script', 'style', 'iframe', 'object', 'svg'].includes(tag)) {
        copyContent(node, parent);
      }
    }
  }

  function entry(release) {
    const item = element('li');
    const details = element('details');
    const summary = element('summary');
    summary.append(element('strong', release.version));
    bilingual(summary, release.summary, release.english || translations[release.version] || release.summary);
    const notes = element('div');
    notes.className = 'release-notes';
    const template = element('template');
    template.innerHTML = release.html;
    const heading = template.content.firstElementChild;
    if (heading?.matches('h1,h2,h3') && heading.textContent.trim() === release.summary) heading.remove();
    // Older GitHub releases list extra downloads separated by middle dots.
    for (const link of template.content.querySelectorAll('a[href$="/STUB-x64.dmg"]')) {
      const separator = link.previousSibling;
      if (separator?.nodeType === Node.TEXT_NODE) separator.data = separator.data.replace(/\s*·\s*$/, '');
      link.remove();
    }
    copyContent(template.content, notes);
    if (!notes.childElementCount && !notes.textContent.trim()) notes.append(element('p', release.text.replace(/ · (?:\[macOS · Intel\]\([^)]+\)|macOS · Intel)/g, '')));
    const original = element('a');
    original.className = 'fine';
    original.href = release.url;
    bilingual(original, 'Релиз на GitHub ↗', 'Release on GitHub ↗');
    notes.append(original);
    details.append(summary, notes);
    item.append(details);
    return item;
  }

  let current;
  let pending;
  function render(releases) {
    if (!Array.isArray(releases) || !releases.length || releases.some(release =>
      !release?.summary || !/^https:\/\/github\.com\/qpsychocode\/stub-releases\/releases\/tag\//.test(release.url)
    )) return;
    const data = JSON.stringify(releases);
    pending = null;
    if (current === data) return;
    if (list.querySelector('details[open]')) {
      pending = releases;
      return;
    }
    const focused = list.querySelector('summary:focus strong')?.textContent;
    list.replaceChildren(...releases.map(entry));
    if (focused) {
      const position = releases.findIndex(release => release.version === focused);
      list.querySelectorAll('summary')[Math.max(0, position)].focus({ preventScroll: true });
    }
    current = data;
  }
  list.addEventListener('toggle', () => {
    if (pending) render(pending);
  }, true);

  async function loadReleases() {
    const response = await fetch(feed, {
      headers: { Accept: 'application/vnd.github.full+json' },
      signal: AbortSignal.timeout(10000)
    });
    if (!response.ok) throw new Error('GitHub returned ' + response.status);
    const data = await response.json();
    const latest = data
      .filter(item => item.published_at && !item.draft && !item.prerelease && /^v?\d+\.\d+\.\d+$/i.test(item.tag_name))
      .sort((a, b) => Date.parse(b.published_at) - Date.parse(a.published_at))
      .slice(0, 3)
      .map(describe);
    if (!latest.length) throw new Error('No published versions');
    return latest;
  }

  let nextCheck = 0;
  let timer;
  let loading = false;
  async function refresh() {
    clearTimeout(timer);
    if (document.hidden || loading) return;
    const remaining = nextCheck - Date.now();
    if (remaining > 0) {
      timer = setTimeout(refresh, remaining);
      return;
    }
    loading = true;
    nextCheck = Date.now() + interval;
    try {
      const releases = await loadReleases();
      render(releases);
      localStorage.setItem(cacheKey, JSON.stringify({ nextCheck, releases }));
    } catch {
      // Keep the last working list and the link to all releases.
    } finally {
      loading = false;
      timer = setTimeout(refresh, Math.max(0, nextCheck - Date.now()));
    }
  }

  try {
    const cached = JSON.parse(localStorage.getItem(cacheKey));
    if (cached) {
      render(cached.releases);
      if (current && cached.nextCheck <= Date.now() + interval) nextCheck = cached.nextCheck;
    }
  } catch {}
  refresh();
  document.addEventListener('visibilitychange', refresh);
})();
