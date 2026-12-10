import { Link, Outlet } from 'react-router-dom';
import HelpDialog from './HelpDialog.jsx';

export default function Layout() {
  return (
    <div className="flex min-h-screen flex-col">
      <header className="border-b border-rule bg-paper">
        <div className="mx-auto flex h-14 max-w-[1600px] items-center gap-3 px-5">
          <Link to="/" className="flex items-center gap-2.5 font-cond text-xl font-semibold tracking-tight text-ink">
            <svg viewBox="0 0 32 32" className="size-7" aria-hidden>
              <rect x="7" y="4" width="18" height="24" fill="#F8FAFB" stroke="#1B2440" strokeWidth="2" />
              <path d="M11 11h10M11 15h10M11 19h6" stroke="#1B2440" strokeWidth="2" />
              <path d="M2 4h3M3.5 2.5v3M27 28h3M28.5 26.5v3" stroke="#C4122F" strokeWidth="1.5" />
            </svg>
            PDF Translater
          </Link>
          <span className="hidden text-sm text-ink-soft sm:inline">Reglamentos traducidos con su maquetación original</span>
          <div className="ml-auto">
            <HelpDialog />
          </div>
        </div>
      </header>
      <main className="flex-1">
        <Outlet />
      </main>
    </div>
  );
}
