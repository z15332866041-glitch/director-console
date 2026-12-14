import { describe, expect, it } from 'vitest'
import {
  isTopOverlay,
  modalKeyAction,
  nextFocusIndex,
  nextOverlayId,
  popOverlay,
  pushOverlay,
  resetOverlayStack,
  shouldHandleEscape
} from './modalKeys'

/**
 * 回归：重跑反馈弹窗里打字就关闭。
 * 根因是 Modal 的 keydown effect 依赖 onClose，每次父级渲染都重挂，
 * 重挂时把焦点还给打开按钮再 focus 第一个按钮；输入一个字焦点跳到「关闭」，
 * 输入法选词按空格等于点击关闭。修复后只按 Esc 关闭。
 */
describe('弹窗键盘逻辑', () => {
  function guard(): { type: (key: string, opts?: { isComposing?: boolean; shiftKey?: boolean }) => void; isOpen: () => boolean } {
    let open = true
    let onClose = (): void => {
      open = false
    }
    const type = (key: string, opts: { isComposing?: boolean; shiftKey?: boolean } = {}): void => {
      const action = modalKeyAction({
        key,
        shiftKey: opts.shiftKey,
        isComposing: opts.isComposing,
        atFirst: false,
        atLast: false,
        focusableCount: 5
      })
      if (action === 'close') onClose()
    }
    return {
      type,
      isOpen: () => open,
      // 模拟父级重渲染传入新的 onClose 身份：接线仍然只绑定最新回调
      ...(() => {
        onClose = () => {
          open = false
        }
        return {}
      })()
    }
  }

  it('输入任意文本 / 中文输入法 / 方向键 / 空格都不关闭，Esc 才关闭', () => {
    const modal = guard()
    for (const key of ['a', '中', '文', 'Backspace', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'Enter', ' ', 'Process']) {
      modal.type(key)
    }
    // 输入法组合中按 Esc 只取消候选，也不关
    modal.type('Escape', { isComposing: true })
    expect(modal.isOpen()).toBe(true)
    modal.type('Escape')
    expect(modal.isOpen()).toBe(false)
  })

  it('只有 Tab 参与焦点循环，其他键不动焦点', () => {
    expect(modalKeyAction({ key: 'Tab', focusableCount: 3, atLast: true })).toBe('trap-next')
    expect(modalKeyAction({ key: 'Tab', shiftKey: true, focusableCount: 3, atFirst: true })).toBe('trap-prev')
    expect(modalKeyAction({ key: 'Tab', focusableCount: 3, atFirst: false, atLast: false })).toBe('none')
    expect(modalKeyAction({ key: 'Tab', focusableCount: 0 })).toBe('none')
    expect(modalKeyAction({ key: 'a', focusableCount: 3 })).toBe('none')
    expect(nextFocusIndex(2, 3, false)).toBe(0)
    expect(nextFocusIndex(0, 3, true)).toBe(2)
    expect(nextFocusIndex(-1, 3, true)).toBe(2)
    expect(nextFocusIndex(-1, 0, false)).toBe(-1)
  })

  it('LIFO 弹层栈只让最顶层响应 Esc，且屏蔽输入法组合态（isComposing / keyCode 229）', () => {
    resetOverlayStack()
    const drawer = pushOverlay(nextOverlayId('drawer'))
    const modal = pushOverlay(nextOverlayId('modal'))
    expect(isTopOverlay(drawer)).toBe(false)
    expect(isTopOverlay(modal)).toBe(true)

    popOverlay(modal)
    expect(isTopOverlay(modal)).toBe(false)
    expect(isTopOverlay(drawer)).toBe(true)

    popOverlay(drawer)
    expect(isTopOverlay(drawer)).toBe(false)

    expect(shouldHandleEscape({ key: 'Escape', isComposing: false, keyCode: 27 })).toBe(true)
    expect(shouldHandleEscape({ key: 'Escape', isComposing: true, keyCode: 27 })).toBe(false)
    expect(shouldHandleEscape({ key: 'Escape', isComposing: false, keyCode: 229 })).toBe(false)
    expect(shouldHandleEscape({ key: 'Enter', isComposing: false, keyCode: 13 })).toBe(false)
    expect(modalKeyAction({ key: 'Escape', keyCode: 229, focusableCount: 3 })).toBe('none')
  })
})
