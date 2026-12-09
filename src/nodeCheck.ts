/**
 * Side-effect import: the first import of every server entry, so an unsupported Node stops at
 * startup with one clear line instead of crashing later inside scan_html (DEV-2092).
 */
import { nodeVersionProblem } from './nodeGuard.js'

const problem = nodeVersionProblem()
if (problem) {
  console.error(problem)
  process.exit(1)
}
