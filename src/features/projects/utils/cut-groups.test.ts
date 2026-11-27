import { describe, expect, it } from 'vite-plus/test'
import type { Project } from '@/types/project'
import { groupProjectEntries } from './cut-groups'

const project = (id: string, name: string, extra: Partial<Project> = {}) =>
  ({ id, name, metadata: { width: 1080, height: 1920, fps: 30 }, ...extra }) as Project

describe('groupProjectEntries', () => {
  it("leaves the agent's drafts out of the list", () => {
    const all = [
      project('a', 'BF Ad 1'),
      project('d1', 'BF Ad 1 (draft)'),
      project('d2', 'BF Ad 2 - I was wrong (draft)'),
      project('b', 'Drafting tips'),
    ]
    expect(groupProjectEntries(all, all).map((entry) => entry.project.id)).toEqual(['a', 'b'])
  })
})
