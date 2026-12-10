<script module>
  import { defineMeta } from '@storybook/addon-svelte-csf'
  import DuplicateUuidBadge from './DuplicateUuidBadge.svelte'

  const { Story } = defineMeta({
    title: 'Components/DuplicateUuidBadge',
    component: DuplicateUuidBadge,
    tags: ['autodocs'],
    parameters: {
      layout: 'centered',
    },
  })
</script>

<Story name="Duplicates Found" args={{ hasDuplicateUuids: true }}>
  {#snippet children(args)}
    <div class="p-8 bg-gh-bg">
      <DuplicateUuidBadge {...args} />
    </div>
  {/snippet}
</Story>

<Story name="No Duplicates">
  {#snippet children()}
    <div class="p-8 bg-gh-bg">
      <p class="text-gh-text-secondary text-sm">No badge rendered when there are no duplicates</p>
      <DuplicateUuidBadge hasDuplicateUuids={false} />
    </div>
  {/snippet}
</Story>
