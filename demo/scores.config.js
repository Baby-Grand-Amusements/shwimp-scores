// The live settings and the demo's own boards, for this computer only.
import demo from '../boards/demo.js'
import { forService } from '../boards/service.js'
import live from '../scores.config.js'

export default { ...live, games: { ...live.games, demo: forService(demo) } }
