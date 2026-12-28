// The scoring service with these settings. The deploy uploads it.
import { createWorker } from '@scorecade/cloudflare'
import config from './scores.config.js'

export default createWorker(config)
