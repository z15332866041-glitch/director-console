import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createProjectService } from './projectService'
import { createQcService } from './qcService'

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'dc-qc-'))
  const projects = createProjectService({ recentFile: join(root, 'recent.json') })
  const project = projects.create({ name: '剧', path: join(root, 'proj') }).project
  return { projects, project, qc: createQcService({ getDb: (p) => projects.getDb(p) }) }
}

describe('qcService', () => {
  it('detects subtitle and overlay text', () => {
    const { projects, project, qc } = setup()
    const r = qc.ocrCheck({
      projectPath: project.path,
      json: JSON.stringify({
        frames: [
          {
            width: 1920,
            height: 1080,
            time: 2,
            boxes: [
              { text: '字幕', x: 10, y: 1000, width: 300, height: 60 },
              { text: '水印', x: 10, y: 50, width: 120, height: 40 }
            ]
          }
        ]
      })
    })
    expect(r.subtitleCount).toBe(1)
    expect(r.overlayCount).toBe(1)
    projects.close({ path: project.path })
  })

  it('flags face drift', () => {
    const { projects, project, qc } = setup()
    const r = qc.faceCheck({
      projectPath: project.path,
      json: JSON.stringify({
        references: [{ character: '小明', embedding: [1, 0, 0] }],
        samples: [{ segmentNo: 2, character: '小明', embedding: [0, 1, 0] }]
      })
    })
    expect(r.flagged).toBe(1)
    expect(r.issues.some((i) => i.code === 'FACE_DRIFT')).toBe(true)
    projects.close({ path: project.path })
  })

  it('rejects bad json', () => {
    const { projects, project, qc } = setup()
    expect(() => qc.ocrCheck({ projectPath: project.path, json: 'nope' })).toThrowError(/JSON/)
    projects.close({ path: project.path })
  })
})
