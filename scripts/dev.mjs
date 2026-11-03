import { spawn } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = dirname(dirname(fileURLToPath(import.meta.url)))
const appDir = join(root, 'apps', 'desktop')
const userData = join(root, '.userdata')

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE

const cli = join(appDir, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js')
const child = spawn(
  process.execPath,
  [cli, 'dev', '--', `--user-data-dir=${userData}`, '--no-sandbox'],
  { cwd: appDir, env, stdio: 'inherit' }
)
child.on('close', (code) => process.exit(code ?? 0))
