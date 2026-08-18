import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import API from '../utils/api';
import { useAuth } from '../context/AuthContext';
import Icon from '../components/Icon';

function Dashboard() {
  const { user } = useAuth();
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  useEffect(() => {
    API.get('/sms/dashboard')
      .then((res) => setStats(res.data))
      .catch(() => setError(true))
      .finally(() => setLoading(false));
  }, []);

  if (loading) return <div className="loading-screen"><div className="spinner"></div></div>;

  if (error) {
    return (
      <div className="card" style={{ marginTop: 20 }}>
        <div className="empty-state">
          <div className="empty-state-icon">⚠️</div>
          <p>Panel verileri yüklenemedi</p>
          <button className="btn btn-secondary" onClick={() => window.location.reload()} style={{ marginTop: 12 }}>Yeniden Dene</button>
        </div>
      </div>
    );
  }

  return (
    <div>
      <div className="page-header">
        <div>
          <h2 className="page-title">Hoş geldin, {user?.fullname}!</h2>
          <p className="page-sub">Panel özetiniz ve hızlı işlemler burada.</p>
        </div>
      </div>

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
          <div className="stat-value text-success">{stats?.totalSent ?? 0}</div>
          <div className="stat-label">Toplam Başarılı</div>
        </div>
        <div className="stat-card">
          <div className="stat-value text-danger">{stats?.totalFailed ?? 0}</div>
          <div className="stat-label">Toplam Başarısız</div>
        </div>
        {user?.role === 'admin' && (
          <>
            <div className="stat-card">
              <div className="stat-value stat-accent">{stats?.totalUsers ?? 0}</div>
              <div className="stat-label">Toplam Kullanıcı</div>
            </div>
            <div className="stat-card">
              <div className="stat-value text-success">{stats?.activeUsers ?? 0}</div>
              <div className="stat-label">Aktif Kullanıcı</div>
            </div>
          </>
        )}
      </div>

      {stats?.trend && stats.trend.some((d) => d.sent + d.failed > 0) && (
        <div className="card">
          <div className="card-header">
            <h3 className="card-title">Son 14 Gün Gönderim Trendi</h3>
          </div>
          <TrendChart trend={stats.trend} />
        </div>
      )}

      {stats?.providers && stats.providers.some((p) => p.cnt > 0) && (
        <div className="card">
          <div className="card-header">
            <h3 className="card-title">Sağlayıcı Dağılımı</h3>
          </div>
          <ProviderBreakdown providers={stats.providers} />
        </div>
      )}

      <div className="card">
        <div className="card-header">
          <h3 className="card-title">Hızlı İşlemler</h3>
        </div>
        <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap' }}>
          <Link to="/send" className="btn btn-primary">
            <Icon name="send" size={15} /> Hemen SMS Gönder
          </Link>
          <Link to="/contacts" className="btn btn-secondary">
            <Icon name="contacts" size={15} /> Kişileri Yönet
          </Link>
          <Link to="/templates" className="btn btn-secondary">
            <Icon name="templates" size={15} /> Şablonları Düzenle
          </Link>
          <Link to="/history" className="btn btn-secondary">
            <Icon name="history" size={15} /> Geçmişi Görüntüle
          </Link>
        </div>
      </div>
    </div>
  );
}

function TrendChart({ trend }) {
  const max = Math.max(1, ...trend.map((d) => d.sent + d.failed));
  return (
    <div>
      <div style={{ display: 'flex', alignItems: 'flex-end', gap: 6, height: 160, padding: '8px 0' }}>
        {trend.map((d) => {
          const total = d.sent + d.failed;
          const label = new Date(d.day).toLocaleDateString('tr-TR', { day: '2-digit', month: '2-digit' });
          return (
            <div key={d.day} style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
              <div style={{ fontSize: 10, color: 'var(--text-secondary)', minHeight: 12 }}>{total || ''}</div>
              <div
                title={`${label}: ${d.sent} başarılı, ${d.failed} başarısız`}
                style={{ width: '100%', height: `${(total / max) * 120}px`, display: 'flex', flexDirection: 'column', justifyContent: 'flex-end', borderRadius: 4, overflow: 'hidden', background: 'var(--border)' }}
              >
                <div style={{ height: `${total ? (d.failed / total) * 100 : 0}%`, background: 'var(--red)' }} />
                <div style={{ height: `${total ? (d.sent / total) * 100 : 0}%`, background: 'var(--green)' }} />
              </div>
              <div style={{ fontSize: 9, color: 'var(--text-secondary)', transform: 'rotate(-45deg)', whiteSpace: 'nowrap', marginTop: 6 }}>{label}</div>
            </div>
          );
        })}
      </div>
      <div style={{ display: 'flex', gap: 16, marginTop: 12, fontSize: 12, color: 'var(--text-secondary)' }}>
        <span><span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, background: 'var(--green)', marginRight: 4 }} />Başarılı</span>
        <span><span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, background: 'var(--red)', marginRight: 4 }} />Başarısız</span>
      </div>
    </div>
  );
}

const PROVIDER_COLORS = {
  netgsm: '#1d4ed8',
  twilio: '#0e7490',
  textbelt: '#16a34a',
  mock: '#d97706',
};

const PROVIDER_LABELS = {
  netgsm: 'Netgsm',
  twilio: 'Twilio',
  textbelt: 'Textbelt',
  mock: 'Test (mock)',
};

function ProviderBreakdown({ providers }) {
  const total = providers.reduce((s, p) => s + (p.cnt || 0), 0);
  return (
    <div>
      {providers.filter((p) => p.cnt > 0).map((p) => {
        const pct = total > 0 ? Math.round((p.cnt / total) * 100) : 0;
        return (
          <div key={p.provider} style={{ marginBottom: 12 }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 13, marginBottom: 4 }}>
              <span>{PROVIDER_LABELS[p.provider] || p.provider}</span>
              <span style={{ color: 'var(--text-secondary)' }}>{p.cnt} SMS · %{pct}</span>
            </div>
            <div style={{ height: 8, borderRadius: 4, background: 'var(--border)', overflow: 'hidden' }}>
              <div
                style={{ width: `${pct}%`, height: '100%', background: PROVIDER_COLORS[p.provider] || 'var(--accent)' }}
              />
            </div>
          </div>
        );
      })}
    </div>
  );
}

export default Dashboard;