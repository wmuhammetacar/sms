import React, { useState } from 'react';
import { Outlet, NavLink, useNavigate, Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import ErrorBoundary from './ErrorBoundary';
import Icon from './Icon';

function Layout() {
  const { user, logout } = useAuth();
  const navigate = useNavigate();
  const [sidebarOpen, setSidebarOpen] = useState(false);

  const handleLogout = () => {
    logout();
    navigate('/login');
  };

  const navItems = [
    { to: '/', label: 'Dashboard', icon: 'dashboard', end: true },
    { to: '/send', label: 'SMS Gönder', icon: 'send' },
    { to: '/campaigns', label: 'Kampanyalar', icon: 'campaigns' },
    { to: '/history', label: 'Geçmiş', icon: 'history' },
    { to: '/contacts', label: 'Kişiler', icon: 'contacts' },
    { to: '/opt-outs', label: 'Opt-Out', icon: 'optouts' },
    { to: '/invalid-numbers', label: 'Geçersiz Numara', icon: 'invalid' },
    { to: '/templates', label: 'Şablonlar', icon: 'templates' },
  ];

  const adminItems = [
    { to: '/admin/users', label: 'Kullanıcılar', icon: 'users' },
    { to: '/admin/settings', label: 'Ayarlar', icon: 'settings' },
  ];

  return (
    <div className={`layout ${sidebarOpen ? 'sidebar-open' : ''}`}>
      <div className="sidebar-overlay" onClick={() => setSidebarOpen(false)} />
      <aside className="sidebar">
        <div className="sidebar-header">
          <Link to="/" className="sidebar-logo">
            <span className="sidebar-logo-mark">S</span>
            SMS PANEL
          </Link>
        </div>
        <nav className="sidebar-nav">
          {navItems.map((item) => (
            <NavLink key={item.to} to={item.to} end={item.end} className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
              <span className="nav-icon"><Icon name={item.icon} /></span>
              <span>{item.label}</span>
            </NavLink>
          ))}
          {user?.role === 'admin' && (
            <>
              <div className="nav-divider">Admin</div>
              {adminItems.map((item) => (
                <NavLink key={item.to} to={item.to} className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
                  <span className="nav-icon"><Icon name={item.icon} /></span>
                  <span>{item.label}</span>
                </NavLink>
              ))}
            </>
          )}
        </nav>
        <div className="sidebar-footer">
          <NavLink to="/profile" className={({ isActive }) => `nav-link ${isActive ? 'active' : ''}`}>
            <span className="nav-icon"><Icon name="profile" /></span>
            <span>Profil</span>
          </NavLink>
          <button onClick={handleLogout} className="nav-link nav-logout">
            <span className="nav-icon"><Icon name="logout" /></span>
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