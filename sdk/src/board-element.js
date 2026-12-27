import { attach, Element, h, NAPPING, rankText } from './dom.js'

const PERIODS = { today: 'Today', week: 'Week', all: 'All time' }

// <score-board game="…" board="…" period="today|week|all" rows="10">
export const boardElement = (create) =>
  class extends Element {
    static observedAttributes = ['game', 'board', 'period', 'rows']

    #box
    #title = h('div', { class: 'title', part: 'title', 'aria-hidden': 'true' })
    #caption = h('caption', { class: 'sr' })
    #body = h('tbody')
    #message = h('p', { class: 'quiet', part: 'message' })
    #tabs = Object.entries(PERIODS).map(([period, label]) =>
      h('button', { type: 'button', class: 'tab', part: 'tab', onclick: () => this.setAttribute('period', period) }, label)
    )
    #seen
    #stop

    connectedCallback() {
      if (!this.#box) {
        this.#box = attach(this)
        const heading = (text) => h('th', { scope: 'col' }, text)
        this.#box.append(
          h('div', { class: 'head' }, this.#title, h('div', { class: 'tabs', part: 'tabs', role: 'group', 'aria-label': 'Period' }, ...this.#tabs)),
          h('table', {}, this.#caption, h('thead', { class: 'sr' }, h('tr', {}, heading('Rank'), heading('Player'), heading('Score'))), this.#body),
          this.#message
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
      this.#body.replaceChildren()
      this.#say('Loading scores…')
    }

    #open() {
      if (this.#stop) return
      const limit = Math.min(50, Math.max(1, parseInt(this.getAttribute('rows'), 10) || 10))
      this.#stop = this.#scores.watch(this.#id, { period: this.#period, limit }, (board) => this.#draw(board))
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

      const uses = {}
      const fold = ({ handle }) => handle.toLowerCase()
      for (const row of shown) uses[fold(row)] = (uses[fold(row)] || 0) + 1

      this.#body.replaceChildren(
        ...shown.map((row) =>
          h('tr', { class: `${row.me ? 'me' : ''} ${row.apart ? 'apart' : ''}`, part: row.me ? 'row me' : 'row' },
            h('td', { part: 'rank' }, rankText(row.rank)),
            h('td', { part: 'name' }, uses[fold(row)] > 1 ? `${row.handle} #${row.tag}` : row.handle,
              ...(row.me ? [' ', h('span', { class: 'you' }, 'you')] : [])),
            h('td', { part: 'value' }, scores.format(this.#id, row.value))
          )
        )
      )

      const best = scores.best(this.#id)
      if (offline) this.#say(NAPPING, ...(best === null ? [] : [`Your best: ${scores.format(this.#id, best)}`]))
      else if (shown.length === 0) this.#say('No scores yet. Be the first!')
      else this.#say()
    }
  }
