import { createMemoryRouter, Link, RouterProvider } from 'react-router';
import { AppProviders } from '../app/providers';
import { AppChrome } from '../app/AppChrome';
import { NotebookShell } from '../features/notebooks/NotebookShell';
import { longPreviewContent } from '../test/fixtures';

function PreviewUnavailable() {
  return <AppChrome title="UI Preview">
    <div className="notebook-home">
      <h1>仅供界面审查 / UI review only</h1>
      <p>此预览不连接 Notebook 后端，登录、模型、文件及真实内容操作均不可用。</p>
      <Link to="/notebooks" className="button">返回合成工作区 / Return to sample workspace</Link>
    </div>
  </AppChrome>;
}

/** No live WorkbenchSession, transport, or workspace injection in this artifact. */
export function PreviewApp() {
  const router = createMemoryRouter([
    { path: '/', element: <NotebookShell previewContent={longPreviewContent}/> },
    { path: '/notebooks', element: <NotebookShell previewContent={longPreviewContent}/> },
    { path: '*', element: <PreviewUnavailable/> },
  ]);
  return <AppProviders locale="zh-CN">
    <div role="status" className="preview-notice">合成数据 · 独立前端审查 · 不调用任何后端 / Synthetic data · Offline UI review</div>
    <RouterProvider router={router}/>
  </AppProviders>;
}
