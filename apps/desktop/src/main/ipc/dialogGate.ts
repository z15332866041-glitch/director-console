import { appError } from '@dc/contracts'

/**
 * 系统文件选择框互斥。
 *
 * Windows 上同时弹两个 `dialog.showOpenDialog` 会出现：第二个框被第一个挡住 / 抢焦点，
 * 父窗口处于「已禁用 + 等待」状态，鼠标旁边就一直闪那个转圈忙碌光标。
 * 用户连点两次「上传图片」「选择目录」就能触发。
 *
 * 这里做成进程级闸门：同一时间只允许一个系统框，后来的直接给明确提示，不再叠加。
 */

let dialogOpen = false

/** 是否已有系统框在开着（供诊断与测试用） */
export function isDialogOpen(): boolean {
  return dialogOpen
}

/** 仅供测试复位 */
export function resetDialogGate(): void {
  dialogOpen = false
}

export const DIALOG_BUSY_MESSAGE = '已经有一个文件选择窗口在打开，请先完成或关闭它再点'

/**
 * 串行执行系统框调用。已有框在开时抛 VALIDATION，让 UI 弹 toast，
 * 而不是再开一个框把界面卡成「一直转圈」。
 */
export async function withDialogGate<T>(fn: () => Promise<T>): Promise<T> {
  if (dialogOpen) throw appError('validate', 'VALIDATION', DIALOG_BUSY_MESSAGE)
  dialogOpen = true
  try {
    return await fn()
  } finally {
    dialogOpen = false
  }
}
