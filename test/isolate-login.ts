/**
 * A local install's judge turns on from a saved `webability login` (DEV-2222):
 * resolveAuthToken() reads WEBABILITY_API_KEY / ABILYO_API_KEY, then the CLI
 * config file under the home directory. A developer who ran `webability login`
 * would otherwise get a different judge than CI. Import this FIRST in a suite
 * that asserts what a signed-out local install does: it points the config
 * lookup at an empty temp home and clears the env tokens.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = mkdtempSync(join(tmpdir(), 'webability-no-login-'))
process.env.HOME = home
process.env.USERPROFILE = home
process.env.XDG_CONFIG_HOME = join(home, '.config')
process.env.APPDATA = join(home, 'AppData', 'Roaming')
delete process.env.WEBABILITY_API_KEY
delete process.env.ABILYO_API_KEY
