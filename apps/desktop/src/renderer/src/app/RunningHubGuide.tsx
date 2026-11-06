import { Button } from '../ui/primitives'
import { Modal } from '../ui/feedback'

const RUNNINGHUB = 'https://www.runninghub.cn'

export function RunningHubGuide({ open, onClose }: { open: boolean; onClose: () => void }): React.JSX.Element {
  const go = (url: string): void => {
    void window.dc.app.openExternal({ url })
  }
  return (
    <Modal
      open={open}
      title="RunningHub 接入"
      onClose={onClose}
      footer={
        <Button type="button" variant="primary" onClick={onClose}>
          知道了
        </Button>
      }
    >
      <ol className="guide-steps">
        <li>
          <b>登录 RunningHub，复制 API Key</b>
          <span>控制台 → API Key</span>
          <Button type="button" variant="ghost" onClick={() => go(`${RUNNINGHUB}/`) }>
            打开
          </Button>
        </li>
        <li>
          <b>导入工作流，复制 workflowId</b>
          <span>工作台导入 JSON → 手动跑一次 → 复制 URL 里的编号</span>
          <Button type="button" variant="ghost" onClick={() => go(`${RUNNINGHUB}/workflow`)}>
            打开工作台
          </Button>
        </li>
        <li>
          <b>回到导演台填好并测试</b>
          <span>设置里粘贴 Key；生成页导入 JSON、填 workflowId，点测试连通性</span>
        </li>
      </ol>
    </Modal>
  )
}
