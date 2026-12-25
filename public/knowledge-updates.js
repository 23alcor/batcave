export function notificationChanges(message) {
  return message.message.split(/\n\s*\n/).filter(block => block.trim()).map(block => {
    const [first, ...lines] = block.split('\n');
    const match = /^(Added|Updated|Removed): (.+)$/.exec(first);
    return {
      time: message.time,
      action: match ? match[1] : 'Notification',
      path: match ? match[2] : message.title,
      link: match && match[1] !== 'Removed' ? lines.find(line => /^obsidian:\/\/open\?/.test(line)) : null,
      details: match ? null : block,
    };
  });
}

const fileName = path => path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/i, '');
const listNames = new Intl.ListFormat('en', { style: 'long', type: 'conjunction' });

function updateSentence(message, changes) {
  const actions = ['Added', 'Updated', 'Removed'].flatMap(action => {
    const files = changes.filter(change => change.action === action);
    if (!files.length) return [];
    const names = files.map(change => fileName(change.path));
    if (names.length > 2) names.splice(2, names.length - 2, `${files.length - 2} more`);
    return [`${action.toLowerCase()} ${listNames.format(names)}`];
  });
  if (!actions.length) return message.title;
  const sentence = listNames.format(actions);
  return sentence[0].toUpperCase() + sentence.slice(1) + '.';
}

export async function renderKnowledgeUpdates(view, { api, esc, role, tz }) {
  if (role !== 'owner') {
    view.innerHTML = '<section class="card"><h1>Knowledge updates</h1><p>Knowledge updates are available only to the owner.</p></section>';
    return;
  }
  view.innerHTML = `<header class="head loop-head"><div><h1>Knowledge updates</h1><div class="sub">Recent changes in Bat Vault · Same feed as ntfy</div></div><button class="btn small" data-action="reload">Refresh</button></header>
    <section class="card" aria-live="polite"><p class="muted">Loading knowledge updates…</p></section>`;
  const list = view.querySelector('section');
  try {
    const data = await api('/api/knowledge-updates');
    const date = time => new Date(time).toLocaleString(undefined, { timeZone: tz, month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    const updates = data.messages;
    list.innerHTML = `<div class="card-head"><h2>${updates.length} recent ${updates.length === 1 ? 'update' : 'updates'}</h2></div>
      ${updates.length ? `<table class="knowledge-table"><caption class="sr">Vault updates, newest notifications first</caption><thead><tr><th scope="col">Received</th><th scope="col">Update</th><th scope="col">Changes</th></tr></thead><tbody>${updates.map(message => {
        const changes = notificationChanges(message);
        const time = message.time * 1000;
        const entries = changes.map(change => {
          if (change.details) {
            return `<li class="knowledge-message">${change.details.split('\n').map(line => /^obsidian:\/\/open\?/.test(line) ? `<a href="${esc(line)}">Open in Obsidian</a>` : esc(line)).join('<br>')}</li>`;
          }
          const name = esc(fileName(change.path));
          const folder = change.path.slice(0, change.path.lastIndexOf('/') + 1);
          const file = change.link ? `<a href="${esc(change.link)}" aria-label="${esc('Open ' + change.path + ' in Obsidian')}">${name}</a>` : name;
          return `<li class="knowledge-message">${esc(change.action)} · ${file}${folder ? `<span class="knowledge-path">${esc(folder.slice(0, -1))}</span>` : ''}</li>`;
        }).join('');
        return `<tr><td><time datetime="${esc(new Date(time).toISOString())}">${esc(date(time))}</time></td><td>${esc(updateSentence(message, changes))}</td><td><details><summary>${changes.every(change => change.action === 'Notification') ? 'View message' : 'View changes'}</summary><ul>${entries}</ul></details></td></tr>`;
      }).join('')}</tbody></table>` : '<div class="empty">No recent updates in the ntfy cache. New vault changes will appear here after the watcher publishes them.</div>'}
      <p class="muted loop-foot">Up to 100 cached notifications from the last 24 hours · Checked ${esc(date(data.queried_at))} · Older messages expire with ntfy’s cache.</p>`;
  } catch (error) {
    list.innerHTML = `<h2>Couldn’t load knowledge updates</h2><p class="muted">${esc(error.message)}</p><button class="btn small" data-action="reload">Try again</button>`;
  }
}
