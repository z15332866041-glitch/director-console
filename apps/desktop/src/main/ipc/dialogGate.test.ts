import { describe, expect, it } from 'vitest'
import { DIALOG_BUSY_MESSAGE, isDialogOpen, resetDialogGate, withDialogGate } from './dialogGate'

describe('系统文件框互斥', () => {
  it('同一时间只允许一个框，第二个立即被拒（不再叠框卡成一直转圈）', async () => {
    resetDialogGate()
    let release: (v: string) => void = () => {}
    const first = withDialogGate(() => new Promise<string>((resolve) => (release = resolve)))
    expect(isDialogOpen()).toBe(true)

    await expect(withDialogGate(async () => 'second')).rejects.toMatchObject({
      code: 'VALIDATION',
      message: DIALOG_BUSY_MESSAGE
    })

    release('first')
    await expect(first).resolves.toBe('first')
    // 结束后闸门放开，可以再开
    expect(isDialogOpen()).toBe(false)
    await expect(withDialogGate(async () => 'again')).resolves.toBe('again')
  })

  it('框内部抛错也要释放闸门，不能把后续选图永久锁死', async () => {
    resetDialogGate()
    await expect(
      withDialogGate(async () => {
        throw new Error('boom')
      })
    ).rejects.toThrow('boom')
    expect(isDialogOpen()).toBe(false)
    await expect(withDialogGate(async () => 'ok')).resolves.toBe('ok')
  })
})
