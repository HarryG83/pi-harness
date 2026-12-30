import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { createI18n } from 'vue-i18n'
import type { SessionInfo } from '@shared/types/workspace'
import { projectIdentityKey } from '@shared/workspace/project-identity'
import { useSessionStore } from '@renderer/stores/sessions'
import { useWorkspaceStore } from '@renderer/stores/workspace'
import ArchivedSessionsSection from './ArchivedSessionsSection.vue'

const push = vi.fn()

vi.mock('vue-router', () => ({ useRouter: () => ({ push }) }))

function session(id: string, cwd: string, modified: string): SessionInfo {
  return {
    path: `/sessions/${id}.jsonl`,
    id,
    cwd,
    created: modified,
    modified,
    messageCount: 1,
    firstMessage: id,
    projectRoot: cwd,
    projectKey: projectIdentityKey(cwd)
  }
}

function mountSection() {
  const i18n = createI18n({
    legacy: false,
    locale: 'en-US',
    fallbackLocale: 'en-US',
    messages: { 'en-US': {} }
  })
  return mount(ArchivedSessionsSection, {
    global: {
      plugins: [i18n],
      stubs: { RouterLink: true }
    }
  })
}

describe('ArchivedSessionsSection', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    push.mockClear()
    vi.stubGlobal('piSwitch', {
      sessions: { list: async () => [] },
      on: () => () => {}
    })
  })

  it('shows an empty state when nothing is archived', () => {
    const wrapper = mountSection()
    expect(wrapper.find('[data-testid="archived-sessions-empty"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="archived-sessions-list"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('groups archived sessions under their project and restores one', async () => {
    const workspace = useWorkspaceStore()
    const sessions = useSessionStore()
    sessions.items = [
      session('a1', '/code/alpha', '2026-01-01T00:00:00.000Z'),
      session('b1', '/code/beta', '2026-01-02T00:00:00.000Z')
    ]
    workspace.archiveSession('a1')
    workspace.archiveSession('b1')

    const wrapper = mountSection()

    const alphaGroup = wrapper.get(
      `[data-testid="archived-project-${projectIdentityKey('/code/alpha')}"]`
    )
    expect(alphaGroup.text()).toContain('alpha')
    expect(alphaGroup.find('[data-testid="archived-session-a1"]').exists()).toBe(true)
    expect(
      wrapper
        .get(`[data-testid="archived-project-${projectIdentityKey('/code/beta')}"]`)
        .find('[data-testid="archived-session-b1"]')
        .exists()
    ).toBe(true)

    await wrapper.get('[data-testid="archived-session-restore-a1"]').trigger('click')

    expect(workspace.archivedSessionIds).toEqual(['b1'])
    expect(wrapper.find('[data-testid="archived-session-a1"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('filters archived sessions by the selected project', async () => {
    const workspace = useWorkspaceStore()
    const sessions = useSessionStore()
    sessions.items = [
      session('a1', '/code/alpha', '2026-01-01T00:00:00.000Z'),
      session('b1', '/code/beta', '2026-01-02T00:00:00.000Z')
    ]
    workspace.archiveSession('a1')
    workspace.archiveSession('b1')

    const wrapper = mountSection()
    expect(wrapper.find('[data-testid="archived-session-a1"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="archived-session-b1"]').exists()).toBe(true)

    const select = wrapper.get('[data-testid="archived-sessions-project-filter"]')
    await select.get('button').trigger('click')
    const options = document.body.querySelectorAll('[role="option"]')
    const betaIndex = [...options].findIndex((option) =>
      option.textContent?.includes('beta')
    )
    expect(betaIndex).toBeGreaterThanOrEqual(0)
    ;(options[betaIndex] as HTMLElement).dispatchEvent(
      new MouseEvent('mousedown', { bubbles: true, cancelable: true })
    )
    await wrapper.vm.$nextTick()

    expect(wrapper.find('[data-testid="archived-session-b1"]').exists()).toBe(true)
    expect(wrapper.find('[data-testid="archived-session-a1"]').exists()).toBe(false)
    wrapper.unmount()
  })

  it('unarchives and opens a session in the workspace when its row is clicked', async () => {
    const workspace = useWorkspaceStore()
    const sessions = useSessionStore()
    sessions.items = [session('a1', '/code/alpha', '2026-01-01T00:00:00.000Z')]
    workspace.archiveSession('a1')
    const restore = vi
      .spyOn(workspace, 'restoreSessionWorkspace')
      .mockResolvedValue(undefined as never)

    const wrapper = mountSection()
    await wrapper.get('[data-testid="archived-session-a1"] button').trigger('click')
    await Promise.resolve()

    expect(workspace.archivedSessionIds).toEqual([])
    expect(sessions.currentId).toBe('a1')
    expect(workspace.tabs.some((tab) => tab.sessionId === 'a1')).toBe(true)
    expect(push).toHaveBeenCalledWith('/workspace')
    expect(restore).toHaveBeenCalledWith('a1')
    wrapper.unmount()
  })
})
