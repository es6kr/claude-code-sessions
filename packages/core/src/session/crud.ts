/**
 * Session CRUD operations
 */
import { Effect, pipe, Array as A, Option as O } from 'effect'
import * as fs from 'node:fs/promises'
import * as path from 'node:path'
import * as crypto from 'node:crypto'
import { getSessionsDir } from '../paths.js'
import {
  extractTitle,
  fileExists,
  isContinuationSummary,
  isMetaMessage,
  cleanupSplitFirstMessage,
  parseJsonlLines,
  readJsonlFile,
} from '../utils.js'
import { validateChain, autoRepairChain } from './validation.js'
import { findLinkedAgents } from '../agents.js'
import { deleteLinkedTodos } from '../todos.js'
import type {
  Message,
  DeleteSessionResult,
  RenameSessionResult,
  SplitSessionResult,
  MoveSessionResult,
} from '../types.js'

// Update summary message in session
export const updateSessionSummary = (projectName: string, sessionId: string, newSummary: string) =>
  Effect.gen(function* () {
    const filePath = path.join(getSessionsDir(), projectName, `${sessionId}.jsonl`)
    const messages = yield* readJsonlFile<Record<string, unknown>>(filePath, { strict: true })

    // Find existing summary message
    const summaryIdx = messages.findIndex((m) => m.type === 'summary')

    if (summaryIdx >= 0) {
      // Update existing summary
      messages[summaryIdx] = { ...messages[summaryIdx], summary: newSummary }
    } else {
      // Add new summary at the beginning. Anchor leafUuid on the first real
      // user prompt — synthetic isMeta reminders (rename announcements) have
      // no meaningful uuid to reference.
      const firstUserMsg = messages.find((m) => m.type === 'user' && !isMetaMessage(m))
      const summaryMsg = {
        type: 'summary',
        summary: newSummary,
        leafUuid: (firstUserMsg as Message | undefined)?.uuid ?? null,
      }
      messages.unshift(summaryMsg)
    }

    const newContent = messages.map((m) => JSON.stringify(m)).join('\n') + '\n'
    yield* Effect.tryPromise(() => fs.writeFile(filePath, newContent, 'utf-8'))

    return { success: true }
  })

import { createLogger } from '../logger.js'
import { filterSessionFiles, buildSessionMeta, sortSessionsByDate } from './crud-helpers.js'

const log = createLogger('crud')

/** Read full session file and extract metadata */
const readSessionMeta = (projectPath: string, file: string, projectName: string) =>
  Effect.gen(function* () {
    const filePath = path.join(projectPath, file)
    const messages = yield* readJsonlFile<Message>(filePath)
    const sessionId = file.replace('.jsonl', '')

    const userAssistantMessages = messages.filter(
      (m) => m.type === 'user' || m.type === 'assistant'
    )
    const hasSummary = messages.some((m) => m.type === 'summary')

    // Fallback title = first real user prompt. Skip synthetic isMeta reminders
    // (e.g., '<system-reminder>The user named this session "X"...') that Claude
    // Code injects when a session is renamed — those are not user prompts.
    const title = pipe(
      messages,
      A.findFirst((m) => m.type === 'user' && !isMetaMessage(m)),
      O.map((m) => extractTitle(m.message)),
      O.getOrUndefined
    )

    // Scan backward for the latest custom-title / agent-name records. Keep
    // scanning past conversational turns — Claude Code appends user/assistant
    // messages (and file-history-snapshot) after the rename metadata, so
    // stopping at the first user/assistant would miss the record entirely.
    let customTitle: string | undefined
    let agentName: string | undefined
    for (let i = messages.length - 1; i >= 0; i--) {
      if (customTitle !== undefined && agentName !== undefined) break
      const m = messages[i]
      if (customTitle === undefined && m.type === 'custom-title') {
        customTitle = (m as { customTitle?: string }).customTitle ?? undefined
      } else if (agentName === undefined && m.type === 'agent-name') {
        agentName = (m as { agentName?: string }).agentName ?? undefined
      }
    }

    return buildSessionMeta(sessionId, projectName, {
      title,
      agentName,
      customTitle,
      userAssistantCount: userAssistantMessages.length,
      hasSummary,
      firstTimestamp: userAssistantMessages[0]?.timestamp,
      lastTimestamp: userAssistantMessages.at(-1)?.timestamp,
    })
  })

// List sessions in a project
export const listSessions = (projectName: string) =>
  Effect.gen(function* () {
    const projectPath = path.join(getSessionsDir(), projectName)
    const files = yield* Effect.tryPromise(() => fs.readdir(projectPath))
    const sessionFiles = filterSessionFiles(files)

    const sessions = yield* Effect.all(
      sessionFiles.map((file) =>
        readSessionMeta(projectPath, file, projectName).pipe(
          Effect.catchAll((error) => {
            log.warn(`listSessions: skipping ${file}: ${error}`)
            return Effect.succeed(null)
          })
        )
      ),
      { concurrency: 10 }
    )

    return sortSessionsByDate(sessions.filter((s): s is NonNullable<typeof s> => s !== null))
  })

// Deduplicate messages by `uuid`, keeping the last occurrence. Messages without
// a `uuid` (summary, file-history-snapshot, custom-title, agent-name) pass through
// unchanged. Resolves Issue #137 Phase 3 — JSONL files with duplicated uuid records
// (Syncthing conflicts, repeated history appends, cross-session edits) inflate the
// rendered DOM and token-usage metrics; we keep only the latest record per uuid.
export const dedupeMessagesByUuid = <T extends { uuid?: string }>(messages: T[]): T[] => {
  const lastIndexByUuid = new Map<string, number>()
  messages.forEach((m, i) => {
    if (m.uuid) lastIndexByUuid.set(m.uuid, i)
  })
  return messages.filter((m, i) => !m.uuid || lastIndexByUuid.get(m.uuid) === i)
}

// Read session messages (deduplicates duplicate uuids — see dedupeMessagesByUuid)
export const readSession = (projectName: string, sessionId: string) =>
  Effect.gen(function* () {
    const filePath = path.join(getSessionsDir(), projectName, `${sessionId}.jsonl`)
    const messages = yield* readJsonlFile<Message>(filePath)
    return dedupeMessagesByUuid(messages)
  })

import { deleteMessageWithChainRepair } from './validation.js'

// Delete a message from session and repair parentUuid chain
// Optional targetType parameter to specify which type to delete when uuid/messageId collision exists
export const deleteMessage = (
  projectName: string,
  sessionId: string,
  messageUuid: string,
  targetType?: 'file-history-snapshot' | 'summary'
) =>
  Effect.gen(function* () {
    const filePath = path.join(getSessionsDir(), projectName, `${sessionId}.jsonl`)
    const messages = yield* readJsonlFile<Record<string, unknown>>(filePath, { strict: true })

    // Use the pure function for chain repair
    const result = deleteMessageWithChainRepair(messages, messageUuid, targetType)

    if (!result.deleted) {
      return { success: false, error: 'Message not found' }
    }

    const newContent = messages.map((m) => JSON.stringify(m)).join('\n') + '\n'
    yield* Effect.tryPromise(() => fs.writeFile(filePath, newContent, 'utf-8'))

    return { success: true, deletedMessage: result.deleted }
  })

// Restore a deleted message at a specific index
export const restoreMessage = (
  projectName: string,
  sessionId: string,
  message: Record<string, unknown>,
  index: number
) =>
  Effect.gen(function* () {
    const filePath = path.join(getSessionsDir(), projectName, `${sessionId}.jsonl`)
    const messages = yield* readJsonlFile<Record<string, unknown>>(filePath, { strict: true })

    const msgUuid = message.uuid ?? message.messageId
    if (!msgUuid) {
      return { success: false, error: 'Message has no uuid or messageId' }
    }

    // Find the message that currently has parentUuid pointing to restored message's parent
    // and update it to point to the restored message instead
    const restoredParentUuid = message.parentUuid as string | undefined
    for (const msg of messages) {
      if (msg.parentUuid === restoredParentUuid) {
        // This message was previously pointing to the deleted message's parent
        // Now it should point to the restored message
        msg.parentUuid = msgUuid
        break // Only one message should be affected
      }
    }

    // Insert message at the specified index (or at end if index is out of bounds)
    const insertIndex = Math.min(index, messages.length)
    messages.splice(insertIndex, 0, message)

    const newContent = messages.map((m) => JSON.stringify(m)).join('\n') + '\n'
    yield* Effect.tryPromise(() => fs.writeFile(filePath, newContent, 'utf-8'))

    return { success: true }
  })

// Editable JSONL message types — others (summary, file-history-snapshot, etc.) are rejected
const EDITABLE_MESSAGE_TYPES = new Set(['user', 'human', 'assistant'])

// Update message content by UUID — type-aware (#123 Scope (b)):
// 1. first `text` block exists -> replace its text (legacy behavior)
// 2. else first `tool_result` block -> replace its `content`, preserving
//    tool_use_id / is_error (pairing invariant stays intact)
// 3. else first `thinking` block -> replace its `thinking`, preserving
//    signature and any unknown fields via spread
// 4. else, if no tool_use block is present, append a new text block
//    (legacy fallback)
// 5. else (only a tool_use block, no editable target) -> reject. Mirrors
//    the UI's getCapabilities tool_use exclusion (pairing invariant) —
//    without this, a direct API PATCH could edit a tool_use-only message
//    that the UI never exposes an edit affordance for.
// Non-target blocks are always copied untouched. Reject non-editable message
// types up front.
export const updateMessageContent = (
  projectName: string,
  sessionId: string,
  messageUuid: string,
  newText: string
) =>
  Effect.gen(function* () {
    const filePath = path.join(getSessionsDir(), projectName, `${sessionId}.jsonl`)
    const messages = yield* readJsonlFile<Record<string, unknown>>(filePath, { strict: true })

    const idx = messages.findIndex((m) => m.uuid === messageUuid)
    if (idx === -1) {
      return { success: false, error: 'Message not found' }
    }

    const msg = messages[idx]
    const msgType = typeof msg.type === 'string' ? msg.type : ''
    if (!EDITABLE_MESSAGE_TYPES.has(msgType)) {
      return {
        success: false,
        error: `Message type '${msgType}' is not editable`,
      }
    }

    const payload = (msg.message as Record<string, unknown>) ?? {}
    const rawContent = payload.content
    const blocks: Array<Record<string, unknown>> = Array.isArray(rawContent)
      ? (rawContent as Array<Record<string, unknown>>).map((b) => ({ ...b }))
      : []

    const textIdx = blocks.findIndex((b) => b.type === 'text')
    const toolResultIdx = blocks.findIndex((b) => b.type === 'tool_result')
    const thinkingIdx = blocks.findIndex((b) => b.type === 'thinking')
    if (textIdx !== -1) {
      blocks[textIdx] = { ...blocks[textIdx], type: 'text', text: newText }
    } else if (toolResultIdx !== -1) {
      blocks[toolResultIdx] = { ...blocks[toolResultIdx], content: newText }
    } else if (thinkingIdx !== -1) {
      blocks[thinkingIdx] = { ...blocks[thinkingIdx], thinking: newText }
    } else if (blocks.some((b) => b.type === 'tool_use')) {
      return {
        success: false,
        error: 'Message contains only a tool_use block, which is not editable',
      }
    } else {
      blocks.push({ type: 'text', text: newText })
    }

    messages[idx] = {
      ...msg,
      message: { ...payload, content: blocks },
    }

    const newContent = messages.map((m) => JSON.stringify(m)).join('\n') + '\n'
    yield* Effect.tryPromise(() => fs.writeFile(filePath, newContent, 'utf-8'))

    return { success: true }
  })

// Stringify a tool_result block's `content` field for the Convert affordance.
// `content` can be a plain string or a content-block array (per Anthropic's
// API shape) — only `text`-type sub-blocks are concatenated, matching how
// the web UI already renders a tool_result's displayable text.
const toolResultContentToString = (content: unknown): string => {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((item) => {
        if (item && typeof item === 'object' && (item as Record<string, unknown>).type === 'text') {
          return ((item as Record<string, unknown>).text as string | undefined) ?? ''
        }
        return ''
      })
      .join('')
  }
  return ''
}

// Convert a message's first content block to a plain `text` block (#123
// Scope (b) "Convert" affordance). Not bidirectional — no `text` ->
// `tool_result`/`thinking` target shape exists.
// Re-derives the same gate as getCapabilities (packages/web/src/lib/utils/message.ts)
// server-side rather than trusting the client:
// - message type must be editable (user/human/assistant)
// - the first content block must be `tool_result` or `thinking`
// - no sibling `tool_use` block anywhere in the message (pairing invariant —
//   a `tool_result` paired with a `tool_use` in an *earlier* message is still
//   convertible, since the pairing reference lives only on the tool_result
//   side and deleteMessage already has no cross-message cleanup either)
export const convertMessageContent = (
  projectName: string,
  sessionId: string,
  messageUuid: string
) =>
  Effect.gen(function* () {
    const filePath = path.join(getSessionsDir(), projectName, `${sessionId}.jsonl`)
    const messages = yield* readJsonlFile<Record<string, unknown>>(filePath, { strict: true })

    const idx = messages.findIndex((m) => m.uuid === messageUuid)
    if (idx === -1) {
      return { success: false, error: 'Message not found' }
    }

    const msg = messages[idx]
    const msgType = typeof msg.type === 'string' ? msg.type : ''
    if (!EDITABLE_MESSAGE_TYPES.has(msgType)) {
      return {
        success: false,
        error: `Message type '${msgType}' is not editable`,
      }
    }

    const payload = (msg.message as Record<string, unknown>) ?? {}
    const rawContent = payload.content
    const blocks: Array<Record<string, unknown>> = Array.isArray(rawContent)
      ? (rawContent as Array<Record<string, unknown>>).map((b) => ({ ...b }))
      : []

    const hasToolUse = blocks.some((b) => b.type === 'tool_use')
    if (hasToolUse) {
      return {
        success: false,
        error: 'Message contains a tool_use block, which blocks conversion (pairing invariant)',
      }
    }

    const primary = blocks[0]
    if (primary?.type === 'tool_result') {
      blocks[0] = { type: 'text', text: toolResultContentToString(primary.content) }
    } else if (primary?.type === 'thinking') {
      blocks[0] = { type: 'text', text: (primary.thinking as string | undefined) ?? '' }
    } else {
      return {
        success: false,
        error: `Content type '${String(primary?.type ?? 'unknown')}' is not convertible`,
      }
    }

    messages[idx] = {
      ...msg,
      message: { ...payload, content: blocks },
    }

    const newContent = messages.map((m) => JSON.stringify(m)).join('\n') + '\n'
    yield* Effect.tryPromise(() => fs.writeFile(filePath, newContent, 'utf-8'))

    return { success: true }
  })

// Delete a session and its linked agent/todo files
export const deleteSession = (projectName: string, sessionId: string) =>
  Effect.gen(function* () {
    const sessionsDir = getSessionsDir()
    const projectPath = path.join(sessionsDir, projectName)
    const filePath = path.join(projectPath, `${sessionId}.jsonl`)

    // Find linked agents first (before any deletion)
    const linkedAgents = yield* findLinkedAgents(projectName, sessionId)

    // Check file size - if empty (0 bytes), just delete without backup
    const stat = yield* Effect.tryPromise(() => fs.stat(filePath))
    if (stat.size === 0) {
      yield* Effect.tryPromise(() => fs.unlink(filePath))
      // Still delete linked agents and todos for empty sessions
      const agentBackupDir = path.join(projectPath, '.bak')
      yield* Effect.tryPromise(() => fs.mkdir(agentBackupDir, { recursive: true }))
      for (const agentId of linkedAgents) {
        const agentPath = path.join(projectPath, `${agentId}.jsonl`)
        const agentBackupPath = path.join(agentBackupDir, `${agentId}.jsonl`)
        yield* Effect.tryPromise(() => fs.rename(agentPath, agentBackupPath).catch(() => {}))
      }
      yield* deleteLinkedTodos(sessionId, linkedAgents)
      return { success: true, deletedAgents: linkedAgents.length } satisfies DeleteSessionResult
    }

    // Create backup directory
    const backupDir = path.join(sessionsDir, '.bak')
    yield* Effect.tryPromise(() => fs.mkdir(backupDir, { recursive: true }))

    // Delete linked agent files (move to .bak in project folder)
    const agentBackupDir = path.join(projectPath, '.bak')
    yield* Effect.tryPromise(() => fs.mkdir(agentBackupDir, { recursive: true }))
    for (const agentId of linkedAgents) {
      const agentPath = path.join(projectPath, `${agentId}.jsonl`)
      const agentBackupPath = path.join(agentBackupDir, `${agentId}.jsonl`)
      yield* Effect.tryPromise(() => fs.rename(agentPath, agentBackupPath).catch(() => {}))
    }

    // Delete linked todo files
    const todosResult = yield* deleteLinkedTodos(sessionId, linkedAgents)

    // Move session to backup (format: project_name_session_id.jsonl)
    const backupPath = path.join(backupDir, `${projectName}_${sessionId}.jsonl`)
    yield* Effect.tryPromise(() => fs.rename(filePath, backupPath))

    return {
      success: true,
      backupPath,
      deletedAgents: linkedAgents.length,
      deletedTodos: todosResult.deletedCount,
    } satisfies DeleteSessionResult
  })

// Rename session by updating custom-title and first summary
// custom-title is stored in this session file
// summary is stored in OTHER session files (where leafUuid points to this session's messages)
export const renameSession = (projectName: string, sessionId: string, newTitle: string) =>
  Effect.gen(function* () {
    const projectPath = path.join(getSessionsDir(), projectName)
    const filePath = path.join(projectPath, `${sessionId}.jsonl`)
    const content = yield* Effect.tryPromise(() => fs.readFile(filePath, 'utf-8'))
    const lines = content.trim().split('\n').filter(Boolean)

    if (lines.length === 0) {
      return { success: false, error: 'Empty session' } satisfies RenameSessionResult
    }

    const messages = parseJsonlLines<Record<string, unknown>>(lines, filePath, { strict: true })

    // Remove all existing custom-title and agent-name records
    const filtered = messages.filter((m) => m.type !== 'custom-title' && m.type !== 'agent-name')

    // If new title is non-empty, append both record types at end
    if (newTitle) {
      filtered.push(
        { type: 'custom-title', customTitle: newTitle, sessionId },
        { type: 'agent-name', agentName: newTitle, sessionId }
      )
    }

    const newContent = filtered.map((m) => JSON.stringify(m)).join('\n') + '\n'
    yield* Effect.tryPromise(() => fs.writeFile(filePath, newContent, 'utf-8'))

    return { success: true } satisfies RenameSessionResult
  })

// Move session from one project to another
export const moveSession = (
  sourceProject: string,
  sessionId: string,
  targetProject: string
): Effect.Effect<MoveSessionResult, Error> =>
  Effect.gen(function* () {
    const sessionsDir = getSessionsDir()
    const sourcePath = path.join(sessionsDir, sourceProject)
    const targetPath = path.join(sessionsDir, targetProject)

    const sourceFile = path.join(sourcePath, `${sessionId}.jsonl`)
    const targetFile = path.join(targetPath, `${sessionId}.jsonl`)

    // Check source file exists
    const sourceExists = yield* Effect.tryPromise(() => fileExists(sourceFile))

    if (!sourceExists) {
      return { success: false, error: 'Source session not found' }
    }

    // Check target file does not exist
    const targetExists = yield* Effect.tryPromise(() => fileExists(targetFile))

    if (targetExists) {
      return { success: false, error: 'Session already exists in target project' }
    }

    // Create target directory if needed
    yield* Effect.tryPromise(() => fs.mkdir(targetPath, { recursive: true }))

    // Find linked agents before moving
    const linkedAgents = yield* findLinkedAgents(sourceProject, sessionId)

    // Move session file
    yield* Effect.tryPromise(() => fs.rename(sourceFile, targetFile))

    // Move linked agent files
    for (const agentId of linkedAgents) {
      const sourceAgentFile = path.join(sourcePath, `${agentId}.jsonl`)
      const targetAgentFile = path.join(targetPath, `${agentId}.jsonl`)

      const agentExists = yield* Effect.tryPromise(() => fileExists(sourceAgentFile))

      if (agentExists) {
        yield* Effect.tryPromise(() => fs.rename(sourceAgentFile, targetAgentFile))
      }
    }

    return { success: true }
  })

// Split session at a specific message
// Original session keeps the ID and contains messages FROM splitAtMessageUuid onwards (newer messages)
// New session gets a new ID and contains messages BEFORE splitAtMessageUuid (older messages)
export const splitSession = (projectName: string, sessionId: string, splitAtMessageUuid: string) =>
  Effect.gen(function* () {
    const projectPath = path.join(getSessionsDir(), projectName)
    const filePath = path.join(projectPath, `${sessionId}.jsonl`)

    // Parse all messages preserving their full structure
    const allMessages = yield* readJsonlFile<Message>(filePath, { strict: true })

    // Find the split point
    const splitIndex = allMessages.findIndex((m) => m.uuid === splitAtMessageUuid)
    if (splitIndex === -1) {
      return { success: false, error: 'Message not found' } satisfies SplitSessionResult
    }

    if (splitIndex === 0) {
      return { success: false, error: 'Cannot split at first message' } satisfies SplitSessionResult
    }

    // Generate new session ID for the OLD messages (before split point)
    const newSessionId = crypto.randomUUID()

    // Check if the split message is a continuation summary
    const splitMessage = allMessages[splitIndex]
    const shouldDuplicate = isContinuationSummary(splitMessage)

    // Split messages:
    // - keptMessages: from splitIndex onwards (stays in original session with original ID) - NEW messages
    // - movedMessages: before splitIndex (goes to new session with new ID) - OLD messages
    let keptMessages = allMessages.slice(splitIndex)
    let movedMessages: Message[]

    if (shouldDuplicate) {
      // Create a copy of the continuation message with new UUID for the new (old messages) session
      const duplicatedMessage: Message = {
        ...splitMessage,
        uuid: crypto.randomUUID(),
        sessionId: newSessionId,
      }
      movedMessages = [...allMessages.slice(0, splitIndex), duplicatedMessage]
    } else {
      movedMessages = allMessages.slice(0, splitIndex)
    }

    // Update kept messages: fix first message's parentUuid
    keptMessages = keptMessages.map((msg, index) => {
      let updated: Message = { ...msg }
      if (index === 0) {
        // First message of kept session should have no parent
        updated.parentUuid = null
        // Clean up first message content if it's a tool_result rejection
        updated = cleanupSplitFirstMessage(updated)
      }
      return updated
    })

    // Update moved messages with new sessionId
    const updatedMovedMessages: Message[] = movedMessages.map((msg) => ({
      ...msg,
      sessionId: newSessionId,
    }))

    // Write kept messages (newer) to original file (keeps original ID)
    const keptContent = keptMessages.map((m) => JSON.stringify(m)).join('\n') + '\n'
    yield* Effect.tryPromise(() => fs.writeFile(filePath, keptContent, 'utf-8'))

    // Write moved messages (older) to new session file
    const newFilePath = path.join(projectPath, `${newSessionId}.jsonl`)
    const newContent = updatedMovedMessages.map((m) => JSON.stringify(m)).join('\n') + '\n'
    yield* Effect.tryPromise(() => fs.writeFile(newFilePath, newContent, 'utf-8'))

    // Update linked agent files that reference the old sessionId
    // Agents related to OLD messages should be moved to new session
    const agentFiles = yield* Effect.tryPromise(() => fs.readdir(projectPath))
    const agentJsonlFiles = agentFiles.filter((f) => f.startsWith('agent-') && f.endsWith('.jsonl'))

    for (const agentFile of agentJsonlFiles) {
      const agentPath = path.join(projectPath, agentFile)
      const agentContent = yield* Effect.tryPromise(() => fs.readFile(agentPath, 'utf-8'))
      const agentLines = agentContent.trim().split('\n').filter(Boolean)

      if (agentLines.length === 0) continue

      const agentMessages = parseJsonlLines<Record<string, unknown>>(agentLines, agentPath, {
        strict: true,
      })
      const firstAgentMsg = agentMessages[0] as { sessionId?: string }

      // If this agent belongs to the original session, check if it should be moved
      if (firstAgentMsg.sessionId === sessionId) {
        // Check if any message in MOVED (old) messages is related to this agent
        const agentId = agentFile.replace('agent-', '').replace('.jsonl', '')
        const isRelatedToMoved = movedMessages.some(
          (msg) => (msg as { agentId?: string }).agentId === agentId
        )

        if (isRelatedToMoved) {
          // Update all messages in this agent file to reference new sessionId
          const updatedAgentMessages = agentMessages.map((msg) =>
            JSON.stringify({ ...msg, sessionId: newSessionId })
          )
          const updatedAgentContent = updatedAgentMessages.join('\n') + '\n'
          yield* Effect.tryPromise(() => fs.writeFile(agentPath, updatedAgentContent, 'utf-8'))
        }
      }
    }

    return {
      success: true,
      newSessionId,
      newSessionPath: newFilePath,
      movedMessageCount: movedMessages.length,
      duplicatedSummary: shouldDuplicate,
    } satisfies SplitSessionResult
  })

// Repair broken parentUuid chain in a session
export const repairChain = (projectName: string, sessionId: string) =>
  Effect.gen(function* () {
    const filePath = path.join(getSessionsDir(), projectName, `${sessionId}.jsonl`)
    const messages = yield* readJsonlFile<Message>(filePath, { strict: true })

    // Validate before repair
    const beforeResult = validateChain(messages)

    // Repair chain
    const repairCount = autoRepairChain(messages)

    if (repairCount > 0) {
      const newContent = messages.map((m) => JSON.stringify(m)).join('\n') + '\n'
      yield* Effect.tryPromise(() => fs.writeFile(filePath, newContent, 'utf-8'))
    }

    return {
      success: true,
      repairCount,
      errorsBefore: beforeResult.errors.length,
      errorsAfter: validateChain(messages).errors.length,
    }
  })
