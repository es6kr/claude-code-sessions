<script lang="ts">
  // Non-intrusive warning badge for Issue #137 Phase 2. The backend already
  // deduplicates messages by uuid (Phase 3 — dedupeMessagesByUuid), so this
  // is informational only: no repair action is offered, unlike ValidationBadge.
  interface Props {
    hasDuplicateUuids?: boolean
  }

  let { hasDuplicateUuids = false }: Props = $props()
</script>

{#if hasDuplicateUuids}
  <div class="relative group">
    <span
      class="text-xs px-2 py-0.5 rounded bg-yellow-900/30 text-yellow-400 border border-yellow-700"
    >
      ⚠️ Duplicate entries removed
    </span>
    <!-- Tooltip with explanation -->
    <div
      class="absolute left-0 top-full mt-1 z-50 hidden group-hover:block
             bg-gh-bg border border-gh-border rounded-lg shadow-xl p-2 min-w-[250px] max-w-[400px]"
    >
      <div class="text-xs text-gh-text-secondary">
        This session's raw .jsonl file contained duplicate message entries sharing the
        same uuid (e.g. from a file sync conflict or repeated history append). Only the
        latest record per uuid is shown here.
      </div>
    </div>
  </div>
{/if}
