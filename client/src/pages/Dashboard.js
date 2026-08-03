import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import API from '../utils/api';
import { useAuth } from '../context/AuthContext';

function Dashboard() {
  const { user } = useAuth();
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    API.get('/sms/dashboard')
      .then((res) => setStats(res.data))
      .catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  if (loading) return <div className="loading-screen"><div className="spinner"></div></div>;

  return (
    <div>
      <h2 style={{ fontSize: '22px', fontWeight: 700, marginBottom: '24px' }}>
        Hoş geldin, {user?.fullname}!
      </h2>

      <div className="stats-grid">
        <div className="stat-card">
          <div className={`stat-value ${stats?.balance > 0 ? 'stat-accent' : ''}`}>
            {stats?.balance ?? 0}
          </div>
          <div className="stat-label">Bakiye (SMS)</div>
        </div>
        <div className="stat-card">
          <div className="stat-value stat-accent">{stats?.todaySMS ?? 0}</div>
          <div className="stat-label">Bugün Gönderilen</div>
        </div>
        <div className="stat-card">
          <div className="stat-value" style={{color: 'var(--green)'}}>{stats?.totalSent ?? 0}</div>
          <div className="stat-label">Toplam Başarılı</div>
        </div>
        <div className="stat-card">
          <div className="stat-value" style={{color: 'var(--red)'}}>{stats?.totalFailed ?? 0}</div>
          <div className="stat-label">Toplam Başarısız</div>
        </div>
        {user?.role === 'admin' && (
          <>
            <div className="stat-card">
              <div className="stat-value stat-accent">{stats?.totalUsers ?? 0}</div>
              <div className="stat-label">Toplam Kullanıcı</div>
            </div>
            <div className="stat-card">
              <div className="stat-value" style={{color: 'var(--green)'}}>{stats?.activeUsers ?? 0}</div>
              <div className="stat-label">Aktif Kullanıcı</div>
            </div>
          </>
        )}
      </div>

      <div className="card">
        <div className="card-header">
          <h3 className="card-title">Hızlı İşlemler</h3>
        </div>
        <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
          <Link to="/send" className="btn btn-primary">
            ✉️ Hemen SMS Gönder
          </Link>
          <Link to="/contacts" className="btn btn-secondary">
            👥 Kişileri Yönet
          </Link>
          <Link to="/templates" className="btn btn-secondary">
            📝 Şablonları Düzenle
          </Link>
          <Link to="/history" className="btn btn-secondary">
            📋 Geçmişi Görüntüle
          </Link>
        </div>
      </div>
    </div>
  );
}

export default Dashboard;