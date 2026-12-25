import { describe, expect, it, vi } from 'vitest'

const request = vi.hoisted(() => ({
  get: vi.fn(),
}))

vi.mock('@/utils/request', () => ({ default: request }))

import { getUserDeletePreview } from '@/api/users'

describe('user delete preview API', () => {
  it('normalizes CamelCaseJSONRenderer fields for the delete flow', async () => {
    request.get.mockResolvedValue({
      data: {
        user: { id: 'user-1', name: '待删除员工' },
        responsibilities: [{
          key: 'branch:branch-1', nodeType: 'branch', type: '分公司负责人',
          id: 'branch-1', name: 'Branch', role: 'manager',
          candidates: [{ id: 'successor-1', name: '接任员工' }],
        }],
        legacyDraftCandidates: [{
          id: 'draft-1', documentNumber: 'D-001', actionType: 'purchase',
          creatorSnapshot: '待删除员工', date: null,
        }],
      },
    })

    const response = await getUserDeletePreview('user-1')

    expect(response.data.responsibilities[0].node_type).toBe('branch')
    expect(response.data.legacy_draft_candidates[0]).toMatchObject({
      document_number: 'D-001',
      action_type: 'purchase',
      creator_snapshot: '待删除员工',
    })
  })
})
