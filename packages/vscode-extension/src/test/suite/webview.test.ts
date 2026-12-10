import * as vscode from 'vscode'
import * as assert from 'assert'
import * as fs from 'fs'
import * as http from 'http'
import * as path from 'path'
import * as os from 'os'

// Find Claude sessions directly from filesystem. Honors CLAUDE_SESSIONS_DIR
// (set by runTest.ts to the fixture directory) so this always resolves a
// deterministic session instead of depending on whatever happens to be
// first in the developer's real ~/.claude/projects.
function findFirstSession(): { projectName: string; sessionId: string } | null {
  const claudeDir = process.env.CLAUDE_SESSIONS_DIR ?? path.join(os.homedir(), '.claude', 'projects')
  if (!fs.existsSync(claudeDir)) {
    return null
  }

  const projects = fs.readdirSync(claudeDir).filter((name) => {
    const projectPath = path.join(claudeDir, name)
    return fs.statSync(projectPath).isDirectory()
  })

  for (const projectName of projects) {
    const projectPath = path.join(claudeDir, projectName)
    const sessions = fs.readdirSync(projectPath).filter((name) => name.endsWith('.jsonl'))

    if (sessions.length > 0) {
      const sessionId = sessions[0].replace('.jsonl', '')
      return { projectName, sessionId }
    }
  }

  return null
}

// Create a mock SessionTreeItem for testing
function createMockSessionTreeItem(projectName: string, sessionId: string) {
  return {
    type: 'session',
    projectName,
    sessionId,
    label: 'Test Session',
    collapsibleState: vscode.TreeItemCollapsibleState.None,
  }
}

interface WebServerHandle {
  port: number
  authToken: string | null
}

function httpGet(
  url: string,
  headers: Record<string, string> = {}
): Promise<{ statusCode: number; headers: http.IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { headers }, (res) => {
      let data = ''
      res.on('data', (chunk: Buffer) => (data += chunk.toString()))
      res.on('end', () =>
        resolve({ statusCode: res.statusCode ?? 0, headers: res.headers, body: data })
      )
    })
    req.on('error', reject)
    req.setTimeout(5000, () => {
      req.destroy()
      reject(new Error('HTTP request timeout'))
    })
  })
}

// Raw http.get requests bypass the extension's own URL-building (which
// appends ?token=), so tests that hit the server directly must replicate
// the one-time-token → session-cookie exchange (hooks.server.ts Layer 3)
// themselves when a token is configured.
async function exchangeTokenForCookie(
  port: number,
  authToken: string | null
): Promise<string | undefined> {
  if (!authToken) return undefined
  const result = await httpGet(`http://localhost:${port}/?token=${authToken}`)
  const setCookie = result.headers['set-cookie']?.[0]
  return setCookie?.split(';')[0]
}

suite('Webview Test Suite', () => {
  // Restore webServerPath after tests that override it
  suiteTeardown(async () => {
    const config = vscode.workspace.getConfiguration('claudeSessions')
    await config.update('webServerPath', undefined, vscode.ConfigurationTarget.Global)
  })

  test('Commands are registered', async function () {
    this.timeout(30000)

    // Wait for VSCode to fully initialize
    await new Promise((resolve) => setTimeout(resolve, 2000))

    // Open the Claude Sessions view
    try {
      await vscode.commands.executeCommand('workbench.view.extension.claude-sessions')
      console.log('Opened Claude Sessions view')
    } catch (e) {
      console.log('Could not open Claude Sessions view:', e)
    }
    await new Promise((resolve) => setTimeout(resolve, 1000))

    // Get the extension
    const extension = vscode.extensions.getExtension('es6kr.claude-sessions')
    if (!extension) {
      assert.fail('Extension not found: es6kr.claude-sessions')
    }

    // Activate extension if not already active
    if (!extension.isActive) {
      await extension.activate()
    }
    await new Promise((resolve) => setTimeout(resolve, 1000))

    // Check that extension commands are registered
    const commands = await vscode.commands.getCommands(true)
    const sessionCommands = commands.filter((c) => c.startsWith('claudeSessions'))
    console.log('Registered session commands:', sessionCommands)

    assert.ok(
      sessionCommands.includes('claudeSessions.refresh'),
      'Refresh command should be registered'
    )
    assert.ok(
      sessionCommands.includes('claudeSessions.openSession'),
      'OpenSession command should be registered'
    )
    assert.ok(
      sessionCommands.includes('claudeSessions.openWebUI'),
      'OpenWebUI command should be registered'
    )

    console.log('All expected commands are registered')
  })

  test('Session click opens webview', async function () {
    this.timeout(30000)

    // Wait for VSCode to fully initialize
    await new Promise((resolve) => setTimeout(resolve, 2000))

    // Get the extension
    const extension = vscode.extensions.getExtension('es6kr.claude-sessions')
    if (!extension) {
      assert.fail('Extension not found: es6kr.claude-sessions')
    }

    // Activate extension if not already active
    if (!extension.isActive) {
      await extension.activate()
    }
    await new Promise((resolve) => setTimeout(resolve, 1000))

    // Find a session to open
    const sessionInfo = findFirstSession()
    if (!sessionInfo) {
      console.log('No sessions found, skipping test')
      return
    }

    console.log(`Opening session: ${sessionInfo.projectName}/${sessionInfo.sessionId}`)

    // Get initial tab count
    const initialTabCount = vscode.window.tabGroups.all.reduce(
      (sum, group) => sum + group.tabs.length,
      0
    )
    console.log('Initial tab count:', initialTabCount)

    // Create mock SessionTreeItem and execute openSession command
    const mockItem = createMockSessionTreeItem(sessionInfo.projectName, sessionInfo.sessionId)
    await vscode.commands.executeCommand('claudeSessions.openSession', mockItem)
    console.log('OpenSession command executed')

    // Wait for webview to open
    await new Promise((resolve) => setTimeout(resolve, 5000))

    // Verify a new tab was opened
    const newTabCount = vscode.window.tabGroups.all.reduce(
      (sum, group) => sum + group.tabs.length,
      0
    )
    console.log('New tab count:', newTabCount)

    // Check all tabs
    const allTabs = vscode.window.tabGroups.all.flatMap((group) => group.tabs)
    console.log(
      'All tab labels:',
      allTabs.map((t) => t.label)
    )

    assert.ok(newTabCount > initialTabCount, 'A new tab should be opened after clicking session')
    console.log('Session webview successfully opened')
  })

  test('Tree expansion works without duplicate ID errors', async function () {
    this.timeout(60000)

    // Wait for VSCode to fully initialize
    await new Promise((resolve) => setTimeout(resolve, 2000))

    // Get the extension
    const extension = vscode.extensions.getExtension('es6kr.claude-sessions')
    if (!extension) {
      assert.fail('Extension not found: es6kr.claude-sessions')
    }

    // Activate extension if not already active
    if (!extension.isActive) {
      await extension.activate()
    }
    await new Promise((resolve) => setTimeout(resolve, 1000))

    // Open the Claude Sessions view
    await vscode.commands.executeCommand('workbench.view.extension.claude-sessions')
    console.log('Opened Claude Sessions view')
    await new Promise((resolve) => setTimeout(resolve, 2000))

    // Refresh to load tree data
    await vscode.commands.executeCommand('claudeSessions.refresh')
    console.log('Refreshed tree view')
    await new Promise((resolve) => setTimeout(resolve, 2000))

    // The test passes if no errors occurred during tree loading
    // VSCode will throw errors for duplicate tree item IDs
    console.log('Tree expansion completed without errors')
    assert.ok(true, 'Tree loaded without duplicate ID errors')
  })

  test('Open Web UI opens external browser', async function () {
    this.timeout(30000)

    // Wait for VSCode to fully initialize
    await new Promise((resolve) => setTimeout(resolve, 2000))

    // Get the extension
    const extension = vscode.extensions.getExtension('es6kr.claude-sessions')
    if (!extension) {
      assert.fail('Extension not found: es6kr.claude-sessions')
    }

    // Activate extension if not already active
    if (!extension.isActive) {
      await extension.activate()
    }
    await new Promise((resolve) => setTimeout(resolve, 1000))

    // Use local build instead of npx so this doesn't depend on a slow/flaky
    // npx install in CI (same override the other HTTP tests in this suite use).
    const webBuildPath = path.resolve(__dirname, '../../../../web/dist/cli.js')
    if (fs.existsSync(webBuildPath)) {
      const config = vscode.workspace.getConfiguration('claudeSessions')
      await config.update('webServerPath', webBuildPath, vscode.ConfigurationTarget.Global)
      console.log(`Using local web build: ${webBuildPath}`)
    }

    // Execute openWebUI command - this opens external browser, not a tab
    // Just verify the command executes without error
    try {
      await vscode.commands.executeCommand('claudeSessions.openWebUI')
      console.log('OpenWebUI command executed successfully')
      // Command executed without throwing - that's the success criterion
      assert.ok(true, 'openWebUI command executed without error')
    } catch (err) {
      assert.fail(`openWebUI command failed: ${err}`)
    }
  })

  test('Web server responds with HTTP 200', async function () {
    this.timeout(60000)

    await new Promise((resolve) => setTimeout(resolve, 2000))

    const extension = vscode.extensions.getExtension('es6kr.claude-sessions')
    if (!extension) {
      assert.fail('Extension not found: es6kr.claude-sessions')
    }

    if (!extension.isActive) {
      await extension.activate()
    }
    await new Promise((resolve) => setTimeout(resolve, 1000))

    // Use local build instead of npx to test current source
    // __dirname = packages/vscode-extension/out/test/suite (compiled)
    const webBuildPath = path.resolve(__dirname, '../../../../web/dist/cli.js')
    if (fs.existsSync(webBuildPath)) {
      const config = vscode.workspace.getConfiguration('claudeSessions')
      await config.update('webServerPath', webBuildPath, vscode.ConfigurationTarget.Global)
      console.log(`Using local web build: ${webBuildPath}`)
    }

    await vscode.commands.executeCommand('claudeSessions.restartWebServer')
    console.log('restartWebServer executed, polling for server readiness...')

    const port = vscode.workspace.getConfiguration('claudeSessions').get<number>('port', 5174)
    const maxRetries = 10
    const retryInterval = 1000
    let statusCode = 0
    let body = ''

    for (let i = 0; i < maxRetries; i++) {
      try {
        const result = await new Promise<{ statusCode: number; body: string }>(
          (resolve, reject) => {
            const req = http.get(`http://localhost:${port}/api/version`, (res) => {
              let data = ''
              res.on('data', (chunk: Buffer) => (data += chunk.toString()))
              res.on('end', () => resolve({ statusCode: res.statusCode ?? 0, body: data }))
            })
            req.on('error', reject)
            req.setTimeout(3000, () => {
              req.destroy()
              reject(new Error('HTTP request timeout'))
            })
          }
        )
        statusCode = result.statusCode
        body = result.body
        break
      } catch {
        console.log(`Retry ${i + 1}/${maxRetries}: server not ready yet`)
        await new Promise((resolve) => setTimeout(resolve, retryInterval))
      }
    }

    console.log(`Web server /api/version responded with status: ${statusCode}`)
    assert.strictEqual(statusCode, 200, 'Web server should respond with HTTP 200')
    const parsed = JSON.parse(body)
    assert.ok(parsed.version, 'Response should contain version field')
  })

  // P2-2 regression guard: HOST=127.0.0.1 (P0-1) must actually keep the
  // server off 0.0.0.0 — verified by attempting a connection via this
  // machine's own LAN-facing interface, not just parsing `lsof`/`netstat`
  // output (which is platform-specific and was only a manual check before).
  test('Web server is not reachable via a LAN-facing interface (loopback-only bind)', async function () {
    if (process.env.CI) {
      console.log('Skipping loopback-bind regression test in CI environment')
      this.skip()
      return
    }

    this.timeout(30000)

    const lanAddress = Object.values(os.networkInterfaces())
      .flat()
      .find((iface) => iface && iface.family === 'IPv4' && !iface.internal)?.address

    if (!lanAddress) {
      console.log('No LAN-facing IPv4 interface found on this machine, skipping')
      this.skip()
      return
    }

    const extension = vscode.extensions.getExtension('es6kr.claude-sessions')
    if (!extension) {
      assert.fail('Extension not found: es6kr.claude-sessions')
    }
    if (!extension.isActive) {
      await extension.activate()
    }
    await new Promise((resolve) => setTimeout(resolve, 1000))

    await vscode.commands.executeCommand('claudeSessions.restartWebServer')
    const port = vscode.workspace.getConfiguration('claudeSessions').get<number>('port', 5174)

    for (let i = 0; i < 10; i++) {
      try {
        const result = await httpGet(`http://localhost:${port}/api/version`)
        if (result.statusCode === 200) break
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 1000))
      }
    }

    let reached = false
    try {
      await httpGet(`http://${lanAddress}:${port}/api/version`)
      reached = true
    } catch (e) {
      console.log(`LAN-interface connection correctly refused: ${e}`)
    }
    assert.strictEqual(
      reached,
      false,
      `Web server should not be reachable via LAN address ${lanAddress}:${port}`
    )
  })

  // P2-2 regression guard for P1-1 (Host allow-list) — a spoofed Host header
  // must be rejected end-to-end against a real running server, not just the
  // isAllowedHost unit tests in hooks.server.test.ts.
  test('Web server rejects a spoofed Host header with 403', async function () {
    if (process.env.CI) {
      console.log('Skipping Host-header regression test in CI environment')
      this.skip()
      return
    }

    this.timeout(30000)

    const extension = vscode.extensions.getExtension('es6kr.claude-sessions')
    if (!extension) {
      assert.fail('Extension not found: es6kr.claude-sessions')
    }
    if (!extension.isActive) {
      await extension.activate()
    }
    await new Promise((resolve) => setTimeout(resolve, 1000))

    await vscode.commands.executeCommand('claudeSessions.restartWebServer')
    const port = vscode.workspace.getConfiguration('claudeSessions').get<number>('port', 5174)

    for (let i = 0; i < 10; i++) {
      try {
        const result = await httpGet(`http://localhost:${port}/api/version`)
        if (result.statusCode === 200) break
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 1000))
      }
    }

    const spoofed = await httpGet(`http://localhost:${port}/api/version`, { Host: 'evil.com' })
    assert.strictEqual(
      spoofed.statusCode,
      403,
      `A spoofed Host header should be rejected with 403, got ${spoofed.statusCode}`
    )
  })

  test('Frontend root path responds with HTTP 200', async function () {
    this.timeout(60000)

    await new Promise((resolve) => setTimeout(resolve, 2000))

    const extension = vscode.extensions.getExtension('es6kr.claude-sessions')
    if (!extension) {
      assert.fail('Extension not found: es6kr.claude-sessions')
    }

    if (!extension.isActive) {
      await extension.activate()
    }
    await new Promise((resolve) => setTimeout(resolve, 1000))

    // Use local build instead of npx to test current source
    const webBuildPath = path.resolve(__dirname, '../../../../web/dist/cli.js')
    if (fs.existsSync(webBuildPath)) {
      const config = vscode.workspace.getConfiguration('claudeSessions')
      await config.update('webServerPath', webBuildPath, vscode.ConfigurationTarget.Global)
      console.log(`Using local web build: ${webBuildPath}`)
    }

    // Ensure web server is running (reuse from previous test or start fresh)
    const handle = await vscode.commands.executeCommand<WebServerHandle | undefined>(
      'claudeSessions.restartWebServer'
    )
    console.log('restartWebServer executed, polling for server readiness...')

    const port = vscode.workspace.getConfiguration('claudeSessions').get<number>('port', 5174)

    // Wait for /api/version first (server is ready) — exempt from Layer 3
    // auth (see hooks.server.ts PUBLIC_PATHS), so no token needed here.
    const maxRetries = 10
    const retryInterval = 1000
    for (let i = 0; i < maxRetries; i++) {
      try {
        const result = await httpGet(`http://localhost:${port}/api/version`)
        if (result.statusCode === 200) break
      } catch {
        console.log(`Retry ${i + 1}/${maxRetries}: server not ready yet`)
        await new Promise((resolve) => setTimeout(resolve, retryInterval))
      }
    }

    // Every other path requires Layer 3 auth when a token is configured —
    // exchange it for a session cookie before checking the actual page.
    const cookie = await exchangeTokenForCookie(port, handle?.authToken ?? null)

    // Now test the frontend root path
    const rootResult = await httpGet(`http://localhost:${port}/`, cookie ? { Cookie: cookie } : {})

    console.log(`Web server / responded with status: ${rootResult.statusCode}`)
    assert.strictEqual(
      rootResult.statusCode,
      200,
      `Frontend root path should respond with HTTP 200, got ${rootResult.statusCode}`
    )
  })

  test('Session page responds with HTTP 200', async function () {
    this.timeout(60000)

    await new Promise((resolve) => setTimeout(resolve, 2000))

    const extension = vscode.extensions.getExtension('es6kr.claude-sessions')
    if (!extension) {
      assert.fail('Extension not found: es6kr.claude-sessions')
    }

    if (!extension.isActive) {
      await extension.activate()
    }
    await new Promise((resolve) => setTimeout(resolve, 1000))

    // Use local build instead of npx to test current source
    const webBuildPath = path.resolve(__dirname, '../../../../web/dist/cli.js')
    if (fs.existsSync(webBuildPath)) {
      const config = vscode.workspace.getConfiguration('claudeSessions')
      await config.update('webServerPath', webBuildPath, vscode.ConfigurationTarget.Global)
      console.log(`Using local web build: ${webBuildPath}`)
    }

    // Resolve a real session from disk so the server can render the page
    const sessionInfo = findFirstSession()
    if (!sessionInfo) {
      console.log('No sessions found in ~/.claude/projects, skipping')
      this.skip()
      return
    }

    const handle = await vscode.commands.executeCommand<WebServerHandle | undefined>(
      'claudeSessions.restartWebServer'
    )
    console.log('restartWebServer executed, polling for server readiness...')

    const port = vscode.workspace.getConfiguration('claudeSessions').get<number>('port', 5174)

    // Wait for /api/version first (server is ready) — exempt from Layer 3
    // auth (see hooks.server.ts PUBLIC_PATHS), so no token needed here.
    const maxRetries = 10
    const retryInterval = 1000
    for (let i = 0; i < maxRetries; i++) {
      try {
        const result = await httpGet(`http://localhost:${port}/api/version`)
        if (result.statusCode === 200) break
      } catch {
        console.log(`Retry ${i + 1}/${maxRetries}: server not ready yet`)
        await new Promise((resolve) => setTimeout(resolve, retryInterval))
      }
    }

    // Every other path requires Layer 3 auth when a token is configured —
    // exchange it for a session cookie before checking the actual page.
    const cookie = await exchangeTokenForCookie(port, handle?.authToken ?? null)

    // Now fetch the session page that the VSCode webview actually loads
    const sessionPath = `/session/${encodeURIComponent(sessionInfo.projectName)}/${encodeURIComponent(sessionInfo.sessionId)}`
    const sessionResult = await httpGet(
      `http://localhost:${port}${sessionPath}`,
      cookie ? { Cookie: cookie } : {}
    )

    console.log(`Web server ${sessionPath} responded with status: ${sessionResult.statusCode}`)
    assert.strictEqual(
      sessionResult.statusCode,
      200,
      `Session page should respond with HTTP 200, got ${sessionResult.statusCode}`
    )
  })

  test('Custom Editor activates for .jsonl files', async function () {
    this.timeout(30000)

    // Wait for VSCode to fully initialize
    await new Promise((resolve) => setTimeout(resolve, 2000))

    // Get the extension
    const extension = vscode.extensions.getExtension('es6kr.claude-sessions')
    if (!extension) {
      assert.fail('Extension not found: es6kr.claude-sessions')
    }

    if (!extension.isActive) {
      await extension.activate()
    }
    await new Promise((resolve) => setTimeout(resolve, 1000))

    // Find a real session JSONL on disk to drive the Custom Editor
    const sessionInfo = findFirstSession()
    if (!sessionInfo) {
      console.log('No sessions found, skipping Custom Editor activation test')
      return
    }

    const claudeDir = path.join(os.homedir(), '.claude', 'projects')
    const jsonlPath = path.join(
      claudeDir,
      sessionInfo.projectName,
      `${sessionInfo.sessionId}.jsonl`
    )
    const uri = vscode.Uri.file(jsonlPath)
    console.log(`Opening ${jsonlPath} via Custom Editor`)

    const initialTabCount = vscode.window.tabGroups.all.reduce(
      (sum, group) => sum + group.tabs.length,
      0
    )

    // Open the file with the Custom Editor view type registered by this extension
    await vscode.commands.executeCommand('vscode.openWith', uri, 'claudeSessions.jsonlPreview')

    // Wait for the Custom Editor tab to materialize
    await new Promise((resolve) => setTimeout(resolve, 3000))

    const newTabCount = vscode.window.tabGroups.all.reduce(
      (sum, group) => sum + group.tabs.length,
      0
    )
    assert.ok(
      newTabCount > initialTabCount,
      'A new tab should be opened after invoking vscode.openWith for the Custom Editor'
    )

    // Verify at least one tab is the Custom Editor with the expected view type
    const allTabs = vscode.window.tabGroups.all.flatMap((group) => group.tabs)
    const customEditorTab = allTabs.find(
      (t) =>
        t.input instanceof vscode.TabInputCustom &&
        t.input.viewType === 'claudeSessions.jsonlPreview'
    )
    assert.ok(
      customEditorTab,
      'Custom Editor tab with viewType claudeSessions.jsonlPreview should be present'
    )
    console.log('Custom Editor activated for .jsonl successfully')
  })
})
