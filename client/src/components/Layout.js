import React, { useState } from 'react';
import { Outlet, NavLink, useNavigate, Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import ErrorBoundary from './ErrorBoundary';

function Layout() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const handleLogout = () => {
    logout();
    navigate('/login');
  };

  const navItems = [
    { to: '/', label: 'Dashboard', icon: 'M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6' },
    { to: '/send', label: 'SMS Gönder', icon: '✉️' },
    { to: '/campaigns', label: 'Kampanyalar', icon: '📣' },
    { to: '/history', label: 'Geçmiş', icon: '📋' },
    { to: '/contacts', label: 'Kişiler', icon: '👥' },
    { to: '/opt-outs', label: 'Opt-Out', icon: '🚫' },
    { to: '/invalid-numbers', label: 'Geçersiz Numara', icon: '📵' },
    { to: '/templates', label: 'Şablonlar', icon: '📝' },
  ];

  const adminItems = [
    { to: '/admin/users', label: 'Kullanıcılar', icon: '👤' },
    { to: '/admin/settings', label: 'Ayarlar', icon: '⚙️' },
  ];

  return (
    <div className={`layout ${sidebarOpen ? 'sidebar-open' : ''}`}>
      <div className="sidebar-overlay" onClick={() => setSidebarOpen(false)} />
      <aside className="sidebar">
        <div className="sidebar-header">
          <Link to="/" className="sidebar-logo">SMS PANEL</Link>
        </div>
        <nav className="sidebar-nav">
          {navItems.map((item) => (
            <NavLink key={item.to} to={item.to} end={item.to === '/'} className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
              <span className="nav-icon">{item.icon}</span>
              <span>{item.label || 'Dashboard'}</span>
            </NavLink>
          ))}
          {user?.role === 'admin' && (
            <>
              <div className="nav-divider">ADMIN</div>
              {adminItems.map((item) => (
                <NavLink key={item.to} to={item.to} className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
                  <span className="nav-icon">{item.icon}</span>
                  <span>{item.label}</span>
                </NavLink>
              ))}
            </>
          )}
        </nav>
        <div className="sidebar-footer">
          <NavLink to="/profile" className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
            <span className="nav-icon">🔧</span>
            <span>Profil</span>
          </NavLink>
          <button onClick={handleLogout} className="nav-link nav-logout">
            <span className="nav-icon">🚪</span>
            <span>Çıkış</span>
          </button>
        </div>
      </aside>
      <main className="main-content">
        <header className="topbar">
          <button className="hamburger" onClick={() => setSidebarOpen(true)}>☰</button>
          <div className="topbar-right">
            <div className="balance-badge">
              <span className="balance-label">Bakiye</span>
              <span className="balance-amount">{user?.balance ?? 0} SMS</span>
            </div>
            <div className="user-badge">
              <span>{user?.fullname || user?.username}</span>
              <span className="user-role">{user?.role}</span>
            </div>
          </div>
        </header>
        <div className="content-area">
          <ErrorBoundary>
            <Outlet />
          </ErrorBoundary>
        </div>
      </main>
    </div>
  );
}

export default Layout;