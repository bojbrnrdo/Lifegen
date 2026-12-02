
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { simplifyNetworkDetail } from '../public/admin/js/views/networkDetailUI.js';

const moduleCode = readFileSync(new URL('../public/admin/js/views/networkDetailUI.js', import.meta.url), 'utf8');
const view = readFileSync(new URL('../public/admin/js/views/lifegroups.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/admin/styles.css', import.meta.url), 'utf8');
const refCss = readFileSync(new URL('../public/admin/reference-layout.css', import.meta.url), 'utf8');

function fakeElement(tag = 'div', attrs = {}) {
  const el = {
    tagName: tag.toUpperCase(),
    className: attrs.className || '',
    id: attrs.id || '',
    dataset: { ...(attrs.dataset || {}) },
    children: [],
    parentNode: null,
    textContent: '',
    _innerHTML: '',
    get innerHTML() { return el._innerHTML; },
    set innerHTML(val) {
      el._innerHTML = String(val);
      for (const m of el._innerHTML.matchAll(/<(\w+)([^>]*?)\bid="([^"]+)"([^>]*)>/g)) {
        const child = fakeElement(m[1], { id: m[3] });
        el.append(child);
      }
    },
    hidden: false,
    disabled: false,
    classList: {
      add(...names) { el.className = [el.className, ...names].filter(Boolean).join(' '); },
      contains(name) { return el.className.split(/\s+/).includes(name); },
    },
    append(...nodes) {
      for (const n of nodes) {
        if (n.parentNode) n.parentNode.children = n.parentNode.children.filter((c) => c !== n);
        n.parentNode = el;
        el.children.push(n);
      }
    },
    before(node) {
      if (!el.parentNode) return;
      const idx = el.parentNode.children.indexOf(el);
      node.parentNode = el.parentNode;
      el.parentNode.children.splice(idx, 0, node);
    },
    replaceChildren(...nodes) {
      el.children = [];
      el.append(...nodes);
    },
    remove() {
      if (!el.parentNode) return;
      el.parentNode.children = el.parentNode.children.filter((c) => c !== el);
      el.parentNode = null;
    },
    removeAttribute() {},
    querySelector(sel) { return el.querySelectorAll(sel)[0] || null; },
    querySelectorAll(sel) {
      const parts = sel.split(/\s+/);
      const matchOne = (node, token) => {
        if (token.startsWith('#')) return node.id === token.slice(1);
        if (token.startsWith('.')) return node.classList.contains(token.slice(1));
        return node.tagName.toLowerCase() === token.toLowerCase();
      };
      const results = [];
      const walk = (node, depth) => {
        for (const child of node.children) {
          if (parts.length === 1) {
            if (matchOne(child, parts[0])) results.push(child);
          } else if (depth === 0 && matchOne(child, parts[0])) {
            const sub = child.querySelectorAll(parts.slice(1).join(' '));
            results.push(...sub);
          }
          walk(child, depth);
        }
      };
      walk(el, 0);
      return results;
    },
    closest(sel) {
      let cur = el.parentNode;
      while (cur) {
        if (sel.startsWith('.') && cur.classList.contains(sel.slice(1))) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
  };
  return el;
}

function buildStructureFixture(cellCount) {
  const prevDoc = globalThis.document;
  globalThis.document = { createElement: (tag) => fakeElement(tag) };
  try {
    const main = fakeElement('div');
    const header = fakeElement('div', { className: 'page-header' });
    const stats = fakeElement('div', { className: 'grid grid--stats' });
    for (let i = 0; i < 5; i++) {
      const card = fakeElement('div', { className: 'card stat' });
      card.append(fakeElement('span', { className: 'stat__label' }), fakeElement('span', { className: 'stat__value' }));
      stats.append(card);
    }
    const structureCard = fakeElement('div', { className: 'card' });
    const cardHeader = fakeElement('div', { className: 'card__header' });
    cardHeader.append(fakeElement('h2'));
    const cardBody = fakeElement('div', { className: 'card__body' });
    const tree = fakeElement('div', { className: 'tree' });
    const rootWrap = fakeElement('div', { className: 'tree__root' });
    rootWrap.append(fakeElement('div', { className: 'tree__node tree__node--root' }));
    const childrenEl = fakeElement('div', { className: 'tree__children' });
    const cells = [];
    if (cellCount === 0) {
      childrenEl.append(fakeElement('div', { className: 'tree__node' }));
    } else {
      for (let i = 0; i < cellCount; i++) {
        cells.push({ id: i + 1 });
        childrenEl.append(fakeElement('details', { className: 'tree__node tree__node--group', dataset: { gid: String(i + 1) } }));
      }
    }
    tree.append(rootWrap, childrenEl);
    cardBody.append(tree);
    structureCard.append(cardHeader, cardBody);
    const calendar = fakeElement('div', { id: 'netCalendar' });
    main.append(header, stats, structureCard, calendar);
    simplifyNetworkDetail(main, { cells, cal: null, manage: true, leaderRegistered: true });
    return { main, childrenEl };
  } finally {
    globalThis.document = prevDoc;
  }
}

test('Network detail uses a separate compact workspace instead of removing real groups', () => {
  assert.match(view, /simplifyNetworkDetail\(main, \{ cells, cal, manage, leaderRegistered: Boolean\(n\.leader_person_id\) \}\)/);
  assert.match(moduleCode, /workspace\.append\(structure\)/);
  assert.match(moduleCode, /structure\.querySelector\('\.tree__node--root'\)/);
  assert.match(moduleCode, /network-detail__stats/);
  assert.match(css, /network-detail__workspace/);
});

test('the attendance history and meeting report are gone from the Network page', () => {
  // Removed on request: the "Attendance & meeting history" disclosure, its
  // eight-week grid, the "Report meeting" action and the "Meetings this week"
  // figure. The calendar data is still fetched because the structure and the
  // leader team depend on it, so the element must be removed, not left orphaned.
  // Assert on the markup, not on the words: the file explains the removal in a
  // comment, and a bare phrase check would match that instead.
  assert.doesNotMatch(moduleCode, /history\.id = 'netAttendanceHistory'/);
  assert.doesNotMatch(moduleCode, /'<summary><span><strong>Attendance/);
  assert.doesNotMatch(moduleCode, /textContent = 'Meetings this week'/);
  assert.doesNotMatch(moduleCode, /textContent = 'Report meeting'/);
  assert.doesNotMatch(moduleCode, /history\.append\(calendar\)/);
  assert.match(moduleCode, /calendar\.remove\(\)/, 'the calendar element is removed from the page');
  // The button is no longer built at all, so nothing has to remove it either.
  assert.doesNotMatch(view, /id="netReport"/, 'no report button is rendered');
  assert.doesNotMatch(view, /#netReport'\).onclick/, 'no handler is bound to the removed button');
  // No on-demand loader may be registered for a disclosure that no longer exists.
  assert.doesNotMatch(view, /compact\.history\.addEventListener/);
  assert.doesNotMatch(view, /netAttendanceHistory/);
});

test('Creating a Lifegroup from its Network defaults to the correct Network and category', () => {
  assert.match(view, /groupForm\(null, \(\) => renderNetwork\(\{ main \}, id\), \{ networkId: n\.id, gender: n\.gender \}\)/);
  assert.match(view, /const selectedNetworkId = g\?\.network_id \?\? networkId/);
  assert.match(view, /const selectedGender = g\?\.gender \?\? gender/);
});

test('Network editing, membership, cell-leader actions and history are retained', () => {
  assert.match(view, /main\.querySelector\('#editNet'\)/);
  assert.match(view, /main\.querySelector\('#addCellLeader'\)/);
  assert.match(view, /main\.querySelectorAll\('\[data-add-member\]'\)/);
  assert.match(view, /bindMemberActions\(main, groupsById, refresh\)/);
  assert.match(moduleCode, /main\.querySelector\('#netCalendar'\)/);
  assert.match(moduleCode, /aside\.querySelector\('#netExtras'\)/);
});

test('Network structure chooses an accurate tree layout for 0-6+ Cell Leaders without orphaned row connectors', () => {
  const empty = buildStructureFixture(0);
  assert.equal(empty.childrenEl.dataset.treeLayout, 'single');
  assert.equal(empty.childrenEl.children.length, 1);

  const single = buildStructureFixture(1);
  assert.equal(single.childrenEl.dataset.treeLayout, 'single');
  assert.equal(single.childrenEl.children.length, 1);

  const pair = buildStructureFixture(2);
  assert.equal(pair.childrenEl.dataset.treeLayout, 'pair');
  assert.equal(pair.childrenEl.children.length, 2);

  const trio = buildStructureFixture(3);
  assert.equal(trio.childrenEl.dataset.treeLayout, 'trio');
  assert.equal(trio.childrenEl.children.length, 3);

  const six = buildStructureFixture(6);
  assert.equal(six.childrenEl.dataset.treeLayout, 'spine');
  assert.equal(six.childrenEl.children.length, 3, '6 Cell Leaders group into 3 balanced 2-column rows');
  for (const row of six.childrenEl.children) {
    assert.equal(row.className, 'tree__row');
    assert.equal(row.children.length, 2);
  }
  assert.deepEqual(
    six.main.querySelectorAll('details').map((d) => d.dataset.gid),
    ['1', '2', '3', '4', '5', '6'],
    'every Cell Leader node and data-gid stays intact inside the tree'
  );

  const five = buildStructureFixture(5);
  assert.equal(five.childrenEl.dataset.treeLayout, 'spine');
  assert.equal(five.childrenEl.children.length, 3);
  assert.equal(five.childrenEl.children[2].children.length, 1, 'odd Cell Leader sits cleanly in the final row');
});

test('Network detail stats and structure CSS avoid blank columns, misaligned tree bars, and topbar scroll bleed', () => {
  assert.match(css, /\.network-detail \.network-detail__stats\s*\{[^}]*grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.doesNotMatch(css, /nth-child\(3\)\)::before\s*\{\s*left:16\.66%/);
  assert.match(css, /data-tree-layout="spine"/);
  assert.match(css, /\.network-detail__structure \.tree__row/);
  assert.match(css, /@container \(max-width:560px\)/);
  assert.match(css, /@container \(max-width:400px\)/);
  assert.match(css, /\.network-detail__structure \.tree__members \.table--stack/);
  assert.match(refCss, /\.app>\.topbar::before\{/);
});

test('Network Leader members view renders Cell Leaders side by side in a 2-column grid', () => {
  assert.match(view, /class="cl-grid"/);
  assert.match(view, /class="cl-card"/);
  assert.match(css, /\.cl-grid\{display:grid;grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/);
  assert.match(css, /\.cl-card\{/);
});
