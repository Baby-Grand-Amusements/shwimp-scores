import { attach, Element, fade, glide, h, NAPPING, rankText } from './dom.js'

const PERIODS = { today: 'Today', week: 'Week', all: 'All time' }

// <score-board game="…" board="…" period="today|week|all" rows="10">
export const boardElement = (create) =>
  class extends Element {
    static observedAttributes = ['game', 'board', 'period', 'rows']

    #box
    #title = h('div', { class: 'title', part: 'title', 'aria-hidden': 'true' })
    #caption = h('caption', { class: 'sr' })
    #body = h('tbody')
    #spare = h('tfoot', { 'aria-hidden': 'true' }) // room for the rows that aren't there, so the board keeps its size
    #message = h('p', { class: 'quiet', part: 'message' })
    #tabs = Object.entries(PERIODS).map(([period, label]) =>
      h('button', { type: 'button', class: 'tab', part: 'tab', onclick: (event) => {
        this.setAttribute('period', period)
        if (event.detail) event.currentTarget.blur() // clicked rather than pressed, so the keys go back to the game
      } }, label)
    )
    #table = h('table', {}, this.#caption,
      h('thead', { class: 'sr' }, h('tr', {}, ...['Rank', 'Player', 'Score'].map((text) => h('th', { scope: 'col' }, text)))),
      this.#body, this.#spare
    )
    #rows = h('div', { class: 'rows' }, this.#table, this.#message)
    #drawn = null // what the rows and the message say now
    #seen
    #stop

    connectedCallback() {
      if (!this.#box) {
        this.#box = attach(this)
        this.#box.append(
          h('div', { class: 'head' }, this.#title, h('div', { class: 'tabs', part: 'tabs', role: 'group', 'aria-label': 'Period' }, ...this.#tabs)),
          this.#rows
        )
      }
      this.#label()
      // Boards usually sit in a results panel that is hidden during play. Ask only while on screen.
      if (!globalThis.IntersectionObserver) return this.#open()
      this.#seen = new IntersectionObserver((entries) => (entries.at(-1).isIntersecting ? this.#open() : this.#close()))
      this.#seen.observe(this)
    }

    disconnectedCallback() {
      this.#seen?.disconnect()
      this.#close()
    }

    attributeChangedCallback(name, before, after) {
      if (!this.#box || before === after) return
      this.#label()
      if (this.#stop) {
        this.#close()
        this.#open()
      }
    }

    get #scores() {
      return create({ game: this.getAttribute('game') })
    }
    get #id() {
      return this.getAttribute('board')
    }
    get #period() {
      const period = this.getAttribute('period')
      return Object.keys(PERIODS).includes(period) ? period : 'today'
    }

    #label() {
      const name = this.#scores.info(this.#id)?.name ?? ''
      this.#title.textContent = name
      this.#caption.textContent = `${name}, ${PERIODS[this.#period]}`
      this.#tabs.forEach((tab, index) => tab.setAttribute('aria-pressed', Object.keys(PERIODS)[index] === this.#period))
      // The old rows stay until the next ones are in, unless nobody can see them.
      if (!this.#stop) this.#drawn = null
      if (this.#drawn === null) {
        this.#body.replaceChildren()
        this.#makeRoom([])
        this.#say('Loading scores…')
      }
      this.#message.classList.toggle('soon', this.#drawn === null)
      this.#rows.classList.toggle('stale', this.#drawn !== null)
      this.#rows.setAttribute('aria-busy', 'true')
    }

    get #limit() {
      return Math.min(50, Math.max(1, parseInt(this.getAttribute('rows'), 10) || 10))
    }

    // A player with a name may have one more row, below the others.
    #makeRoom(shown) {
      const { player } = this.#scores
      const count = this.#limit + (player ? 1 : 0) - shown.length
      this.#spare.replaceChildren(...Array.from({ length: Math.max(0, count) }, (_, index) =>
        h('tr', { class: `spare ${player && index === count - 1 ? 'apart' : ''}` },
          ...['rank', 'name', 'value'].map((part) => h('td', { part }, '\u00a0')))
      ))
    }

    #open() {
      if (this.#stop) return
      this.#stop = this.#scores.watch(this.#id, { period: this.#period, limit: this.#limit }, (board) => this.#draw(board))
    }

    #close() {
      this.#stop?.()
      this.#stop = undefined
    }

    #say(...lines) {
      this.#message.replaceChildren(...lines.flatMap((line, index) => (index ? [h('br'), line] : [line])))
      this.#message.hidden = lines.length === 0
    }

    #draw({ rows, me, offline }) {
      const scores = this.#scores
      const { player } = scores
      const shown = rows.map((row) => ({ ...row, me: row.id === player?.id }))
      if (player && me && !shown.some((row) => row.me)) shown.push({ ...player, ...me, me: true, apart: shown.length > 0 })

      const uses = new Map() // not an object: a player may be called "constructor"
      const fold = ({ handle }) => handle.toLowerCase()
      for (const row of shown) uses.set(fold(row), (uses.get(fold(row)) ?? 0) + 1)

      const lines = shown.map(({ me, apart, ...row }) => ({
        me,
        apart,
        rank: rankText(row.rank),
        name: uses.get(fold(row)) > 1 ? `${row.handle} #${row.tag}` : row.handle,
        value: scores.format(this.#id, row.value)
      }))
      const best = scores.best(this.#id)
      const message = offline
        ? [NAPPING, ...(best === null ? [] : [`Your best: ${scores.format(this.#id, best)}`])]
        : shown.length === 0 ? ['No scores yet. Be the first!'] : []

      this.#rows.classList.remove('stale')
      this.#rows.removeAttribute('aria-busy')
      const drawn = JSON.stringify([lines, message, this.#limit, Boolean(player)])
      if (drawn === this.#drawn) return
      const first = this.#drawn === null
      this.#drawn = drawn
      const change = () => this.#replace(lines, message)
      if (first) change()
      else glide(this.#box, change)
    }

    // The old rows fade out over the new ones as those fade in.
    #replace(lines, message) {
      const old = h('div', { class: 'ghost', 'aria-hidden': 'true' },
        this.#message.cloneNode(true), h('table', {}, h('tfoot', {}, ...this.#body.children)))
      this.#body.replaceChildren(
        ...lines.map(({ me, apart, rank, name, value }) =>
          h('tr', { class: `${me ? 'me' : ''} ${apart ? 'apart' : ''}`, part: me ? 'row me' : 'row' },
            h('td', { part: 'rank' }, rank),
            h('td', { part: 'name' }, name, ...(me ? [' ', h('span', { class: 'you' }, 'you')] : [])),
            h('td', { part: 'value' }, value)
          )
        )
      )
      this.#makeRoom(lines)
      this.#message.classList.remove('soon')
      this.#say(...message)
      this.#rows.append(old)
      const leaving = fade(old, 1, 0)
      if (!leaving) return old.remove()
      leaving.onfinish = leaving.oncancel = () => old.remove()
      fade(this.#table)
      fade(this.#message)
    }
  }
