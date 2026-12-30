import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ArrowRight, Compass, LayoutDashboard } from 'lucide-react';
import { setWorkspaceAccount, useWorkspace } from '../app/store';
import { districtDemo } from '../data/districtDemo';
import { DeviceLocationProvider } from '../location/DeviceLocationProvider';
import { DeviceLocationSettings } from '../location/DeviceLocationSettings';
import { AccountMenu } from '../components/AccountMenu';
import { AccountContext } from './accountContext';
import { DemoTeam, ManagerTourCard, RoleExplainer } from './DemoTeam';
import { TOUR_STEPS, TOUR_TARGET, stepAfter, stepBefore, type TourStep } from './managerTour';

/** 预览账号：没有机构、没有会话、没有工作区钥匙。 */
const account = { id: 'isolated-manager-preview', name: '管理員試用', role: 'ADMIN', preview: true } as const;

/**
 * 管理员页：内存里的虚构街区、虚构团队和可选的六屏导览。
 * TrialGate 把 MEMBER 角色交给 MemberPreview，所以这里只服务 ADMIN。
 */
export default function TrialPreview({ children, guide, logout, busy = false, error }: {
  children: ReactNode; guide: number; logout: () => void; busy?: boolean; error?: string;
}) {
  const [ready, setReady] = useState(false);
  const [settings, setSettings] = useState(true);
  const [tour, setTour] = useState<TourStep | null>(null);
  const [seen, setSeen] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const area = useRef<HTMLDivElement>(null);
  const position = useRef(0);
  useEffect(() => {
    setWorkspaceAccount(account);
    useWorkspace.getState().importSnapshot(districtDemo);
    setReady(true);
    // 浏览器后退时可能把整个 JS 堆原样恢复。pagehide 时就丢掉本页的内存工作区，
    // 并在显示恢复出来的页面前从内置街区重新开始。
    const release = () => {
      if (useWorkspace.getState().operator?.accountId === account.id) setWorkspaceAccount();
    };
    const restore = (event: PageTransitionEvent) => { if (event.persisted) location.reload(); };
    window.addEventListener('pagehide', release);
    window.addEventListener('pageshow', restore);
    return () => {
      window.removeEventListener('pagehide', release);
      window.removeEventListener('pageshow', restore);
      release();
    };
  }, []);
  // 隐藏页面会丢掉它的滚动位置，所以从工作台回来时落在离开前的那一处。
  useEffect(() => {
    if (settings && area.current) area.current.scrollTop = position.current;
  }, [settings]);
  // 导览的每一步只把自己的卡片滚进内容区；页面本身不移动。
  useEffect(() => {
    const name = tour && TOUR_TARGET[tour];
    const box = area.current;
    const card = name && box?.querySelector<HTMLElement>(`[data-tour="${name}"]`);
    if (box && card) box.scrollTop = Math.max(0, card.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop - 12);
  }, [tour]);
  if (!ready) return <main className="account-loading">正在準備示範街區…</main>;
  const openWorkspace = () => { position.current = area.current?.scrollTop ?? 0; setSettings(false); };
  const startTour = () => { setSettings(true); setSeen(true); setTour(TOUR_STEPS[0]); };
  return <DeviceLocationProvider accountId={account.id} active allowPrompt={false} temporary>
    <AccountContext.Provider value={{ ...account, preview: { guide, replay: startTour },
      busy, features: {}, workspace: 'device', openSettings: () => setSettings(true), settingsOpen: settings, closeSettings: () => setSettings(false), logout }}>
      <div className="authenticated-app">
        {error && <p className="account-error" role="alert">{error}</p>}
        <div className="authenticated-workspace trial-workspace" hidden={settings}>{children}</div>
        <section className="account-page trial-settings" aria-label="管理員試用設定" hidden={!settings}>
          <header className={`trial-settings__bar${scrolled ? ' is-scrolled' : ''}`}>
            <div className="trial-settings__title">
              <h1>管理員試用</h1>
              <span className="trial-settings__badge">虛構資料</span>
            </div>
            <div className="trial-settings__actions">
              <span className="trial-settings__menu-label">帳號選單</span>
              <AccountMenu roleLabel="管理員試用 · 虛構資料" />
              <button type="button" className="trial-settings__primary" onClick={openWorkspace}><LayoutDashboard size={17} aria-hidden="true" />開啟工作台</button>
            </div>
          </header>
          <div data-practice="settings">{tour && <ManagerTourCard step={tour} onBack={() => setTour(stepBefore(tour))} onNext={() => setTour(stepAfter(tour))} onExit={() => setTour(null)} />}</div>
          <div className="trial-settings__scroll" ref={area} onScroll={event => setScrolled(event.currentTarget.scrollTop > 0)}>
            <div className="trial-settings__grid">
              <div className="trial-settings__column"><DemoTeam tour={tour} /></div>
              <div className="trial-settings__column">
                <RoleExplainer tour={tour} />
                <fieldset className="trial-settings__lock" disabled={!!tour}>
                  <legend className="trial-settings__legend">定位</legend>
                  <p className="trial-settings__note">{tour ? '導覽期間不變更定位；結束導覽後可自行開啟。' : '定位預設關閉，開啟後只在本頁生效，重新整理即還原。'}</p>
                  <DeviceLocationSettings temporary />
                </fieldset>
              </div>
            </div>
          </div>
          {!tour && <footer className="trial-settings__foot">
            <button type="button" className="trial-settings__tour" onClick={startTour}><Compass size={17} aria-hidden="true" />{seen ? '重看導覽' : '查看示範'}<ArrowRight size={16} aria-hidden="true" /></button>
            <span>可選的六步導覽：不需輸入，只按「繼續」。</span>
          </footer>}
        </section>
      </div>
    </AccountContext.Provider>
  </DeviceLocationProvider>;
}
