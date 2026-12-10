import * as path from 'path'
import * as os from 'os'
import { runTests } from '@vscode/test-electron'

async function main() {
  // Unset ELECTRON_RUN_AS_NODE to ensure Electron runs as Electron, not Node
  delete process.env.ELECTRON_RUN_AS_NODE

  // Point core's getSessionsDir() at the shared, version-controlled fixture
  // directory so webview.test.ts's HTTP suite finds a deterministic session
  // regardless of CI or the local developer's real ~/.claude/projects state.
  process.env.CLAUDE_SESSIONS_DIR = path.resolve(__dirname, '../../../test-fixtures/sessions')

  const extensionDevelopmentPath = path.resolve(__dirname, '../../')
  const extensionTestsPath = path.resolve(__dirname, './suite/index')

  // Use unique temp path per run to avoid lock conflicts with running VSCode instances
  const userDataDir = path.join(os.tmpdir(), `vscode-test-sessions-${Date.now()}`)

  console.log('Extension path:', extensionDevelopmentPath)
  console.log('Tests path:', extensionTestsPath)
  console.log('User data dir:', userDataDir)

  try {
    const exitCode = await runTests({
      version: '1.85.0',
      extensionDevelopmentPath,
      extensionTestsPath,
      launchArgs: ['--disable-gpu', `--user-data-dir=${userDataDir}`],
    })
    console.log('Tests finished with exit code:', exitCode)
    process.exit(exitCode)
  } catch (err) {
    console.error('Failed to run tests:', err)
    process.exit(1)
  }
}

main()
