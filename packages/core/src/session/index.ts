/**
 * Session management operations - barrel exports
 */

// Projects
export { listProjects } from './projects.js'

// CRUD operations
export {
  listSessions,
  readSession,
  dedupeMessagesByUuid,
  deleteMessage,
  restoreMessage,
  deleteSession,
  renameSession,
  moveSession,
  splitSession,
  updateMessageContent,
  convertMessageContent,
  updateSessionSummary,
  repairChain,
} from './crud.js'

// Tree data operations
export { loadSessionTreeData, loadProjectTreeData } from './tree.js'

// Cache utilities
export { getCachePath } from './cache.js'

// Analysis and compression
export {
  analyzeSession,
  compressSession,
  extractProjectKnowledge,
  summarizeSession,
} from './analysis.js'

// Streaming session metadata
export { listSessionsMeta } from './crud-streaming.js'

// Backup operations
export { listBackupSessions, restoreSession } from './backup.js'

// Cleanup operations
export { previewCleanup, clearSessions } from './cleanup.js'

// Search
export { searchBySessionId, searchSessions } from './search.js'

// File tracking
export { getSessionFiles } from './files.js'

// Validation
export {
  validateChain,
  validateToolUseResult,
  deleteMessageWithChainRepair,
  type ValidationResult,
  type ChainError,
  type ToolUseResultError,
} from './validation.js'
