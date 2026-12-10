/**
 * Lightweight session metadata extraction
 * Avoids full JSON.parse on every line — only parses lines needed for metadata
 * Uses node:fs/promises (not node:fs) to stay compatible with Vite browser bundles
 */
import { Effect } from 'effect'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import { getSessionsDir } from '../paths.js'
import { extractTitle, isMetaMessage, FileReadError } from '../utils.js'
import { filterSessionFiles, buildSessionMeta, sortSessionsByDate } from './crud-helpers.js'
import { createLogger } from '../logger.js'
import type { Message, SessionMeta } from '../types.js'

const log = createLogger('crud-streaming')

// Quick regex to extract "type" field without full JSON.parse
const TYPE_RE = /"type"\s*:\s*"([^"]+)"/
// Quick regex to extract "uuid" field without full JSON.parse (Issue #137 Phase 2
// duplicate-uuid detection — mirrors hasDuplicateUuids in crud.ts but stays
// regex-based here to match this scanner's avoid-JSON.parse-per-line design)
const UUID_RE = /"uuid"\s*:\s*"([^"]+)"/

/** Scan a JSONL file and extract session metadata with minimal parsing */
const scanSessionMeta = async (
  filePath: string,
  sessionId: string,
  projectName: string
): Promise<SessionMeta> => {
  const content = await fs.readFile(filePath, 'utf-8')
  const lines = content.split('\n')

  let userAssistantCount = 0
  let hasSummary = false
  let title: string | undefined
  let agentName: string | undefined
  let customTitle: string | undefined
  let firstTimestamp: string | undefined
  let lastTimestamp: string | undefined
  let hasDuplicateUuids = false
  const seenUuids = new Set<string>()

  for (const line of lines) {
    if (!line.trim()) continue

    // Fast type check without full parse
    const typeMatch = TYPE_RE.exec(line)
    if (!typeMatch) continue
    const type = typeMatch[1]

    if (!hasDuplicateUuids) {
      const uuidMatch = UUID_RE.exec(line)
      if (uuidMatch) {
        const uuid = uuidMatch[1]
        if (seenUuids.has(uuid)) hasDuplicateUuids = true
        else seenUuids.add(uuid)
      }
    }

    if (type === 'user' || type === 'assistant') {
      userAssistantCount++
      // Do NOT reset customTitle/agentName here — Claude Code appends
      // conversational turns after the rename metadata, so the latest
      // custom-title/agent-name record wins regardless of position
      // Extract timestamp with regex (avoid full parse)
      const tsMatch = line.match(/"timestamp"\s*:\s*"([^"]+)"/)
      if (tsMatch) {
        if (!firstTimestamp) firstTimestamp = tsMatch[1]
        lastTimestamp = tsMatch[1]
      }
      // Full parse only for first user message (need extractTitle).
      // Skip synthetic isMeta reminders (rename announcements)
      if (type === 'user' && title === undefined) {
        try {
          const msg = JSON.parse(line) as Message
          if (!isMetaMessage(msg)) title = extractTitle(msg.message)
        } catch {
          /* skip malformed */
        }
      }
    } else if (type === 'summary' && !hasSummary) {
      hasSummary = true
    } else if (type === 'custom-title') {
      try {
        const msg = JSON.parse(line) as { customTitle?: string }
        if (msg.customTitle) customTitle = msg.customTitle
      } catch {
        /* skip malformed */
      }
    } else if (type === 'agent-name') {
      try {
        const msg = JSON.parse(line) as { agentName?: string }
        if (msg.agentName) agentName = msg.agentName
      } catch {
        /* skip malformed */
      }
    }
  }

  return buildSessionMeta(sessionId, projectName, {
    title,
    agentName,
    customTitle,
    userAssistantCount,
    hasSummary,
    firstTimestamp,
    lastTimestamp,
    hasDuplicateUuids,
  })
}

/** List sessions with lightweight metadata extraction — avoids full JSON.parse per line */
export const listSessionsMeta = (projectName: string) =>
  Effect.gen(function* () {
    const projectPath = path.join(getSessionsDir(), projectName)
    const files = yield* Effect.tryPromise({
      try: () => fs.readdir(projectPath),
      catch: (error) => new FileReadError({ filePath: projectPath, cause: error }),
    })

    const sessions = yield* Effect.all(
      filterSessionFiles(files).map((file) =>
        Effect.tryPromise({
          try: () =>
            scanSessionMeta(path.join(projectPath, file), file.replace('.jsonl', ''), projectName),
          catch: (error) =>
            new FileReadError({
              filePath: path.join(projectPath, file),
              cause: error,
            }),
        }).pipe(
          Effect.catchAll((error) => {
            log.warn(`listSessionsMeta: skipping ${file}: ${error}`)
            return Effect.succeed(null)
          })
        )
      ),
      { concurrency: 10 }
    )

    return sortSessionsByDate(sessions.filter((s): s is NonNullable<typeof s> => s !== null))
  })
