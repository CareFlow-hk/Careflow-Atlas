import { StrictMode, Component, lazy, Suspense, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './app/App';
import { SessionGate } from './auth/SessionGate';
// Last, so the atlas theme sits over every earlier stylesheet, including the sign-in page.
import './theme-atlas.css';

class ErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  render() {
    if (this.state.failed) return <main className="fatal-error"><h1>工作台未能開啟</h1><p>請重新整理頁面。本機資料不會被自動刪除。</p><button onClick={() => location.reload()}>重新整理</button></main>;
    return this.props.children;
  }
}

const trial = location.pathname === '/trial/' || location.pathname === '/member/';
const Gate = trial ? lazy(() => import('./auth/TrialGate')) : SessionGate;
createRoot(document.getElementById('root')!).render(<StrictMode><ErrorBoundary>
  <Suspense fallback={<main className="account-loading">正在開啟工作台…</main>}><Gate><App /></Gate></Suspense>
</ErrorBoundary></StrictMode>);
