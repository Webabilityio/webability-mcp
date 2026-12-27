/** `npm test` loads this into every test file. The files import it first too, so one run on its own is guarded. */
import { after } from 'node:test'

import { assertNoProductionCalls } from './noProduction.mts'
import './offline-dns.ts'

after(assertNoProductionCalls)
