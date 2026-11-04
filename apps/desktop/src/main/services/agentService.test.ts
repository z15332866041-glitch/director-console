import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'
import { createAgentService } from './agentService'
import type { LlmLike } from './scriptService'

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'dc-agent-'))
  const projects = createProjectService({ recentFile: join(root, 'recent.json') })
  const project = projects.create({ name: '剧', path: join(root, 'proj') }).project
  return { projects, project }
}

const fakeLlm = (json: string): LlmLike => ({
  async complete() {
    return { ok: true, data: json } as never
  },
  async completeJson(_req, parse) {
    return { ok: true, data: parse(JSON.parse(json)) } as never
  }
})

describe('agentService', () => {
  it('returns reply and proposal from LLM JSON', async () => {
    const { projects, project } = setup()
    const svc = createAgentService({
      getDb: (p) => projects.getDb(p),
      script: {} as never,
      storyboard: {} as never,
      prompt: {} as never,
      llmFor: () => fakeLlm('x')
    })
    const r = await svc.chat({
      projectPath: project.path,
      message: '帮我抽取剧本',
      llm: fakeLlm('```json\n{"reply":"可以，先抽取","proposal":{"tool":"extract_script","args":{},"reason":"剧本已导入"}}\n```')
    })
    expect(r.reply).toBe('可以，先抽取')
    expect(r.proposal?.tool).toBe('extract_script')
    expect(svc.history({ projectPath: project.path })).toHaveLength(2)
    projects.close({ path: project.path })
  })

  it('executes extract_script through injected service', async () => {
    const { projects, project } = setup()
    let called = 0
    const svc = createAgentService({
      getDb: (p) => projects.getDb(p),
      script: {
        async extract() {
          called++
          return { characters: [{ name: 'a' }], dialogue: [{ id: 'd1' }] } as never
        }
      } as never,
      storyboard: {} as never,
      prompt: {} as never,
      llmFor: () => fakeLlm('x')
    })
    const r = await svc.execute({ projectPath: project.path, tool: 'extract_script', args: {} })
    expect(called).toBe(1)
    expect(r.summary).toContain('抽取完成')
    projects.close({ path: project.path })
  })

  it('rejects unknown tool', async () => {
    const { projects, project } = setup()
    const svc = createAgentService({
      getDb: (p) => projects.getDb(p),
      script: {} as never,
      storyboard: {} as never,
      prompt: {} as never
    })
    await expect(svc.execute({ projectPath: project.path, tool: 'rm_rf', args: {} })).rejects.toThrowError(/未知工具/)
    projects.close({ path: project.path })
  })
})
