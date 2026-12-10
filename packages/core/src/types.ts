/**
 * Core types for Claude Code session management
 */

// ============================================================================
// Base Types
// ============================================================================

/**
 * Base interface for objects with a type discriminator.
 * Used as a foundation for message and content types.
 */
export interface TypedObject {
  type: string
}

/**
 * Generic record for JSONL file lines.
 * Used when parsing session/agent files before type narrowing.
 */
export interface JsonlRecord extends TypedObject {
  [key: string]: unknown
}

// ============================================================================
// Message Content Types (Anthropic API format)
// ============================================================================

/**
 * Text content block in a message.
 * @see https://docs.anthropic.com/en/api/messages
 */
export interface TextContent {
  type: 'text'
  text: string
}

/**
 * Tool result content returned after tool execution.
 * Contains the output from a tool_use request.
 */
export interface ToolResultContent {
  type: 'tool_result'
  tool_use_id: string
  content: string
  is_error?: boolean
}

/**
 * Tool use request from the assistant.
 * Represents a function call with input parameters.
 */
export interface ToolUseContent {
  type: 'tool_use'
  id: string
  name: string
  input: unknown
}

/**
 * Extended thinking block emitted by the assistant.
 * `signature` is an opaque verification token that must be preserved on edit.
 */
export interface ThinkingContent {
  type: 'thinking'
  thinking: string
  signature?: string
}

/**
 * Union type for all message content blocks.
 * Includes known types and a fallback for unknown content types.
 */
export type ContentItem =
  | TextContent
  | ToolResultContent
  | ToolUseContent
  | ThinkingContent
  | {
      type: string
      text?: string
      name?: string
      input?: unknown
      content?: string
    }

/**
 * Message payload containing role and content.
 * Matches Anthropic API message structure.
 */
export interface MessagePayload {
  role?: string
  content?: ContentItem[] | string
  model?: string
}

// ============================================================================
// Session Message Types
// ============================================================================

/**
 * AskUserQuestion tool response with questions and user answers.
 */
export interface AskUserQuestionResult {
  questions: Array<{
    question: string
    header: string
    options: Array<{ label: string; description: string }>
    multiSelect: boolean
  }>
  answers: Record<string, string>
}

/**
 * Tool use result - either a string (rejection reason) or AskUserQuestion response.
 */
export type ToolUseResult = string | AskUserQuestionResult

/**
 * A single message in a Claude Code session.
 * Stored as a line in a JSONL session file.
 */
export interface Message extends TypedObject {
  /** Unique identifier for this message */
  uuid: string
  /** Parent message UUID for conversation threading */
  parentUuid?: string | null
  /** Session ID this message belongs to */
  sessionId?: string
  /** Timestamp in ISO format */
  timestamp?: string
  /** Message content (nested payload structure) */
  message?: MessagePayload
  /** Direct content (alternative to message.content) */
  content?: ContentItem[] | string
  /** Agent-set title for this session */
  agentName?: string
  /** User-defined custom title for this message */
  customTitle?: string
  /** Summary text for summary-type messages */
  summary?: string
  /** Flag indicating this is a context continuation summary */
  isCompactSummary?: boolean
  /** Flag indicating a synthetic meta message (e.g., rename announcement reminder) */
  isMeta?: boolean
  /** Tool use result (string for rejections, AskUserQuestionResult for Q&A) */
  toolUseResult?: ToolUseResult
}

// ============================================================================
// Session & Project Metadata
// ============================================================================

/** Basic metadata for a session, used in listings and summaries */
export interface SessionMeta {
  id: string
  projectName: string
  /** First user message title */
  title?: string
  /** Agent-set title */
  agentName?: string
  /** User-set custom title */
  customTitle?: string
  messageCount: number
  createdAt?: string
  updatedAt?: string
  /** True if the raw JSONL file contained duplicate-uuid message records (Issue #137 Phase 2) */
  hasDuplicateUuids?: boolean
}

/** Project directory information */
export interface Project {
  name: string
  displayName: string
  path: string
  sessionCount: number
  lastModified?: number // newest session file mtime (epoch ms)
}

/**
 * Hierarchical group node containing nested project groups or leaf projects.
 * Used by groupProjects() to build a tree from flat Project[] by splitting displayName on '/'.
 */
export interface ProjectGroup {
  kind: 'group'
  /** Full path prefix, e.g., "~/ghq/github.com/es6kr" */
  name: string
  /** Last segment for label display, e.g., "es6kr" */
  displayName: string
  /** Mixed group and leaf descendants */
  children: ProjectTreeNode[]
  /** Sum of sessionCount across all descendant projects */
  totalSessions: number
  /** Depth in the tree (root children = 0) */
  depth: number
}

/**
 * Leaf wrapper around Project for tree walking.
 * collapsedPath holds the effective display path when single-child chains were flattened
 * (e.g., "~/ghq/github.com/example-org/example-repo" when example-org has only one repo).
 */
export interface ProjectLeaf {
  kind: 'project'
  project: Project
  depth: number
  /** Full display path including any collapsed single-child prefix segments */
  collapsedPath: string
}

/** Tree node (group or leaf) for hierarchical project rendering */
export type ProjectTreeNode = ProjectGroup | ProjectLeaf

/** View mode for project tree rendering (flat list, date-grouped, or folder-grouped) */
export type ProjectViewMode = 'flat' | 'date-group' | 'folder-group'

// ============================================================================
// Todo Types
// ============================================================================

/** A single todo item from TodoWrite tool */
export interface TodoItem {
  content: string
  status: 'pending' | 'in_progress' | 'completed'
  /** Active form text shown during execution */
  activeForm?: string
}

/** Aggregated todos for a session including agent todos */
export interface SessionTodos {
  sessionId: string
  sessionTodos: TodoItem[]
  agentTodos: { agentId: string; todos: TodoItem[] }[]
  hasTodos: boolean
}

// ============================================================================
// File Change Tracking
// ============================================================================

/** A file modification recorded during a session */
export interface FileChange {
  path: string
  action: 'created' | 'modified' | 'deleted'
  timestamp?: string
  messageUuid?: string
}

/** Summary of all file changes in a session */
export interface SessionFilesSummary {
  sessionId: string
  projectName: string
  files: FileChange[]
  totalChanges: number
}

// ============================================================================
// Operation Results
// ============================================================================

/** Information about a backed-up session */
export interface BackupSessionInfo {
  id: string
  projectName: string
  title: string
  messageCount: number
  backupDate: number
  fileSize: number
}

/** Result of deleting a session */
export interface DeleteSessionResult {
  success: boolean
  backupPath?: string
  deletedAgents: number
  deletedTodos?: number
}

/** Successful result of restoring a backed-up session */
export interface RestoreSessionSuccessResult {
  success: true
  restoredPath: string
  restoredAgents: number
}

/** Failed result of restoring a backed-up session */
export interface RestoreSessionFailureResult {
  success: false
  error: string
}

/** Result of restoring a backed-up session */
export type RestoreSessionResult = RestoreSessionSuccessResult | RestoreSessionFailureResult

/** Result of renaming a session */
export interface RenameSessionResult {
  success: boolean
  error?: string
}

/** Result of splitting a session at a message */
export interface SplitSessionResult {
  success: boolean
  newSessionId?: string
  newSessionPath?: string
  movedMessageCount?: number
  duplicatedSummary?: boolean
  error?: string
}

/** Result of moving a session to another project */
export interface MoveSessionResult {
  success: boolean
  error?: string
}

/** Result of clearing empty/invalid sessions */
export interface ClearSessionsResult {
  success: boolean
  deduplicatedRecordCount?: number
  deletedCount: number
  deletedOrphanAgentCount?: number
  deletedOrphanTodoCount?: number
  deletedStaleProjectCount?: number
  removedMessageCount?: number
  /**
   * Projects skipped during cleanup because their folder vanished mid-operation
   * (ENOENT/ENOTDIR on a per-project readdir or operation). Counted unique
   * per project name so a folder skipped across multiple steps counts once.
   * See Issue #103.
   */
  skippedProjectCount?: number
}

/** Preview of sessions that would be cleaned up */
export interface CleanupPreview {
  project: string
  emptySessions: SessionMeta[]
  invalidSessions: SessionMeta[]
  emptyWithTodosCount?: number
  orphanAgentCount?: number
  orphanTodoCount?: number
  isStale?: boolean // project directory no longer exists on disk
}

// ============================================================================
// Search Types
// ============================================================================

/** A search result matching a session or message */
export interface SearchResult {
  sessionId: string
  projectName: string
  title: string
  matchType: 'title' | 'content' | 'sessionId'
  snippet?: string
  messageUuid?: string
  timestamp?: string
}

// ============================================================================
// Sessions Index Types (official Claude Code extension format)
// ============================================================================

/**
 * Entry in sessions-index.json file.
 * This is the official index format used by Claude Code extension.
 */
export interface SessionIndexEntry {
  sessionId: string
  fullPath: string
  fileMtime: number
  firstPrompt: string
  customTitle?: string
  summary?: string
  messageCount: number
  created: string
  modified: string
  gitBranch: string
  projectPath: string
  isSidechain: boolean
}

/**
 * Sessions index file structure.
 * Located at ~/.claude/projects/{project-folder}/sessions-index.json
 */
export interface SessionsIndex {
  version: number
  entries: SessionIndexEntry[]
}

// ============================================================================
// Tree View Types (for UI rendering)
// ============================================================================

/** Summary extracted from a session for display */
export interface SummaryInfo {
  summary: string
  leafUuid?: string
  timestamp?: string
  sourceFile?: string
}

/** Agent information for tree display */
export interface AgentInfo {
  id: string
  name?: string
  messageCount: number
}

/** Full session data for tree view rendering */
export interface SessionTreeData {
  id: string
  projectName: string
  /** First user message title */
  title: string
  /** Agent-set title */
  agentName?: string
  /** User-set custom title */
  customTitle?: string
  messageCount: number
  createdAt?: string
  updatedAt?: string
  /** File modification time (Unix timestamp ms) */
  fileMtime?: number
  /** Pre-calculated sort timestamp (Unix timestamp ms) - reflects active sort field for display */
  sortTimestamp: number
  /** All summaries in reverse order (newest first) */
  summaries: SummaryInfo[]
  agents: AgentInfo[]
  todos: SessionTodos
  /** UUID of last compact_boundary message */
  lastCompactBoundaryUuid?: string
}

/** Project with all sessions for tree view */
export interface ProjectTreeData {
  name: string
  displayName: string
  path: string
  sessionCount: number
  sessions: SessionTreeData[]
}

/**
 * Sort options for session list
 */
export type SessionSortField =
  | 'summary' // summaries[0].timestamp (oldest summary)
  | 'modified' // file modification time (fileMtime)
  | 'created' // session creation time
  | 'updated' // last message timestamp - default
  | 'messageCount' // number of messages
  | 'title' // alphabetical by title

export type SessionSortOrder = 'asc' | 'desc'

/**
 * Title display mode for session list
 * - 'message': Show first user message (default, legacy behavior)
 * - 'datetime': Show relative/absolute date when no custom title or summary
 */
export type TitleDisplayMode = 'message' | 'datetime'

export interface SessionSortOptions {
  field: SessionSortField
  order: SessionSortOrder
}

// ============================================================================
// Resume Session Types
// ============================================================================

/** Options for resuming a session */
export interface StartClaudeOptions {
  /** Full CLI command to execute (e.g. "claude --resume abc123") */
  command: string
  /** Working directory */
  cwd?: string
}

/** Options for opening an external terminal at a directory */
export interface OpenExternalTerminalOptions {
  /** Working directory to open the terminal in */
  cwd: string
}

export interface ResumeSessionOptions {
  /** Session ID to resume */
  sessionId: string
  /** Working directory for the claude process */
  cwd?: string
  /** Whether to fork the session instead of continuing */
  fork?: boolean
  /** Additional arguments to pass to claude */
  args?: string[]
}

/** Result of spawning a resume session process */
export interface ResumeSessionResult {
  success: boolean
  /** Process ID if spawned successfully */
  pid?: number
  /** Error message if failed */
  error?: string
}

// ============================================================================
// Session Analysis Types
// ============================================================================

/** Tool usage statistics */
export interface ToolUsageStats {
  /** Tool name */
  name: string
  /** Number of times used */
  count: number
  /** Number of errors */
  errorCount: number
}

/** Session analysis result for optimization */
export interface SessionAnalysis {
  sessionId: string
  projectName: string

  /** Session duration in minutes */
  durationMinutes: number

  /** Message statistics */
  stats: {
    totalMessages: number
    userMessages: number
    assistantMessages: number
    summaryCount: number
    snapshotCount: number
  }

  /** Tool usage breakdown */
  toolUsage: ToolUsageStats[]

  /** Files changed during session */
  filesChanged: string[]

  /** Detected patterns (e.g., repeated failures, common operations) */
  patterns: {
    type: string
    description: string
    count: number
  }[]

  /** Key decisions or milestones extracted from conversation */
  milestones: {
    timestamp?: string
    description: string
    messageUuid?: string
  }[]
}

/** Options for session compression */
export interface CompressSessionOptions {
  /** Keep first and last snapshots only */
  keepSnapshots?: 'first_last' | 'all' | 'none'
  /** Summarize tool outputs longer than this (0 = no limit) */
  maxToolOutputLength?: number
}

/** Result of session compression */
export interface CompressSessionResult {
  success: boolean
  originalSize: number
  compressedSize: number
  removedCustomTitles: number
  removedProgress: number
  removedSnapshots: number
  truncatedOutputs: number
  error?: string
}

/** Extracted knowledge from sessions */
export interface ProjectKnowledge {
  projectName: string
  /** Common patterns across sessions */
  patterns: {
    type: string
    description: string
    frequency: number
    examples: string[]
  }[]
  /** Frequently modified files */
  hotFiles: {
    path: string
    modifyCount: number
    lastModified?: string
  }[]
  /** Common tool workflows */
  workflows: {
    sequence: string[]
    count: number
  }[]
  /** Learned decisions */
  decisions: {
    context: string
    decision: string
    sessionId: string
  }[]
}

// ============================================================================
// Session Summarization Types
// ============================================================================

/** A single line in conversation summary */
export interface ConversationLine {
  /** Message role */
  role: 'user' | 'assistant'
  /** Message content (truncated) */
  content: string
  /** Timestamp string (MM-DD HH:MM), only for user messages */
  timestamp?: string
}

/** Options for summarizing a session */
export interface SummarizeSessionOptions {
  /** Maximum number of messages to include */
  limit?: number
  /** Maximum length for each message content */
  maxLength?: number
}

/** Result of session summarization */
export interface SummarizeSessionResult {
  sessionId: string
  projectName: string
  /** Structured conversation lines */
  lines: ConversationLine[]
  /** Pre-formatted output string */
  formatted: string
}
