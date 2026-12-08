// Loads the browser half the way dsh's module loader does: capture the
// registration, then run its factory with a stub `require`. Run with `npm test`.
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'

const source = readFileSync(new URL('./client.js', import.meta.url), 'utf8')

let failed = false
const assert = (ok, what) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`)
  if (!ok) failed = true
}

let reg
// The bundle injects a style tag; the stub records it instead of touching a DOM.
let headerCss = ''
const fakeElement = { setAttribute: () => {}, set textContent(value) { headerCss = value } }
runInNewContext(source, {
  window: { __ModuleLoader__: { load: (r) => { reg = r } } },
  document: { querySelector: () => null, createElement: () => fakeElement, head: { append: () => {} } },
  localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
  fetch: () => new Promise(() => {}),
  Symbol, Object, console,
})
assert(reg?.id === 'dsh-termcp', 'bundle registers as dsh-termcp')

// A hook runtime just big enough to open a drawer: state lives across renders and a
// setter schedules one. Without it the drawer is unreachable and its contents untested.
let hook
const react = {
  useState(init) {
    const i = hook.cursor++
    if (!(i in hook.states)) hook.states[i] = typeof init === 'function' ? init() : init
    return [
      hook.states[i],
      (next) => {
        hook.states[i] = typeof next === 'function' ? next(hook.states[i]) : next
        hook.dirty = true
      },
    ]
  },
  useEffect: () => {},
  createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() }),
}

/** Mount once, then re-render after every state change, the way React would. */
function mount(component) {
  hook = { states: [], cursor: 0, dirty: false }
  const run = () => {
    hook.cursor = 0
    hook.dirty = false
    hook.tree = component({})
  }
  run()
  return {
    get tree() {
      return hook.tree
    },
    act(fn) {
      for (let guard = 0; guard < 20; guard += 1) {
        fn()
        fn = () => {}
        if (!hook.dirty) break
        run()
      }
    },
  }
}
const mod = reg.factory((name) => {
  if (name === 'react') return react
  throw new Error(`unexpected require: ${name}`)
})

// Services are declared, never discovered: a real client context throws on a read that
// was not declared, so the list is part of the contract.
const WANT_INJECT = ['slots', 'locale', 'sidebarRightTabs', 'sidebarRight']
assert(mod.inject.join() === WANT_INJECT.join(), `inject is ${mod.inject.join()}`)
assert(typeof mod.apply === 'function', 'apply is a function')
assert(headerCss !== '', 'the bundle injects its header style sheet')
const { ENTRY_ATTR } = mod

/** A client context that disposes like the real one, so the toggles can be exercised. */
function stub(options = {}) {
  const registered = []
  const types = []
  const opened = []
  const disposers = []
  const toggled = []
  const ctx = {
    registered,
    types,
    opened,
    toggled,
    expanded: false,
    activeTab: undefined,
    throwOnColumn: options.throwOnColumn === true,
    effect(fn) {
      const d = fn()
      if (typeof d === 'function') disposers.push(d)
      return d
    },
    // The dictionaries are captured, not stubbed: assertions then read the copy a person
    // actually sees, and a missing key shows up as its own name.
    locale: {
      register: (ns, dict) => {
        ctx.dict = dict
      },
      bind: (ns) => (key) => ctx.dict?.zh?.[key] ?? key,
    },
    slots: {
      inject: (name, fn) => fn(),
      register(options, component) {
        const entry = { options, component }
        registered.push(entry)
        return () => {
          const at = registered.indexOf(entry)
          if (at >= 0) registered.splice(at, 1)
        }
      },
    },
    sidebarRightTabs: { register: (definition) => { types.push(definition); return () => {} } },
    // The column's public face, as far as this bundle uses it: open, ask what is in front,
    // ask whether it is showing, and put it away.
    sidebarRight: {
      openTab: (kind, options) => {
        if (ctx.throwOnColumn) throw new Error('no session on screen')
        opened.push({ kind, options })
        ctx.expanded = true
        ctx.activeTab = { kind }
      },
      active: () => (ctx.throwOnColumn ? (() => { throw new Error('no session on screen') })() : ctx.activeTab),
      isExpanded: () => (ctx.throwOnColumn ? (() => { throw new Error('no session on screen') })() : ctx.expanded),
      toggleExpanded: () => {
        ctx.expanded = !ctx.expanded
        ctx.toggled.push(ctx.expanded)
      },
    },
    dict: undefined,
  }
  mod.apply(ctx)
  return ctx
}

/**
 * Every element of a given component in a rendered tree.
 *
 * Found by walking, not by position: a test that depends on where a card nests its
 * children breaks the next time the card is rearranged.
 */
function findAll(node, name, out = []) {
  if (Array.isArray(node)) {
    for (const child of node) findAll(child, name, out)
    return out
  }
  if (!node || typeof node !== 'object') return out
  // A component (by function name) or a host element (by tag string) — the gear is a
  // plain <button>, and looking for it by tag is how a person would.
  if (node.type === name || (typeof node.type === 'function' && node.type.name === name)) out.push(node)
  findAll(node.children, name, out)
  return out
}

/** Every string in a rendered tree, so an assertion reads like the screen does. */
function text(node) {
  if (typeof node === 'string') return node
  if (Array.isArray(node)) return node.map(text).join(' ')
  if (!node || typeof node !== 'object') return ''
  return text(node.children)
}

const slotNames = (ctx) => ctx.registered.map((r) => r.options.name).sort()
const slot = (ctx, name) => ctx.registered.find((r) => r.options.name === name)

// ── both entries on by default ───────────────────────────────────────────────
{
  const ctx = stub()
  assert(
    slotNames(ctx).join() ===
      ['conversation.header.leading', 'conversation.session.header.utilities', 'main', 'settings.plugins.tab', 'sidebar.panellist', 'sidebar.right.pane.tab', 'sidebar.right.pane.tab.title'].join(),
    'a fresh install registers every surface',
  )
  // The rail icon and the panel are one entry: an icon that selects nothing, or a
  // panel nothing selects, are both a panel a person cannot reach.
  assert(slot(ctx, 'sidebar.panellist').options.id === slot(ctx, 'main').options.key, 'the rail icon selects the main panel')
  assert(slot(ctx, 'sidebar.panellist').options.id !== 'conversation', '`conversation` is reserved by dsh')

  // The terminal, and a gear. The gear's drawer is settings — where it points, and two
  // actions — never a status board: scenes and callback counts are the plugin's own
  // business and read as noise in a terminal.
  const tree = mount(slot(ctx, 'main').component).tree
  const flat = JSON.stringify(tree)
  assert(flat.includes('iframe'), 'the main panel renders the terminal')
  assert(!flat.includes('<input'), 'the drawer starts closed, so nothing is asked of the reader')
  for (const word of ['scenes', 'mounted', 'callbacks', 'subscribed']) {
    assert(!flat.includes(word), `the terminal shows no "${word}" counter`)
  }

  // ── the right column ───────────────────────────────────────────────────────
  assert(ctx.types.length === 1, 'one tab type is registered')
  const [type] = ctx.types
  const pane = slot(ctx, 'sidebar.right.pane.tab')
  const chip = slot(ctx, 'sidebar.right.pane.tab.title')
  assert(type.id === pane.options.key, 'the tab body is keyed by the type id')
  assert(type.id === chip.options.key, 'the tab chip is keyed by the type id')
  assert(type.kind === type.id, '`openTab` names the kind, which must address this type')
  assert(typeof type.title === 'function', 'the tab title is lazy, so a language switch follows')

  const paneTree = JSON.stringify(pane.component({}))
  assert(paneTree.includes('iframe'), 'the tab body renders the terminal')
  assert(!paneTree.includes('minHeight":420'), 'the tab body imposes no centre-panel floor')

  // ── the header entry point ─────────────────────────────────────────────────
  // TWO ENTRIES, ONE BUTTON. dsh has no right-hand seat that exists in both states:
  // `corner` is a `single` seat dsh's own right-column ExpandButton occupies, and the
  // `utilities` row is inside `!hideChrome`, so a blank Session hides it. So one entry sits
  // in the row when there is a row, and a pinned one stands in when there is not — and the
  // style sheet makes sure only one is ever visible.
  const leading = slot(ctx, 'conversation.header.leading')
  const utilities = slot(ctx, 'conversation.session.header.utilities')
  assert(typeof leading.options.inject === 'function', 'the header action is handed its opener')
  assert(typeof utilities.options.inject === 'function', 'so is the seated one')
  const props = leading.options.inject()
  assert(typeof props.open === 'function', 'the header action has an opener')

  // A TOGGLE. First press shows the console; a second press with the console already in
  // front puts the column away. dsh's own button on the same line does exactly this, and a
  // button that is visibly on does nothing else.
  props.open()
  assert(ctx.opened.length === 1, 'the first press opens the tab')
  assert(ctx.opened[0].kind === type.kind, `it opens "${ctx.opened[0].kind}", registered "${type.kind}"`)
  assert(ctx.expanded === true, 'and the column is showing')

  props.open()
  assert(ctx.opened.length === 1, 'a second press opens nothing new')
  assert(ctx.toggled.join() === 'false', 'it puts the column away')

  props.open()
  assert(ctx.opened.length === 2 && ctx.expanded === true, 'a third press brings it back')

  // Showing, but with someone else's tab in front: the press has something to reveal, so it
  // reveals rather than collapsing.
  ctx.activeTab = { kind: 'someone-else' }
  props.open()
  assert(ctx.opened.length === 3, 'a press with another tab in front reopens ours')
  assert(ctx.toggled.length === 1, 'and does not collapse the column')

  // No Session on screen: the column has nothing to act on and the calls throw.
  // A click can land here, so nothing may escape.
  const bare = stub({ throwOnColumn: true })
  const bareProps = slot(bare, 'conversation.header.leading').options.inject()
  let threw = false
  try {
    bareProps.open()
  } catch {
    threw = true
  }
  assert(!threw, 'a press with no Session on screen is swallowed, not thrown')

  // The pinned stand-in: in the flow of the header's LEFT cell, so it has to place itself.
  const pinned = leading.component(props)
  assert(pinned?.type === 'button', 'the header action is a button')
  assert(typeof pinned.children[0]?.type === 'function', 'the header action carries a glyph')
  assert(pinned.props[ENTRY_ATTR] === 'pinned', 'the stand-in is marked as such')
  assert(pinned.props.style.position === undefined, 'it carries no placement of its own: the sheet places it')
  // THE ONE THAT MATTERS. An inline `display` outranks every selector, so a button that sets
  // it can never be hidden by the sheet — both entries stay on screen at once.
  // EVERY property the sheet toggles must be absent from the inline style: an inline
  // attribute outranks every selector, so a button that declares its own `display` cannot be
  // hidden and one that declares its own `background` cannot change face.
  for (const property of ['display', 'background', 'color']) {
    assert(pinned.props.style[property] === undefined, `the button declares no inline ${property}`)
  }
  assert(headerCss.includes(`[${ENTRY_ATTR}]{`), 'the sheet supplies what the button withheld')
  assert(headerCss.includes('background: transparent'), 'the resting face comes from the sheet')

  // The seated one is laid out by dsh, so it carries no geometry of its own.
  const seated = utilities.component(props)
  assert(seated?.type === 'button', 'the seated entry is a button too')
  assert(seated.props[ENTRY_ATTR] === 'seated', 'and is marked as the seated one')
  assert(seated.props.style.display === undefined, 'and likewise leaves display to the sheet')
  assert(seated.props.style.background === undefined, 'and its face to the sheet')

  // ONE OF THEM AT A TIME, by style sheet, and the pinned one keeps clear of dsh's corner.
  assert(headerCss.includes('pinned]{position:absolute;top:12px;right:12px'), 'the stand-in is pinned top-right')
  assert(headerCss.includes('body:has([data-sidebar-right-expand])'), 'it makes room for the corner control')
  assert(headerCss.includes('body:has([data-termcp-entry=seated]) [data-termcp-entry=pinned]{display:none}'), 'and hides once the seated entry exists')
  // The room-making rule names the BUTTON, not its container: the container survives a
  // Session even when its occupant returns null, and would then hold a gap open beside
  // nothing.
  assert(!headerCss.includes('data-conversation-header-corner'), 'it keys on the corner button, not the corner div')

  // THE TOGGLE FACE. On while the column is open AND our tab is the selected one — the same
  // two facts the press reads. Both are dsh's own DOM: the frame drops
  // `data-rightbar-collapsed` when the column is open, and the selected tab carries
  // `aria-selected`.
  assert(headerCss.includes('body:not(:has([data-rightbar-collapsed]))'), 'on only while the column is open')
  // THE TAB'S DOM ID IS ITS ADDRESS, NOT ITS KIND. dsh records a page under
  // `pageAddress(kind)` = `sidebar://<kind>`; matching the bare kind finds nothing.
  assert(headerCss.includes(`[data-dockkit-tab=${JSON.stringify(`sidebar://${type.id}`)}][aria-selected=true]`), 'and only while our tab is the selected one, addressed as dsh addresses it')
  assert(!headerCss.includes(`[data-dockkit-tab=${JSON.stringify(type.id)}]`), 'the bare kind is not the tab id')
  assert(headerCss.includes('--dsw-alias-interactive-bg-active'), 'the on-face uses a dsh alias, not a hand-picked colour')
  assert(!headerCss.includes('#'), 'no raw colour anywhere in the sheet')

  // It does NOT claim the occupied corner: a `single` seat dsh already fills. Doing so is
  // not a second button, it is a lost ExpandButton and a thrown effect.
  assert(!slot(ctx, 'conversation.session.header.corner'), 'it does not claim the occupied corner')
}

// ── the gear shows the wiring, not settings ─────────────────────────────────
{
  const ctx = stub()
  const panel = mount(slot(ctx, 'main').component)
  const gear = findAll(panel.tree, 'button').find((b) => b.props['aria-expanded'] === false)
  assert(gear !== undefined, 'the terminal has a gear')

  assert(findAll(panel.tree, 'Wiring').length === 0, 'the drawer starts closed')

  panel.act(() => gear.props.onClick())
  const drawn = JSON.stringify(panel.tree)
  assert(findAll(panel.tree, 'Wiring').length === 1, 'the gear opens the drawer')
  assert(!drawn.includes('"input"'), 'the drawer does NOT offer the address — that is a setting')

  // The wiring view is driven directly, so what it renders is checked without a server.
  const [node] = findAll(panel.tree, 'Wiring')
  const { t } = node.props
  const tree = node.type({
    t,
    onRefresh: () => {},
    status: {
      scenes: [
        { ext: 'analysis', session: 'analysis', plugins: ['./fixture.mjs'] },
        { ext: 'uniTerm', session: null, plugins: [] },
      ],
      mounted: [{ name: './fixture.mjs', effects: ['fixture:real-run'] }],
    },
  })
  const shown = text(tree)
  assert(shown.includes('analysis') && shown.includes('uniTerm'), 'one row per ext')
  assert(shown.includes('./fixture.mjs'), 'a mounted plugin is named')
  assert(shown.includes('fixture:real-run'), 'its hooks are listed')
  assert(shown.includes('钩子 1'), 'the hook count comes from the ledger, not a second tally')
  assert(shown.includes('未指定'), 'an ext that named no session says so')
  assert(shown.includes('无插件'), 'an ext with nothing to mount says so')

  // A scene that declared a plugin cordis never mounted is the case worth seeing.
  const broken = text(node.type({
    t,
    onRefresh: () => {},
    status: { scenes: [{ ext: 'x', session: 'x', plugins: ['./gone.mjs'] }], mounted: [] },
  }))
  assert(broken.includes('未挂载'), 'a plugin that failed to import reads as not mounted')

  // ── the bridge row: whether any of the above is reachable ────────────────
  //
  // A healthy mount list next to a bridge that failed is the exact state this row
  // exists for — every plugin mounted, and the model unable to reach one tool.
  const withBridge = (bridge) =>
    text(node.type({
      t,
      onRefresh: () => {},
      status: { scenes: [], mounted: [], bridge },
    }))
  assert(withBridge({ state: 'mounted', mode: 'stdio', tools: 3 }).includes('stdio · 3 个工具'), 'a mounted bridge names its transport and tool count')
  const failed = withBridge({ state: 'failed', error: 'create ext failed' })
  assert(failed.includes('桥失败') && failed.includes('create ext failed'), 'a failed bridge carries the reason')
  assert(withBridge({ state: 'off' }).includes('桥已关'), 'a bridge turned off says so rather than looking absent')
  // And the row survives having no scenes at all, which is the state a fresh install is in.
  assert(withBridge({ state: 'starting' }).includes('启动中'), 'the bridge row renders even with nothing mounted')
}

// ── the settings card is where a person is asked things ─────────────────────
let settings
{
  const ctx = stub()
  const card = slot(ctx, 'settings.plugins.tab')
  assert(card.options.id === 'termcp', 'the settings page has its own id')
  assert(typeof card.options.label === 'function', 'the settings tab label is lazy')

  const tree = mount(card.component).tree
  const flat = JSON.stringify(tree)
  assert(flat.includes('终端地址'), 'the card offers the address')
  assert(flat.includes('侧栏图标') && flat.includes('对话头部按钮'), 'the card offers both entry switches')

  // The switches are found the way a person finds them — by the checkbox they render.
  // Found by walking, not by position.
  const toggles = findAll(tree, 'Toggle')
  assert(toggles.length === 2, 'two switches are rendered')
  settings = { ctx, toggles, card }
}

// ── a switch turns a surface off, for real ──────────────────────────────────
{
  const { ctx, toggles } = settings
  toggles[0].props.onChange(false) // entryMain
  assert(!slot(ctx, 'sidebar.panellist') && !slot(ctx, 'main'), 'switching the main entry off disposes it')
  assert(slot(ctx, 'settings.plugins.tab'), 'the settings page survives its own switch')
  assert(slot(ctx, 'conversation.header.leading'), 'the other entry is untouched')

  toggles[0].props.onChange(true)
  assert(slot(ctx, 'sidebar.panellist') && slot(ctx, 'main'), 'switching it back on restores it')

  toggles[1].props.onChange(false) // entrySide
  assert(!slot(ctx, 'conversation.header.leading'), 'switching the side entry off disposes the header entry')
  assert(!slot(ctx, 'conversation.session.header.utilities'), 'both entries go with it')
  assert(slot(ctx, 'main'), 'the main entry is untouched')
}

if (failed) process.exitCode = 1
else console.log('ok — browser half verified')
