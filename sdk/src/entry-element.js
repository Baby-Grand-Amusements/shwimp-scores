import { attach, Element, fade, glide, h, NAPPING, rankText } from './dom.js'

const REASONS = {
  offline: NAPPING,
  slow_down: 'Saved on this device. It will be sent later.',
  below_min: 'This score stays on this device.',
  skipped: 'Kept on this device.',
  bad_value: ''
}

const PROBLEMS = {
  format: 'Use 2 to 16 letters from A to Z. Spaces, - and _ are fine, and up to 6 numbers.',
  refused: 'Try a different name.',
  slow_down: 'Wait a moment, then try again.',
  offline: NAPPING
}

const PRESSES = ['Enter', ' ']

// <score-entry game="…"> shows how the last run did, and asks for a handle when one is needed.
export const entryElement = (create) =>
  class extends Element {
    static observedAttributes = ['game']

    #scores
    #box
    #editing = false // the player asked to change their name
    #asking = false // "remove my scores" is waiting for an answer
    #saving = false
    #settled = false // it has been on screen for a moment, so changes should be smooth
    #undo = null // takes back "Someone else playing?" until they play or choose a name
    #note = '' // the last thing done here, shown until the next run

    #pressed = new Set()
    #released
    #acting = false // a button was pressed with a key that is still down

    #result = h('p', { part: 'message', role: 'status', 'aria-live': 'polite' })
    #input = h('input', {
      id: 'handle', part: 'input', type: 'text', maxlength: 16, autocomplete: 'off', autocapitalize: 'off',
      autocorrect: 'off', spellcheck: 'false', enterkeyhint: 'done', 'aria-describedby': 'rule problem'
    })
    #problem = h('p', { id: 'problem', part: 'message', role: 'status', 'aria-live': 'polite' })
    #save = h('button', { type: 'submit', class: 'main', part: 'button' }, 'Save')
    #others = h('div', { class: 'links' })
    #skip = this.#link('Skip', () => this.#leave())
    #someoneElse = this.#link('Someone else playing?', () => this.#newPlayer())
    #forget = this.#link('Remove my scores', () => this.#update({ asking: true }))
    #form = h('form', { part: 'form', hidden: true, novalidate: true, onsubmit: (event) => this.#submit(event) },
      h('label', { for: 'handle' }, 'Your name on the board'),
      h('div', { class: 'line' }, this.#input, this.#save),
      this.#problem,
      h('p', { id: 'rule', class: 'quiet small' }, "Everyone can see this. Don't use your full name."),
      this.#others,
      h('div', { class: 'links' }, this.#skip, this.#someoneElse, this.#forget)
    )
    #sure = h('div', { class: 'sure', role: 'group', 'aria-label': 'Remove my scores' },
      h('p', {}, 'Remove your name and all your scores, from every game?'),
      h('div', { class: 'line' },
        h('button', { type: 'button', class: 'main', part: 'button', onclick: this.#onceUp(() => this.#remove()) }, 'Remove'),
        this.#link('Keep them', () => this.#leave())
      )
    )
    #who = h('span', { class: 'quiet' })
    #known = h('div', { class: 'links' }, this.#who,
      this.#link('Change name', () => this.#edit()),
      this.#link('Someone else playing?', () => this.#newPlayer())
    )
    #onChange = () => {
      if (this.#scores.latest?.status === 'sending') {
        this.#note = ''
        this.#undo = null
      }
      this.#render()
    }

    #link(text, act) {
      return h('button', { type: 'button', class: 'link', part: 'link', onclick: this.#onceUp(act) }, text)
    }
    // Waits for the key that pressed a button. Taps go straight through, since phones only open
    // the keyboard while a tap is being handled.
    #onceUp(act) {
      return async () => {
        if (this.#acting) return
        if (this.#pressed.size > 0) {
          this.#acting = true
          await this.#keysUp()
          this.#acting = false
        }
        act()
      }
    }

    connectedCallback() {
      if (!this.#box) {
        this.#box = attach(this)
        this.#box.append(this.#result, this.#form, this.#sure, this.#known)
        // Only the keys that press buttons. macOS never reports some releases, such as Caps Lock going
        // on or a key let go while Command is down, and waiting for one would leave the form stuck.
        this.addEventListener('keydown', ({ key }) => PRESSES.includes(key) && this.#pressed.add(key))
        this.addEventListener('keyup', ({ key }) => {
          if (key === 'Meta') this.#pressed.clear()
          this.#pressed.delete(key)
          this.#letGo()
        })
        this.addEventListener('focusout', () => {
          this.#pressed.clear()
          this.#letGo()
        })
      }
      this.#connect()
    }

    disconnectedCallback() {
      this.#pressed.clear()
      this.#letGo()
      this.#scores?.removeEventListener('change', this.#onChange)
    }

    attributeChangedCallback() {
      if (this.#box && this.isConnected) this.#connect()
    }

    #connect() {
      this.#scores?.removeEventListener('change', this.#onChange)
      this.#scores = create({ game: this.getAttribute('game') })
      this.#scores.addEventListener('change', this.#onChange)
      this.#show()
      // Whatever changes before it is first seen, or along with it, needs no animation.
      this.#settled = false
      requestAnimationFrame(() => requestAnimationFrame(() => { this.#settled = true }))
    }

    #letGo() {
      if (this.#pressed.size === 0) this.#released?.()
    }
    // Hiding the form while Enter is still down would send its repeats and its release to the game.
    #keysUp() {
      return this.#pressed.size === 0 ? undefined : new Promise((resolve) => { this.#released = resolve })
    }

    #update({ editing = false, asking = false, note = '', undo = null } = {}) {
      this.#editing = editing
      this.#asking = asking
      this.#note = note
      this.#undo = undo
      this.#render('')
    }

    // The box changes size smoothly, and whatever is new in it fades in.
    #render(problem = this.#problem.textContent) {
      const parts = [this.#form, this.#sure, this.#known]
      const hidden = parts.map((part) => part.hidden)
      const said = this.#result.textContent
      const change = () => {
        if (this.#problem.textContent !== problem) this.#problem.textContent = problem
        this.#show()
      }
      if (!this.#settled) return change()
      glide(this.#box, change)
      parts.forEach((part, index) => hidden[index] && !part.hidden && fade(part))
      if (this.#result.textContent !== said && !this.#result.classList.contains('soon')) fade(this.#result)
    }

    // Everything is built once and then shown or hidden, so typing is never interrupted.
    #show() {
      const { latest, player, players } = this.#scores
      // While a newer run is on its way, an open form stays open.
      const wanted = latest?.status === 'needs-handle' || (latest?.status === 'sending' && !this.#form.hidden)
      const naming = !player && (wanted || this.#editing)
      const form = !this.#asking && (naming || this.#editing || this.#saving)

      const text = this.#note || this.#describe(latest)
      if (this.#result.textContent !== text) this.#result.textContent = text
      this.#result.classList.toggle('soon', !this.#note && latest?.status === 'sending')
      this.#form.hidden = !form
      this.#sure.hidden = !this.#asking
      this.#known.hidden = !player || form || this.#asking
      this.#who.textContent = player ? `Playing as ${player.handle}` : ''
      // Emptied rather than hidden: screen readers only announce changes to text that is already there.
      this.#box.classList.toggle('empty', !text && !form && !this.#asking && !player)

      this.#skip.textContent = player || this.#undo || latest?.status !== 'needs-handle' ? 'Cancel' : 'Skip'
      this.#someoneElse.hidden = this.#forget.hidden = !player
      const others = players.flatMap(({ handle, active }, index) => (handle && !active ? [{ handle, index }] : []))
      this.#others.hidden = others.length === 0
      const names = JSON.stringify(others)
      if (this.#others.dataset.names !== names) {
        this.#others.dataset.names = names
        this.#others.replaceChildren(
          h('span', { class: 'quiet' }, 'Or play as'),
          ...others.map(({ handle, index }) => this.#link(handle, () => this.#switch(index)))
        )
      }
    }

    #describe(latest) {
      switch (latest?.status) {
        case 'sending':
          return 'Sending your score…'
        case 'needs-handle':
          return 'Nice run! Want it on the board?'
        case 'posted':
          return this.#ranks(latest.boards)
        case 'local':
          return REASONS[latest.reason] ?? ''
        case 'refused':
          return 'This score stays on this device.'
        default:
          return ''
      }
    }

    #ranks(boards) {
      const all = Object.entries(boards ?? {})
      const best = all.some(([, { newBest }]) => newBest) ? ' New best!' : ''
      if (all.length === 1) return `You're #${rankText(all[0][1].today)} today.${best}`
      return all.map(([id, { today }]) => `${this.#scores.info(id)?.name ?? id}: #${rankText(today)} today.`).join(' ') + best
    }

    #edit() {
      this.#input.value = this.#scores.player?.handle ?? ''
      this.#update({ editing: true })
      this.#input.focus() // they just asked for it
      this.#input.select()
    }

    #newPlayer() {
      const undo = this.#scores.newPlayer()
      this.#input.value = ''
      this.#update({ editing: true, undo })
      this.#input.focus()
    }

    #switch(index) {
      this.#scores.switchPlayer(index)
      this.#update()
    }

    #leave() {
      if (this.#undo) this.#undo()
      else if (!this.#scores.player) this.#scores.skip()
      this.#update()
    }

    async #submit(event) {
      event.preventDefault()
      if (this.#saving) return
      this.#saving = true
      this.#save.setAttribute('aria-disabled', 'true')
      const { ok, reason } = await this.#scores.setHandle(this.#input.value)
      await this.#keysUp()
      this.#saving = false
      this.#save.removeAttribute('aria-disabled')
      if (ok) return this.#update()
      // Set again even if it is the same, so that it is read out again.
      glide(this.#box, () => { this.#problem.textContent = PROBLEMS[reason] })
      fade(this.#problem)
    }

    async #remove() {
      const { ok, detached } = await this.#scores.forgetMe()
      this.#input.value = ''
      this.#update({
        note: !ok
          ? "Scores are napping, so nothing was removed. Try again later."
          : detached
            ? 'This device is unlinked. The scores stay with the device that first used the name.'
            : 'Your scores are removed.'
      })
    }
  }
